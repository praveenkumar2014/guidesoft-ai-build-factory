import crypto from "node:crypto";
import { api, APIError, type Header, type Query } from "encore.dev/api";
import { CronJob } from "encore.dev/cron";
import { billingDb, billingEventsTopic } from "./db.ts";
import { extractActorFromHeader } from "../auth/api.ts";
import {
  calculateTaxAndRouting,
  canTransitionInvoice,
  canTransitionSubscription,
  computePeriodEnd,
  type BillingCurrency,
  type BillingInterval,
  type GatewayType,
  type InvoiceStatus,
  type SubscriptionStatus
} from "../shared/billing.ts";
import {
  CreateInvoiceSchema,
  CreateSubscriptionSchema,
  InvoiceTransitionSchema,
  TaxRoutingPreviewSchema,
  UpdateSubscriptionSchema
} from "../shared/schemas.ts";
import { canAccessRoles } from "../shared/security.ts";

export const health = api(
  { expose: true, method: "GET", path: "/api/health" },
  async (): Promise<{ status: string; service: string; database: string; timestamp: string }> => {
    return {
      status: "ok",
      service: "gs-billing-hub",
      database: "gs_gs_billing_hub",
      timestamp: new Date().toISOString()
    };
  }
);

export interface TaxPreviewRequest {
  authorization: Header<"Authorization">;
  subtotalCents: number;
  billingCountry: string;
  billingState?: string;
  currency?: BillingCurrency;
  taxExempt?: boolean;
  gatewayOverride?: GatewayType;
}

export const previewTaxAndRouting = api(
  { expose: true, auth: true, method: "POST", path: "/api/tax-routing/preview" },
  async (req: TaxPreviewRequest) => {
    const actor = extractActorFromHeader(req.authorization);
    const parsed = TaxRoutingPreviewSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid tax preview request");
    }
    if (parsed.data.gatewayOverride && !canAccessRoles(actor.role, ["admin"])) {
      throw APIError.permissionDenied("Only admins may override country-based gateway routing");
    }
    return calculateTaxAndRouting(parsed.data);
  }
);

export const listInvoices = api(
  { expose: true, auth: true, method: "GET", path: "/api/invoices" },
  async (req: {
    authorization: Header<"Authorization">;
    status?: Query<string>;
    gateway?: Query<string>;
  }) => {
    extractActorFromHeader(req.authorization);
    const rows = await billingDb.queryAll<{
      id: string;
      invoice_number: string;
      customer_name: string;
      customer_email: string;
      billing_country: string;
      gateway: GatewayType;
      currency: BillingCurrency;
      subtotal_cents: string;
      tax_amount_cents: string;
      total_cents: string;
      tax_type: string;
      status: InvoiceStatus;
      due_date: string;
      created_at: string;
    }>`
      SELECT id, invoice_number, customer_name, customer_email, billing_country, gateway, currency,
             subtotal_cents::text, tax_amount_cents::text, total_cents::text, tax_type, status,
             due_date::text, created_at::text
      FROM invoices
      ORDER BY created_at DESC
      LIMIT 100
    `;

    const filtered = rows.filter((row) => {
      if (req.status && row.status !== req.status) return false;
      if (req.gateway && row.gateway !== req.gateway) return false;
      return true;
    });

    return { invoices: filtered };
  }
);

export interface CreateInvoiceReq {
  authorization: Header<"Authorization">;
  customerName: string;
  customerEmail: string;
  billingCountry: string;
  billingState?: string;
  taxId?: string;
  taxExempt?: boolean;
  currency?: BillingCurrency;
  gatewayOverride?: GatewayType;
  subscriptionId?: string;
  dueDays?: number;
  notes?: string;
  issueImmediately?: boolean;
  items: Array<{
    description: string;
    quantity: number;
    unitPriceCents: number;
    sacHsnCode?: string;
  }>;
}

export const createInvoice = api(
  { expose: true, auth: true, method: "POST", path: "/api/invoices" },
  async (req: CreateInvoiceReq) => {
    const actor = extractActorFromHeader(req.authorization);
    if (!canAccessRoles(actor.role, ["admin", "editor"])) {
      throw APIError.permissionDenied("Editor or Admin role required to create invoices");
    }

    const parsed = CreateInvoiceSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid invoice payload");
    }

    if (parsed.data.gatewayOverride && !canAccessRoles(actor.role, ["admin"])) {
      throw APIError.permissionDenied("Only Admin may override gateway routing");
    }

    const subtotalCents = parsed.data.items.reduce(
      (sum, item) => sum + item.quantity * item.unitPriceCents,
      0
    );
    const calc = calculateTaxAndRouting({
      subtotalCents,
      billingCountry: parsed.data.billingCountry,
      billingState: parsed.data.billingState,
      currency: parsed.data.currency,
      taxExempt: parsed.data.taxExempt,
      gatewayOverride: parsed.data.gatewayOverride
    });

    const id = `inv_${crypto.randomUUID().slice(0, 12)}`;
    const invoiceNumber = `GS-INV-${new Date().getUTCFullYear()}-${crypto.randomInt(1000, 9999)}`;
    const status: InvoiceStatus = parsed.data.issueImmediately ? "pending" : "draft";
    const dueDate = new Date(Date.now() + parsed.data.dueDays * 86400_000).toISOString();

    await billingDb.exec`
      INSERT INTO invoices (
        id, invoice_number, subscription_id, customer_name, customer_email, billing_country,
        billing_state, tax_id, tax_exempt, gateway, gateway_override, currency, subtotal_cents,
        tax_rate_bps, tax_amount_cents, total_cents, tax_type, tax_breakdown_json, status,
        due_date, notes, created_by
      ) VALUES (
        ${id}, ${invoiceNumber}, ${parsed.data.subscriptionId ?? null}, ${parsed.data.customerName},
        ${parsed.data.customerEmail}, ${parsed.data.billingCountry.toUpperCase()}, ${parsed.data.billingState},
        ${parsed.data.taxId}, ${parsed.data.taxExempt}, ${calc.gateway}, ${Boolean(parsed.data.gatewayOverride)},
        ${calc.currency}, ${calc.subtotalCents}, ${calc.taxRateBps}, ${calc.taxAmountCents}, ${calc.totalCents},
        ${calc.taxType}, ${JSON.stringify(calc.breakdown)}, ${status}, ${dueDate}, ${parsed.data.notes}, ${actor.userID}
      )
    `;

    for (const item of parsed.data.items) {
      const itemId = `item_${crypto.randomUUID().slice(0, 10)}`;
      await billingDb.exec`
        INSERT INTO invoice_items (id, invoice_id, description, quantity, unit_price_cents, amount_cents, sac_hsn_code)
        VALUES (${itemId}, ${id}, ${item.description}, ${item.quantity}, ${item.unitPriceCents}, ${item.quantity * item.unitPriceCents}, ${item.sacHsnCode})
      `;
    }

    await billingEventsTopic.publish({
      eventId: `evt_${crypto.randomUUID().slice(0, 10)}`,
      eventType: "invoice.created",
      gateway: calc.gateway,
      invoiceId: id,
      status,
      occurredAt: new Date().toISOString()
    });

    return { id, invoiceNumber, status, ...calc };
  }
);

export const transitionInvoice = api(
  { expose: true, auth: true, method: "POST", path: "/api/invoices/:id/transition" },
  async (req: {
    authorization: Header<"Authorization">;
    id: string;
    status: InvoiceStatus;
    gatewayPaymentRef?: string;
    reason?: string;
  }) => {
    const actor = extractActorFromHeader(req.authorization);
    if (!canAccessRoles(actor.role, ["admin", "editor"])) {
      throw APIError.permissionDenied("Editor or Admin role required");
    }

    const parsed = InvoiceTransitionSchema.safeParse({
      status: req.status,
      gatewayPaymentRef: req.gatewayPaymentRef,
      reason: req.reason
    });
    if (!parsed.success) {
      throw APIError.invalidArgument("Invalid transition payload");
    }

    if ((parsed.data.status === "refunded" || parsed.data.status === "void") && !canAccessRoles(actor.role, ["admin"])) {
      throw APIError.permissionDenied("Admin role required to refund or void invoices");
    }

    const existing = await billingDb.queryRow<{ id: string; status: InvoiceStatus; gateway: GatewayType }>`
      SELECT id, status, gateway FROM invoices WHERE id = ${req.id}
    `;
    if (!existing) {
      throw APIError.notFound("Invoice not found");
    }
    if (!canTransitionInvoice(existing.status, parsed.data.status)) {
      throw APIError.failedPrecondition(`Cannot transition invoice from ${existing.status} to ${parsed.data.status}`);
    }

    const paidAt = parsed.data.status === "paid" ? new Date().toISOString() : null;
    await billingDb.exec`
      UPDATE invoices
      SET status = ${parsed.data.status},
          gateway_payment_ref = COALESCE(${parsed.data.gatewayPaymentRef ?? null}, gateway_payment_ref),
          paid_at = COALESCE(${paidAt}, paid_at),
          updated_at = NOW()
      WHERE id = ${req.id}
    `;

    return { id: req.id, previousStatus: existing.status, status: parsed.data.status };
  }
);

export const createSubscription = api(
  { expose: true, auth: true, method: "POST", path: "/api/subscriptions" },
  async (req: {
    authorization: Header<"Authorization">;
    planId: string;
    customerName: string;
    customerEmail: string;
    billingCountry: string;
    billingState?: string;
    taxId?: string;
    taxExempt?: boolean;
    gatewayOverride?: GatewayType;
  }) => {
    const actor = extractActorFromHeader(req.authorization);
    if (!canAccessRoles(actor.role, ["admin", "editor"])) {
      throw APIError.permissionDenied("Editor or Admin role required");
    }

    const parsed = CreateSubscriptionSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid subscription payload");
    }

    const plan = await billingDb.queryRow<{
      id: string;
      amount_cents: string;
      currency: BillingCurrency;
      billing_interval: BillingInterval;
      trial_days: number;
    }>`
      SELECT id, amount_cents::text, currency, billing_interval, trial_days
      FROM plans WHERE id = ${parsed.data.planId}
    `;
    if (!plan) {
      throw APIError.notFound("Plan not found");
    }

    const calc = calculateTaxAndRouting({
      subtotalCents: Number(plan.amount_cents),
      billingCountry: parsed.data.billingCountry,
      billingState: parsed.data.billingState,
      currency: plan.currency,
      taxExempt: parsed.data.taxExempt,
      gatewayOverride: parsed.data.gatewayOverride
    });

    const id = `sub_${crypto.randomUUID().slice(0, 12)}`;
    const nowIso = new Date().toISOString();
    const status: SubscriptionStatus = plan.trial_days > 0 ? "trialing" : "active";
    const periodEnd = computePeriodEnd(nowIso, plan.billing_interval, plan.trial_days);

    await billingDb.exec`
      INSERT INTO subscriptions (
        id, plan_id, customer_name, customer_email, billing_country, billing_state, tax_id,
        tax_exempt, gateway, currency, subtotal_cents, tax_rate_bps, tax_amount_cents, total_cents,
        tax_type, status, current_period_start, current_period_end, created_by
      ) VALUES (
        ${id}, ${plan.id}, ${parsed.data.customerName}, ${parsed.data.customerEmail},
        ${parsed.data.billingCountry.toUpperCase()}, ${parsed.data.billingState}, ${parsed.data.taxId},
        ${parsed.data.taxExempt}, ${calc.gateway}, ${calc.currency}, ${calc.subtotalCents},
        ${calc.taxRateBps}, ${calc.taxAmountCents}, ${calc.totalCents}, ${calc.taxType}, ${status},
        ${nowIso}, ${periodEnd}, ${actor.userID}
      )
    `;

    return { id, status, ...calc, currentPeriodEnd: periodEnd };
  }
);

export const updateSubscription = api(
  { expose: true, auth: true, method: "PATCH", path: "/api/subscriptions/:id" },
  async (req: {
    authorization: Header<"Authorization">;
    id: string;
    status?: SubscriptionStatus;
    cancelAtPeriodEnd?: boolean;
  }) => {
    const actor = extractActorFromHeader(req.authorization);
    if (!canAccessRoles(actor.role, ["admin", "editor"])) {
      throw APIError.permissionDenied("Editor or Admin role required");
    }

    const parsed = UpdateSubscriptionSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument("Invalid subscription update payload");
    }

    if (parsed.data.status === "canceled" && !canAccessRoles(actor.role, ["admin"])) {
      throw APIError.permissionDenied("Admin role required to cancel subscriptions");
    }

    const existing = await billingDb.queryRow<{ id: string; status: SubscriptionStatus }>`
      SELECT id, status FROM subscriptions WHERE id = ${req.id}
    `;
    if (!existing) {
      throw APIError.notFound("Subscription not found");
    }

    if (parsed.data.status && !canTransitionSubscription(existing.status, parsed.data.status)) {
      throw APIError.failedPrecondition(`Cannot transition subscription from ${existing.status} to ${parsed.data.status}`);
    }

    const nextStatus = parsed.data.status ?? existing.status;
    await billingDb.exec`
      UPDATE subscriptions
      SET status = ${nextStatus},
          cancel_at_period_end = COALESCE(${parsed.data.cancelAtPeriodEnd ?? null}, cancel_at_period_end),
          updated_at = NOW()
      WHERE id = ${req.id}
    `;

    return { id: req.id, status: nextStatus };
  }
);

export const sweepOverdueInvoices = api(
  { expose: false, method: "POST", path: "/internal/sweep-overdue" },
  async (): Promise<{ checkedAt: string }> => {
    await billingDb.exec`
      UPDATE invoices
      SET status = 'failed', updated_at = NOW()
      WHERE status = 'pending' AND due_date < NOW()
    `;
    return { checkedAt: new Date().toISOString() };
  }
);

export const overdueInvoiceCron = new CronJob("sweep-overdue-invoices", {
  title: "Mark expired pending invoices as failed",
  every: "1h",
  endpoint: sweepOverdueInvoices
});
