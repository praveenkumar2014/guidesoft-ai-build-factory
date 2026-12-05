import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { pathToFileURL } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { openBillingDatabase, seedDefaultPlans, seedDemoDatabase } from "./shared/db.ts";
import {
  canAccessRoles,
  getSecurityConfig,
  hashPassword,
  signToken,
  signWebhookPayload,
  verifyPassword,
  verifyToken,
  verifyWebhookSignature,
  type AuthTokenPayload,
  type SecurityConfig,
  type UserRole
} from "./shared/security.ts";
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
} from "./shared/billing.ts";
import {
  CreateInvoiceSchema,
  CreatePlanSchema,
  CreateSubscriptionSchema,
  CreateUserAdminSchema,
  InvoiceTransitionSchema,
  LoginSchema,
  PaymentWebhookSchema,
  RegisterSchema,
  SimulateWebhookSchema,
  TaxRoutingPreviewSchema,
  UpdateInvoiceSchema,
  UpdateSubscriptionSchema,
  UpdateUserRoleSchema
} from "./shared/schemas.ts";

export interface BillingServerOptions {
  port?: number;
  host?: string;
  dbPath?: string;
  seedDemoData?: boolean;
  staticDir?: string;
  security?: Partial<SecurityConfig>;
}

export interface BillingServerInstance {
  server: http.Server;
  db: DatabaseSync;
  security: SecurityConfig;
  port: number;
  url: string;
  close: () => Promise<void>;
}

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2"
};

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Cache-Control": "no-store"
  });
  res.end(JSON.stringify(body));
}

function readBody(req: http.IncomingMessage, maxBytes = 1_048_576): Promise<string> {
  return new Promise((resolve, reject) => {
    let total = 0;
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      total += buf.length;
      if (total > maxBytes) {
        reject(new HttpError(413, "Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", (err) => reject(err));
  });
}

function parseJsonBody(raw: string): unknown {
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Malformed JSON request body");
  }
}

function recordAudit(
  db: DatabaseSync,
  actor: { id: string | null; email: string; role: string },
  action: string,
  entityType: string,
  entityId: string,
  details: Record<string, unknown>
): void {
  const id = `aud_${crypto.randomUUID().slice(0, 12)}`;
  db.prepare(`
    INSERT INTO audit_logs (id, actor_id, actor_email, actor_role, action, entity_type, entity_id, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, actor.id, actor.email, actor.role, action, entityType, entityId, JSON.stringify(details), new Date().toISOString());
}

function formatInvoiceRow(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    invoiceNumber: String(row.invoice_number),
    subscriptionId: row.subscription_id ? String(row.subscription_id) : null,
    customerName: String(row.customer_name),
    customerEmail: String(row.customer_email),
    billingCountry: String(row.billing_country),
    billingState: String(row.billing_state ?? ""),
    taxId: String(row.tax_id ?? ""),
    taxExempt: Boolean(row.tax_exempt),
    gateway: String(row.gateway) as GatewayType,
    gatewayOverride: Boolean(row.gateway_override),
    currency: String(row.currency) as BillingCurrency,
    subtotalCents: Number(row.subtotal_cents),
    taxRateBps: Number(row.tax_rate_bps),
    taxAmountCents: Number(row.tax_amount_cents),
    totalCents: Number(row.total_cents),
    taxType: String(row.tax_type),
    taxBreakdown: JSON.parse(String(row.tax_breakdown_json ?? "[]")),
    status: String(row.status) as InvoiceStatus,
    gatewayOrderRef: String(row.gateway_order_ref ?? ""),
    gatewayPaymentRef: String(row.gateway_payment_ref ?? ""),
    dueDate: String(row.due_date),
    paidAt: row.paid_at ? String(row.paid_at) : null,
    notes: String(row.notes ?? ""),
    createdBy: row.created_by ? String(row.created_by) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

function formatSubscriptionRow(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    planId: String(row.plan_id),
    planName: row.plan_name ? String(row.plan_name) : undefined,
    planCode: row.plan_code ? String(row.plan_code) : undefined,
    billingInterval: row.billing_interval ? String(row.billing_interval) : undefined,
    customerName: String(row.customer_name),
    customerEmail: String(row.customer_email),
    billingCountry: String(row.billing_country),
    billingState: String(row.billing_state ?? ""),
    taxId: String(row.tax_id ?? ""),
    taxExempt: Boolean(row.tax_exempt),
    gateway: String(row.gateway) as GatewayType,
    currency: String(row.currency) as BillingCurrency,
    subtotalCents: Number(row.subtotal_cents),
    taxRateBps: Number(row.tax_rate_bps),
    taxAmountCents: Number(row.tax_amount_cents),
    totalCents: Number(row.total_cents),
    taxType: String(row.tax_type),
    status: String(row.status) as SubscriptionStatus,
    gatewaySubscriptionRef: String(row.gateway_subscription_ref ?? ""),
    currentPeriodStart: String(row.current_period_start),
    currentPeriodEnd: String(row.current_period_end),
    cancelAtPeriodEnd: Boolean(row.cancel_at_period_end),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

export async function startBillingServer(options: BillingServerOptions = {}): Promise<BillingServerInstance> {
  const port = options.port ?? Number(process.env.PORT ?? 4103);
  const host = options.host ?? process.env.HOST ?? "127.0.0.1";
  const dbPath = options.dbPath ?? process.env.SQLITE_DB_PATH ?? path.resolve(process.cwd(), "data/gs_billing_hub.sqlite");
  const security = getSecurityConfig(options.security);
  const staticDir = options.staticDir ?? path.resolve(process.cwd(), "dist/frontend");

  const db = openBillingDatabase(dbPath);
  if (options.seedDemoData) {
    seedDemoDatabase(db);
  } else {
    seedDefaultPlans(db);
  }

  function authenticate(req: http.IncomingMessage): AuthTokenPayload {
    const authHeader = req.headers.authorization;
    const token = typeof authHeader === "string" && authHeader.startsWith("Bearer ")
      ? authHeader.slice(7).trim()
      : "";
    if (!token) {
      throw new HttpError(401, "Authentication required");
    }
    const payload = verifyToken(token, security.jwtSecret);
    if (!payload) {
      throw new HttpError(401, "Invalid or expired bearer token");
    }
    return payload;
  }

  function requireRole(actor: AuthTokenPayload, roles: UserRole[]): void {
    if (!canAccessRoles(actor.role, roles)) {
      throw new HttpError(403, `Forbidden: requires role ${roles.join(" or ")}`);
    }
  }

  function processWebhookSettlement(params: {
    rawBody: string;
    signatureHeader: string | undefined;
    timestampHeader: string | undefined;
    idempotencyHeader: string | undefined;
  }): { status: number; body: Record<string, unknown> } {
    const verification = verifyWebhookSignature({
      rawBody: params.rawBody,
      signatureHeader: params.signatureHeader,
      timestampHeader: params.timestampHeader,
      secret: security.webhookSecret,
      toleranceSec: security.webhookToleranceSec
    });

    if (!verification.valid) {
      return {
        status: 401,
        body: { error: verification.reason ?? "Invalid webhook signature" }
      };
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(params.rawBody);
    } catch {
      return { status: 400, body: { error: "Invalid JSON webhook payload" } };
    }

    const parsed = PaymentWebhookSchema.safeParse(parsedJson);
    if (!parsed.success) {
      return {
        status: 400,
        body: { error: parsed.error.issues[0]?.message ?? "Webhook validation failed" }
      };
    }

    const idemKey = params.idempotencyHeader?.trim() || parsed.data.eventId;

    const existingEvent = db.prepare(`
      SELECT id, invoice_id, response_json
      FROM webhook_events
      WHERE idempotency_key = ?
    `).get(idemKey) as { id: string; invoice_id: string | null; response_json: string } | undefined;

    if (existingEvent) {
      const currentInv = existingEvent.invoice_id
        ? (db.prepare("SELECT status FROM invoices WHERE id = ?").get(existingEvent.invoice_id) as { status: string } | undefined)
        : undefined;
      return {
        status: 202,
        body: {
          accepted: true,
          idempotent: true,
          eventId: parsed.data.eventId,
          idempotencyKey: idemKey,
          invoiceId: existingEvent.invoice_id,
          status: currentInv?.status ?? "processed"
        }
      };
    }

    const invoice = db.prepare(`
      SELECT id, status, subscription_id, gateway, total_cents, currency
      FROM invoices WHERE id = ?
    `).get(parsed.data.invoiceId) as
      | {
          id: string;
          status: InvoiceStatus;
          subscription_id: string | null;
          gateway: GatewayType;
          total_cents: number;
          currency: string;
        }
      | undefined;

    if (!invoice) {
      return { status: 404, body: { error: "Referenced invoice not found" } };
    }

    const targetStatus: InvoiceStatus =
      parsed.data.eventType === "payment.authorized"
        ? "authorized"
        : parsed.data.eventType === "payment.failed"
          ? "failed"
          : parsed.data.eventType === "payment.refunded"
            ? "refunded"
            : "paid";

    const nowIso = new Date().toISOString();
    let finalStatus: InvoiceStatus = invoice.status;
    let stateMutated = false;

    if (canTransitionInvoice(invoice.status, targetStatus)) {
      finalStatus = targetStatus;
      stateMutated = true;
      db.prepare(`
        UPDATE invoices
        SET status = ?,
            gateway_payment_ref = ?,
            paid_at = CASE WHEN ? = 'paid' THEN ? ELSE paid_at END,
            updated_at = ?
        WHERE id = ?
      `).run(finalStatus, parsed.data.gatewayTxId, finalStatus, nowIso, nowIso, invoice.id);

      if (invoice.subscription_id) {
        if (finalStatus === "paid") {
          db.prepare(`
            UPDATE subscriptions SET status = 'active', updated_at = ? WHERE id = ? AND status != 'canceled'
          `).run(nowIso, invoice.subscription_id);
        } else if (finalStatus === "failed") {
          db.prepare(`
            UPDATE subscriptions SET status = 'past_due', updated_at = ? WHERE id = ? AND status != 'canceled'
          `).run(nowIso, invoice.subscription_id);
        }
      }
    }

    const responseObj = {
      accepted: true,
      idempotent: false,
      stateMutated,
      eventId: parsed.data.eventId,
      idempotencyKey: idemKey,
      gateway: parsed.data.gateway,
      invoiceId: invoice.id,
      status: finalStatus
    };

    db.prepare(`
      INSERT INTO webhook_events (
        id, idempotency_key, event_type, gateway, invoice_id, subscription_id,
        gateway_tx_id, signature_valid, status, payload_json, response_json, received_at, processed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'processed', ?, ?, ?, ?)
    `).run(
      `wh_${crypto.randomUUID().slice(0, 12)}`,
      idemKey,
      parsed.data.eventType,
      parsed.data.gateway,
      invoice.id,
      invoice.subscription_id,
      parsed.data.gatewayTxId,
      params.rawBody,
      JSON.stringify(responseObj),
      nowIso,
      nowIso
    );

    recordAudit(
      db,
      { id: null, email: `webhook@${parsed.data.gateway}`, role: "system" },
      `webhook.${parsed.data.eventType}`,
      "invoice",
      invoice.id,
      {
        eventId: parsed.data.eventId,
        idempotencyKey: idemKey,
        gateway: parsed.data.gateway,
        gatewayTxId: parsed.data.gatewayTxId,
        status: finalStatus,
        stateMutated
      }
    );

    return { status: 202, body: responseObj };
  }

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const pathname = reqUrl.pathname;
    const method = (req.method ?? "GET").toUpperCase();

    if (method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS",
        "Access-Control-Allow-Headers": "Content-Type, Authorization, X-GS-Signature, X-GS-Timestamp, X-Idempotency-Key"
      });
      res.end();
      return;
    }

    try {
      // 1. Health
      if (method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, {
          status: "ok",
          service: "gs-billing-hub",
          database: "gs_gs_billing_hub",
          timestamp: new Date().toISOString()
        });
        return;
      }

      // 2. Auth: Register
      if (method === "POST" && pathname === "/api/auth/register") {
        const body = parseJsonBody(await readBody(req));
        const parsed = RegisterSchema.safeParse(body);
        if (!parsed.success) {
          throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid registration payload");
        }

        const email = parsed.data.email.toLowerCase();
        const exists = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
        if (exists) {
          throw new HttpError(409, "Account with this email already exists");
        }

        const totalUsers = (db.prepare("SELECT COUNT(*) AS cnt FROM users").get() as { cnt: number }).cnt;
        const assignedRole: UserRole = totalUsers === 0 ? "admin" : "viewer";
        const id = `usr_${crypto.randomUUID().slice(0, 12)}`;
        const now = new Date().toISOString();
        const passwordHash = hashPassword(parsed.data.password);

        db.prepare(`
          INSERT INTO users (id, email, name, password_hash, role, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(id, email, parsed.data.name, passwordHash, assignedRole, now, now);

        recordAudit(db, { id, email, role: assignedRole }, "user.registered", "user", id, { role: assignedRole });

        const token = signToken({ id, email, name: parsed.data.name, role: assignedRole }, security.jwtSecret, security.tokenTtlSec);
        sendJson(res, 201, {
          token,
          user: { id, email, name: parsed.data.name, role: assignedRole }
        });
        return;
      }

      // 3. Auth: Login
      if (method === "POST" && pathname === "/api/auth/login") {
        const body = parseJsonBody(await readBody(req));
        const parsed = LoginSchema.safeParse(body);
        if (!parsed.success) {
          throw new HttpError(400, "Invalid login payload");
        }
        const email = parsed.data.email.toLowerCase();
        const user = db.prepare(`
          SELECT id, email, name, password_hash, role FROM users WHERE email = ?
        `).get(email) as { id: string; email: string; name: string; password_hash: string; role: UserRole } | undefined;

        if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
          throw new HttpError(401, "Invalid email or password");
        }

        const token = signToken(
          { id: user.id, email: user.email, name: user.name, role: user.role },
          security.jwtSecret,
          security.tokenTtlSec
        );
        sendJson(res, 200, {
          token,
          user: { id: user.id, email: user.email, name: user.name, role: user.role }
        });
        return;
      }

      // 4. Auth: Me
      if (method === "GET" && pathname === "/api/auth/me") {
        const actor = authenticate(req);
        sendJson(res, 200, {
          user: { id: actor.sub, email: actor.email, name: actor.name, role: actor.role }
        });
        return;
      }

      // 5. Public HMAC Webhook Settlement
      if (method === "POST" && (pathname === "/api/webhooks/payment" || pathname === "/api/webhooks/razorpay" || pathname === "/api/webhooks/paypal")) {
        const rawBody = await readBody(req);
        const result = processWebhookSettlement({
          rawBody,
          signatureHeader: typeof req.headers["x-gs-signature"] === "string" ? req.headers["x-gs-signature"] : undefined,
          timestampHeader: typeof req.headers["x-gs-timestamp"] === "string" ? req.headers["x-gs-timestamp"] : undefined,
          idempotencyHeader: typeof req.headers["x-idempotency-key"] === "string" ? req.headers["x-idempotency-key"] : undefined
        });
        sendJson(res, result.status, result.body);
        return;
      }

      // All routes below require valid JWT auth
      if (pathname.startsWith("/api/")) {
        const actor = authenticate(req);

        // Users RBAC management (Admin only)
        if (method === "GET" && pathname === "/api/users") {
          requireRole(actor, ["admin"]);
          const users = db.prepare(`
            SELECT id, email, name, role, created_at, updated_at FROM users ORDER BY created_at ASC
          `).all();
          sendJson(res, 200, { users });
          return;
        }

        if (method === "POST" && pathname === "/api/users") {
          requireRole(actor, ["admin"]);
          const body = parseJsonBody(await readBody(req));
          const parsed = CreateUserAdminSchema.safeParse(body);
          if (!parsed.success) {
            throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid user creation payload");
          }
          const email = parsed.data.email.toLowerCase();
          if (db.prepare("SELECT id FROM users WHERE email = ?").get(email)) {
            throw new HttpError(409, "Email already registered");
          }
          const id = `usr_${crypto.randomUUID().slice(0, 12)}`;
          const now = new Date().toISOString();
          db.prepare(`
            INSERT INTO users (id, email, name, password_hash, role, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `).run(id, email, parsed.data.name, hashPassword(parsed.data.password), parsed.data.role, now, now);

          recordAudit(db, { id: actor.sub, email: actor.email, role: actor.role }, "user.created_by_admin", "user", id, {
            role: parsed.data.role
          });
          sendJson(res, 201, {
            user: { id, email, name: parsed.data.name, role: parsed.data.role, createdAt: now }
          });
          return;
        }

        const userRoleMatch = pathname.match(/^\/api\/users\/([^/]+)\/role$/);
        if (method === "PATCH" && userRoleMatch) {
          requireRole(actor, ["admin"]);
          const targetId = userRoleMatch[1];
          const body = parseJsonBody(await readBody(req));
          const parsed = UpdateUserRoleSchema.safeParse(body);
          if (!parsed.success) {
            throw new HttpError(400, "Invalid role");
          }
          const existing = db.prepare("SELECT id, email, name, role FROM users WHERE id = ?").get(targetId) as
            | { id: string; email: string; name: string; role: UserRole }
            | undefined;
          if (!existing) throw new HttpError(404, "User not found");
          const now = new Date().toISOString();
          db.prepare("UPDATE users SET role = ?, updated_at = ? WHERE id = ?").run(parsed.data.role, now, targetId);
          recordAudit(db, { id: actor.sub, email: actor.email, role: actor.role }, "user.role_updated", "user", targetId, {
            from: existing.role,
            to: parsed.data.role
          });
          sendJson(res, 200, {
            user: { id: existing.id, email: existing.email, name: existing.name, role: parsed.data.role }
          });
          return;
        }

        // Overview Analytics
        if (method === "GET" && pathname === "/api/overview") {
          const invoiceRows = db.prepare("SELECT status, gateway, currency, subtotal_cents, tax_amount_cents, total_cents FROM invoices").all() as Array<{
            status: InvoiceStatus;
            gateway: GatewayType;
            currency: string;
            subtotal_cents: number;
            tax_amount_cents: number;
            total_cents: number;
          }>;
          const subRows = db.prepare("SELECT status, gateway, currency, total_cents FROM subscriptions").all() as Array<{
            status: SubscriptionStatus;
            gateway: GatewayType;
            currency: string;
            total_cents: number;
          }>;
          const webhookCount = (db.prepare("SELECT COUNT(*) AS cnt FROM webhook_events").get() as { cnt: number }).cnt;

          const settledByCurrency: Record<string, number> = {};
          const taxByCurrency: Record<string, number> = {};
          const gatewayDistribution = { razorpay: 0, paypal: 0 };
          const statusCounts: Record<string, number> = {};

          for (const inv of invoiceRows) {
            statusCounts[inv.status] = (statusCounts[inv.status] ?? 0) + 1;
            gatewayDistribution[inv.gateway] = (gatewayDistribution[inv.gateway] ?? 0) + 1;
            if (inv.status === "paid") {
              settledByCurrency[inv.currency] = (settledByCurrency[inv.currency] ?? 0) + inv.total_cents;
              taxByCurrency[inv.currency] = (taxByCurrency[inv.currency] ?? 0) + inv.tax_amount_cents;
            }
          }

          const activeSubscriptions = subRows.filter((s) => s.status === "active" || s.status === "trialing").length;
          const pastDueSubscriptions = subRows.filter((s) => s.status === "past_due").length;

          sendJson(res, 200, {
            totalInvoices: invoiceRows.length,
            totalSubscriptions: subRows.length,
            activeSubscriptions,
            pastDueSubscriptions,
            webhookEventsProcessed: webhookCount,
            settledByCurrency,
            taxByCurrency,
            gatewayDistribution,
            statusCounts
          });
          return;
        }

        // Live Tax & Routing Preview
        if (method === "POST" && pathname === "/api/tax-routing/preview") {
          const body = parseJsonBody(await readBody(req));
          const parsed = TaxRoutingPreviewSchema.safeParse(body);
          if (!parsed.success) {
            throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid tax preview input");
          }
          if (parsed.data.gatewayOverride && !canAccessRoles(actor.role, ["admin"])) {
            throw new HttpError(403, "Only admins may override country-based gateway routing");
          }
          const result = calculateTaxAndRouting(parsed.data);
          sendJson(res, 200, result);
          return;
        }

        // Plans
        if (method === "GET" && pathname === "/api/plans") {
          const rows = db.prepare("SELECT * FROM plans WHERE active = 1 ORDER BY created_at ASC").all();
          const plans = rows.map((r) => ({
            id: String(r.id),
            code: String(r.code),
            name: String(r.name),
            description: String(r.description ?? ""),
            amountCents: Number(r.amount_cents),
            currency: String(r.currency),
            billingInterval: String(r.billing_interval),
            trialDays: Number(r.trial_days),
            active: Boolean(r.active),
            createdAt: String(r.created_at)
          }));
          sendJson(res, 200, { plans });
          return;
        }

        if (method === "POST" && pathname === "/api/plans") {
          requireRole(actor, ["admin"]);
          const body = parseJsonBody(await readBody(req));
          const parsed = CreatePlanSchema.safeParse(body);
          if (!parsed.success) {
            throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid plan payload");
          }
          if (db.prepare("SELECT id FROM plans WHERE code = ?").get(parsed.data.code)) {
            throw new HttpError(409, "Plan code already exists");
          }
          const id = `plan_${crypto.randomUUID().slice(0, 10)}`;
          const now = new Date().toISOString();
          db.prepare(`
            INSERT INTO plans (id, code, name, description, amount_cents, currency, billing_interval, trial_days, active, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
          `).run(
            id,
            parsed.data.code,
            parsed.data.name,
            parsed.data.description,
            parsed.data.amountCents,
            parsed.data.currency,
            parsed.data.billingInterval,
            parsed.data.trialDays,
            now
          );
          recordAudit(db, { id: actor.sub, email: actor.email, role: actor.role }, "plan.created", "plan", id, parsed.data);
          sendJson(res, 201, {
            plan: {
              id,
              ...parsed.data,
              active: true,
              createdAt: now
            }
          });
          return;
        }

        // Subscriptions List & Create
        if (method === "GET" && pathname === "/api/subscriptions") {
          const statusFilter = reqUrl.searchParams.get("status");
          const gatewayFilter = reqUrl.searchParams.get("gateway");
          const countryFilter = reqUrl.searchParams.get("country")?.toUpperCase();
          const search = reqUrl.searchParams.get("search")?.toLowerCase().trim();

          const rows = db.prepare(`
            SELECT s.*, p.name AS plan_name, p.code AS plan_code, p.billing_interval
            FROM subscriptions s
            JOIN plans p ON p.id = s.plan_id
            ORDER BY s.created_at DESC
          `).all();

          const filtered = rows
            .map(formatSubscriptionRow)
            .filter((s) => {
              if (statusFilter && s.status !== statusFilter) return false;
              if (gatewayFilter && s.gateway !== gatewayFilter) return false;
              if (countryFilter && s.billingCountry !== countryFilter) return false;
              if (search) {
                const hay = `${s.customerName} ${s.customerEmail} ${s.planName ?? ""} ${s.id}`.toLowerCase();
                if (!hay.includes(search)) return false;
              }
              return true;
            });

          sendJson(res, 200, { subscriptions: filtered });
          return;
        }

        if (method === "POST" && pathname === "/api/subscriptions") {
          requireRole(actor, ["admin", "editor"]);
          const body = parseJsonBody(await readBody(req));
          const parsed = CreateSubscriptionSchema.safeParse(body);
          if (!parsed.success) {
            throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid subscription payload");
          }
          if (parsed.data.gatewayOverride && !canAccessRoles(actor.role, ["admin"])) {
            throw new HttpError(403, "Only admins may override country-based gateway routing");
          }

          const plan = db.prepare("SELECT * FROM plans WHERE id = ?").get(parsed.data.planId) as
            | {
                id: string;
                name: string;
                code: string;
                amount_cents: number;
                currency: BillingCurrency;
                billing_interval: BillingInterval;
                trial_days: number;
              }
            | undefined;
          if (!plan) {
            throw new HttpError(404, "Plan not found");
          }

          const calc = calculateTaxAndRouting({
            subtotalCents: plan.amount_cents,
            billingCountry: parsed.data.billingCountry,
            billingState: parsed.data.billingState,
            currency: plan.currency,
            taxExempt: parsed.data.taxExempt,
            gatewayOverride: parsed.data.gatewayOverride
          });

          const subId = `sub_${crypto.randomUUID().slice(0, 12)}`;
          const nowIso = new Date().toISOString();
          const periodEnd = computePeriodEnd(nowIso, plan.billing_interval, plan.trial_days);
          const status: SubscriptionStatus = plan.trial_days > 0 ? "trialing" : "active";
          const gatewaySubRef = calc.gateway === "razorpay"
            ? `rzp_sub_${crypto.randomBytes(4).toString("hex")}`
            : `I-PP${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

          db.prepare(`
            INSERT INTO subscriptions (
              id, plan_id, customer_name, customer_email, billing_country, billing_state, tax_id,
              tax_exempt, gateway, currency, subtotal_cents, tax_rate_bps, tax_amount_cents, total_cents,
              tax_type, status, gateway_subscription_ref, current_period_start, current_period_end,
              cancel_at_period_end, created_by, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
          `).run(
            subId,
            plan.id,
            parsed.data.customerName,
            parsed.data.customerEmail,
            parsed.data.billingCountry.toUpperCase(),
            parsed.data.billingState,
            parsed.data.taxId,
            parsed.data.taxExempt ? 1 : 0,
            calc.gateway,
            calc.currency,
            calc.subtotalCents,
            calc.taxRateBps,
            calc.taxAmountCents,
            calc.totalCents,
            calc.taxType,
            status,
            gatewaySubRef,
            nowIso,
            periodEnd,
            actor.sub,
            nowIso,
            nowIso
          );

          let initialInvoice: ReturnType<typeof formatInvoiceRow> | null = null;
          if (parsed.data.generateInitialInvoice) {
            const invId = `inv_${crypto.randomUUID().slice(0, 12)}`;
            const invNumber = `GS-INV-${new Date().getUTCFullYear()}-${crypto.randomInt(1000, 9999)}`;
            const dueDate = new Date(Date.now() + 7 * 86400_000).toISOString();
            const orderRef = calc.gateway === "razorpay"
              ? `order_rzp_${crypto.randomBytes(4).toString("hex")}`
              : `PP-ORD-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

            db.prepare(`
              INSERT INTO invoices (
                id, invoice_number, subscription_id, customer_name, customer_email, billing_country,
                billing_state, tax_id, tax_exempt, gateway, gateway_override, currency,
                subtotal_cents, tax_rate_bps, tax_amount_cents, total_cents, tax_type, tax_breakdown_json,
                status, gateway_order_ref, gateway_payment_ref, due_date, paid_at, notes,
                created_by, created_at, updated_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, '', ?, NULL, ?, ?, ?, ?)
            `).run(
              invId,
              invNumber,
              subId,
              parsed.data.customerName,
              parsed.data.customerEmail,
              parsed.data.billingCountry.toUpperCase(),
              parsed.data.billingState,
              parsed.data.taxId,
              parsed.data.taxExempt ? 1 : 0,
              calc.gateway,
              parsed.data.gatewayOverride ? 1 : 0,
              calc.currency,
              calc.subtotalCents,
              calc.taxRateBps,
              calc.taxAmountCents,
              calc.totalCents,
              calc.taxType,
              JSON.stringify(calc.breakdown),
              orderRef,
              dueDate,
              `Initial subscription invoice for ${plan.name}`,
              actor.sub,
              nowIso,
              nowIso
            );

            db.prepare(`
              INSERT INTO invoice_items (id, invoice_id, description, quantity, unit_price_cents, amount_cents, sac_hsn_code)
              VALUES (?, ?, ?, 1, ?, ?, '998314')
            `).run(`item_${crypto.randomUUID().slice(0, 10)}`, invId, `${plan.name} (${plan.billing_interval})`, calc.subtotalCents, calc.subtotalCents);

            const createdInv = db.prepare("SELECT * FROM invoices WHERE id = ?").get(invId) as Record<string, unknown>;
            initialInvoice = formatInvoiceRow(createdInv);
          }

          recordAudit(db, { id: actor.sub, email: actor.email, role: actor.role }, "subscription.created", "subscription", subId, {
            planCode: plan.code,
            gateway: calc.gateway,
            taxType: calc.taxType,
            totalCents: calc.totalCents
          });

          const createdSub = db.prepare(`
            SELECT s.*, p.name AS plan_name, p.code AS plan_code, p.billing_interval
            FROM subscriptions s JOIN plans p ON p.id = s.plan_id WHERE s.id = ?
          `).get(subId) as Record<string, unknown>;

          sendJson(res, 201, {
            subscription: formatSubscriptionRow(createdSub),
            initialInvoice
          });
          return;
        }

        const subMatch = pathname.match(/^\/api\/subscriptions\/([^/]+)$/);
        if (subMatch) {
          const subId = subMatch[1];
          const existing = db.prepare("SELECT * FROM subscriptions WHERE id = ?").get(subId) as
            | (Record<string, unknown> & { status: SubscriptionStatus; subtotal_cents: number; billing_country: string; billing_state: string; currency: BillingCurrency; tax_exempt: number; plan_id: string })
            | undefined;

          if (!existing) {
            throw new HttpError(404, "Subscription not found");
          }

          if (method === "PATCH") {
            requireRole(actor, ["admin", "editor"]);
            const body = parseJsonBody(await readBody(req));
            const parsed = UpdateSubscriptionSchema.safeParse(body);
            if (!parsed.success) {
              throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid subscription update");
            }
            if (parsed.data.status === "canceled" && !canAccessRoles(actor.role, ["admin"])) {
              throw new HttpError(403, "Only admins may cancel subscriptions");
            }
            if (parsed.data.status && !canTransitionSubscription(existing.status, parsed.data.status)) {
              throw new HttpError(400, `Invalid subscription transition from ${existing.status} to ${parsed.data.status}`);
            }

            let nextPlanId = existing.plan_id;
            let nextSubtotal = existing.subtotal_cents;
            let nextCurrency = existing.currency;
            if (parsed.data.planId && parsed.data.planId !== existing.plan_id) {
              const newPlan = db.prepare("SELECT * FROM plans WHERE id = ?").get(parsed.data.planId) as
                | { id: string; amount_cents: number; currency: BillingCurrency }
                | undefined;
              if (!newPlan) throw new HttpError(404, "Target plan not found");
              nextPlanId = newPlan.id;
              nextSubtotal = newPlan.amount_cents;
              nextCurrency = newPlan.currency;
            }

            const nextCountry = (parsed.data.billingCountry ?? existing.billing_country).toUpperCase();
            const nextState = parsed.data.billingState ?? existing.billing_state;
            const nextTaxExempt = parsed.data.taxExempt ?? Boolean(existing.tax_exempt);
            const calc = calculateTaxAndRouting({
              subtotalCents: nextSubtotal,
              billingCountry: nextCountry,
              billingState: nextState,
              currency: nextCurrency,
              taxExempt: nextTaxExempt
            });

            const nextStatus = parsed.data.status ?? existing.status;
            const cancelAtEnd = parsed.data.cancelAtPeriodEnd ?? Boolean(existing.cancel_at_period_end);
            const now = new Date().toISOString();

            db.prepare(`
              UPDATE subscriptions
              SET plan_id = ?, billing_country = ?, billing_state = ?, tax_exempt = ?,
                  gateway = ?, currency = ?, subtotal_cents = ?, tax_rate_bps = ?,
                  tax_amount_cents = ?, total_cents = ?, tax_type = ?, status = ?,
                  cancel_at_period_end = ?, updated_at = ?
              WHERE id = ?
            `).run(
              nextPlanId,
              nextCountry,
              nextState,
              nextTaxExempt ? 1 : 0,
              calc.gateway,
              calc.currency,
              calc.subtotalCents,
              calc.taxRateBps,
              calc.taxAmountCents,
              calc.totalCents,
              calc.taxType,
              nextStatus,
              cancelAtEnd ? 1 : 0,
              now,
              subId
            );

            recordAudit(db, { id: actor.sub, email: actor.email, role: actor.role }, "subscription.updated", "subscription", subId, {
              status: nextStatus,
              gateway: calc.gateway
            });

            const updated = db.prepare(`
              SELECT s.*, p.name AS plan_name, p.code AS plan_code, p.billing_interval
              FROM subscriptions s JOIN plans p ON p.id = s.plan_id WHERE s.id = ?
            `).get(subId) as Record<string, unknown>;
            sendJson(res, 200, { subscription: formatSubscriptionRow(updated) });
            return;
          }

          if (method === "DELETE") {
            requireRole(actor, ["admin"]);
            db.prepare("DELETE FROM subscriptions WHERE id = ?").run(subId);
            recordAudit(db, { id: actor.sub, email: actor.email, role: actor.role }, "subscription.deleted", "subscription", subId, {});
            sendJson(res, 200, { deleted: true, id: subId });
            return;
          }
        }

        // Invoices List & Create
        if (method === "GET" && pathname === "/api/invoices") {
          const statusFilter = reqUrl.searchParams.get("status");
          const gatewayFilter = reqUrl.searchParams.get("gateway");
          const countryFilter = reqUrl.searchParams.get("country")?.toUpperCase();
          const search = reqUrl.searchParams.get("search")?.toLowerCase().trim();

          const rows = db.prepare("SELECT * FROM invoices ORDER BY created_at DESC").all();
          const invoices = rows
            .map(formatInvoiceRow)
            .filter((inv) => {
              if (statusFilter && inv.status !== statusFilter) return false;
              if (gatewayFilter && inv.gateway !== gatewayFilter) return false;
              if (countryFilter && inv.billingCountry !== countryFilter) return false;
              if (search) {
                const hay = `${inv.invoiceNumber} ${inv.customerName} ${inv.customerEmail} ${inv.id}`.toLowerCase();
                if (!hay.includes(search)) return false;
              }
              return true;
            });

          sendJson(res, 200, { invoices });
          return;
        }

        if (method === "POST" && pathname === "/api/invoices") {
          requireRole(actor, ["admin", "editor"]);
          const body = parseJsonBody(await readBody(req));
          const parsed = CreateInvoiceSchema.safeParse(body);
          if (!parsed.success) {
            throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid invoice payload");
          }
          if (parsed.data.gatewayOverride && !canAccessRoles(actor.role, ["admin"])) {
            throw new HttpError(403, "Only admins may override country-based gateway routing");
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

          const invId = `inv_${crypto.randomUUID().slice(0, 12)}`;
          const invNumber = `GS-INV-${new Date().getUTCFullYear()}-${crypto.randomInt(1000, 9999)}`;
          const nowIso = new Date().toISOString();
          const dueDate = new Date(Date.now() + parsed.data.dueDays * 86400_000).toISOString();
          const status: InvoiceStatus = parsed.data.issueImmediately ? "pending" : "draft";
          const orderRef = calc.gateway === "razorpay"
            ? `order_rzp_${crypto.randomBytes(4).toString("hex")}`
            : `PP-ORD-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;

          db.prepare(`
            INSERT INTO invoices (
              id, invoice_number, subscription_id, customer_name, customer_email, billing_country,
              billing_state, tax_id, tax_exempt, gateway, gateway_override, currency,
              subtotal_cents, tax_rate_bps, tax_amount_cents, total_cents, tax_type, tax_breakdown_json,
              status, gateway_order_ref, gateway_payment_ref, due_date, paid_at, notes,
              created_by, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?, NULL, ?, ?, ?, ?)
          `).run(
            invId,
            invNumber,
            parsed.data.subscriptionId ?? null,
            parsed.data.customerName,
            parsed.data.customerEmail,
            parsed.data.billingCountry.toUpperCase(),
            parsed.data.billingState,
            parsed.data.taxId,
            parsed.data.taxExempt ? 1 : 0,
            calc.gateway,
            parsed.data.gatewayOverride ? 1 : 0,
            calc.currency,
            calc.subtotalCents,
            calc.taxRateBps,
            calc.taxAmountCents,
            calc.totalCents,
            calc.taxType,
            JSON.stringify(calc.breakdown),
            status,
            orderRef,
            dueDate,
            parsed.data.notes,
            actor.sub,
            nowIso,
            nowIso
          );

          const insertItem = db.prepare(`
            INSERT INTO invoice_items (id, invoice_id, description, quantity, unit_price_cents, amount_cents, sac_hsn_code)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `);
          for (const item of parsed.data.items) {
            insertItem.run(
              `item_${crypto.randomUUID().slice(0, 10)}`,
              invId,
              item.description,
              item.quantity,
              item.unitPriceCents,
              item.quantity * item.unitPriceCents,
              item.sacHsnCode
            );
          }

          recordAudit(db, { id: actor.sub, email: actor.email, role: actor.role }, "invoice.created", "invoice", invId, {
            invoiceNumber: invNumber,
            gateway: calc.gateway,
            taxType: calc.taxType,
            totalCents: calc.totalCents,
            currency: calc.currency
          });

          const created = db.prepare("SELECT * FROM invoices WHERE id = ?").get(invId) as Record<string, unknown>;
          const items = db.prepare("SELECT * FROM invoice_items WHERE invoice_id = ?").all(invId);
          sendJson(res, 201, { invoice: formatInvoiceRow(created), items });
          return;
        }

        // Invoice Transition
        const invTransitionMatch = pathname.match(/^\/api\/invoices\/([^/]+)\/transition$/);
        if (method === "POST" && invTransitionMatch) {
          requireRole(actor, ["admin", "editor"]);
          const invId = invTransitionMatch[1];
          const body = parseJsonBody(await readBody(req));
          const parsed = InvoiceTransitionSchema.safeParse(body);
          if (!parsed.success) {
            throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid transition payload");
          }

          if ((parsed.data.status === "refunded" || parsed.data.status === "void") && !canAccessRoles(actor.role, ["admin"])) {
            throw new HttpError(403, "Only admins may refund or void invoices");
          }

          const existing = db.prepare("SELECT * FROM invoices WHERE id = ?").get(invId) as
            | (Record<string, unknown> & { status: InvoiceStatus; subscription_id: string | null })
            | undefined;
          if (!existing) throw new HttpError(404, "Invoice not found");

          if (!canTransitionInvoice(existing.status, parsed.data.status)) {
            throw new HttpError(400, `Cannot transition invoice from '${existing.status}' to '${parsed.data.status}'`);
          }

          const nowIso = new Date().toISOString();
          const paymentRef = parsed.data.gatewayPaymentRef ?? String(existing.gateway_payment_ref ?? "");
          db.prepare(`
            UPDATE invoices
            SET status = ?,
                gateway_payment_ref = ?,
                paid_at = CASE WHEN ? = 'paid' THEN ? ELSE paid_at END,
                updated_at = ?
            WHERE id = ?
          `).run(parsed.data.status, paymentRef, parsed.data.status, nowIso, nowIso, invId);

          if (existing.subscription_id && parsed.data.status === "paid") {
            db.prepare("UPDATE subscriptions SET status = 'active', updated_at = ? WHERE id = ? AND status != 'canceled'").run(
              nowIso,
              existing.subscription_id
            );
          }

          recordAudit(db, { id: actor.sub, email: actor.email, role: actor.role }, "invoice.transitioned", "invoice", invId, {
            from: existing.status,
            to: parsed.data.status,
            reason: parsed.data.reason ?? ""
          });

          const updated = db.prepare("SELECT * FROM invoices WHERE id = ?").get(invId) as Record<string, unknown>;
          sendJson(res, 200, { invoice: formatInvoiceRow(updated) });
          return;
        }

        // Single Invoice GET / PATCH / DELETE
        const invMatch = pathname.match(/^\/api\/invoices\/([^/]+)$/);
        if (invMatch) {
          const invId = invMatch[1];
          const existing = db.prepare("SELECT * FROM invoices WHERE id = ?").get(invId) as
            | (Record<string, unknown> & { status: InvoiceStatus; subtotal_cents: number; billing_country: string; billing_state: string; currency: BillingCurrency; tax_exempt: number; gateway_override: number; gateway: GatewayType })
            | undefined;
          if (!existing) throw new HttpError(404, "Invoice not found");

          if (method === "GET") {
            const items = db.prepare("SELECT * FROM invoice_items WHERE invoice_id = ?").all(invId);
            sendJson(res, 200, { invoice: formatInvoiceRow(existing), items });
            return;
          }

          if (method === "PATCH") {
            requireRole(actor, ["admin", "editor"]);
            if (existing.status !== "draft") {
              throw new HttpError(400, "Only draft invoices can be edited");
            }
            const body = parseJsonBody(await readBody(req));
            const parsed = UpdateInvoiceSchema.safeParse(body);
            if (!parsed.success) {
              throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid invoice update payload");
            }

            let subtotalCents = existing.subtotal_cents;
            if (parsed.data.items) {
              subtotalCents = parsed.data.items.reduce(
                (sum, item) => sum + item.quantity * item.unitPriceCents,
                0
              );
              db.prepare("DELETE FROM invoice_items WHERE invoice_id = ?").run(invId);
              const insertItem = db.prepare(`
                INSERT INTO invoice_items (id, invoice_id, description, quantity, unit_price_cents, amount_cents, sac_hsn_code)
                VALUES (?, ?, ?, ?, ?, ?, ?)
              `);
              for (const item of parsed.data.items) {
                insertItem.run(
                  `item_${crypto.randomUUID().slice(0, 10)}`,
                  invId,
                  item.description,
                  item.quantity,
                  item.unitPriceCents,
                  item.quantity * item.unitPriceCents,
                  item.sacHsnCode
                );
              }
            }

            const nextCountry = (parsed.data.billingCountry ?? existing.billing_country).toUpperCase();
            const nextState = parsed.data.billingState ?? existing.billing_state;
            const nextTaxExempt = parsed.data.taxExempt ?? Boolean(existing.tax_exempt);
            const nextCurrency = parsed.data.currency ?? existing.currency;
            const calc = calculateTaxAndRouting({
              subtotalCents,
              billingCountry: nextCountry,
              billingState: nextState,
              currency: nextCurrency,
              taxExempt: nextTaxExempt,
              gatewayOverride: existing.gateway_override ? existing.gateway : undefined
            });

            const now = new Date().toISOString();
            db.prepare(`
              UPDATE invoices
              SET customer_name = ?, customer_email = ?, billing_country = ?, billing_state = ?,
                  tax_id = ?, tax_exempt = ?, gateway = ?, currency = ?, subtotal_cents = ?,
                  tax_rate_bps = ?, tax_amount_cents = ?, total_cents = ?, tax_type = ?,
                  tax_breakdown_json = ?, notes = ?, updated_at = ?
              WHERE id = ?
            `).run(
              parsed.data.customerName ?? String(existing.customer_name),
              parsed.data.customerEmail ?? String(existing.customer_email),
              nextCountry,
              nextState,
              parsed.data.taxId ?? String(existing.tax_id ?? ""),
              nextTaxExempt ? 1 : 0,
              calc.gateway,
              calc.currency,
              calc.subtotalCents,
              calc.taxRateBps,
              calc.taxAmountCents,
              calc.totalCents,
              calc.taxType,
              JSON.stringify(calc.breakdown),
              parsed.data.notes ?? String(existing.notes ?? ""),
              now,
              invId
            );

            const updated = db.prepare("SELECT * FROM invoices WHERE id = ?").get(invId) as Record<string, unknown>;
            const items = db.prepare("SELECT * FROM invoice_items WHERE invoice_id = ?").all(invId);
            sendJson(res, 200, { invoice: formatInvoiceRow(updated), items });
            return;
          }

          if (method === "DELETE") {
            requireRole(actor, ["admin"]);
            db.prepare("DELETE FROM invoices WHERE id = ?").run(invId);
            recordAudit(db, { id: actor.sub, email: actor.email, role: actor.role }, "invoice.deleted", "invoice", invId, {});
            sendJson(res, 200, { deleted: true, id: invId });
            return;
          }
        }

        // Webhook Events Inspector
        if (method === "GET" && pathname === "/api/webhooks/events") {
          const rows = db.prepare("SELECT * FROM webhook_events ORDER BY received_at DESC LIMIT 100").all();
          const events = rows.map((r) => ({
            id: String(r.id),
            idempotencyKey: String(r.idempotency_key),
            eventType: String(r.event_type),
            gateway: String(r.gateway),
            invoiceId: r.invoice_id ? String(r.invoice_id) : null,
            subscriptionId: r.subscription_id ? String(r.subscription_id) : null,
            gatewayTxId: String(r.gateway_tx_id ?? ""),
            signatureValid: Boolean(r.signature_valid),
            status: String(r.status),
            payload: JSON.parse(String(r.payload_json ?? "{}")),
            response: JSON.parse(String(r.response_json ?? "{}")),
            receivedAt: String(r.received_at),
            processedAt: r.processed_at ? String(r.processed_at) : null
          }));
          sendJson(res, 200, { events });
          return;
        }

        // Simulate HMAC-SHA256 Signed Payment Webhook (for UI Inspector & Demo)
        if (method === "POST" && pathname === "/api/webhooks/simulate") {
          requireRole(actor, ["admin", "editor"]);
          const body = parseJsonBody(await readBody(req));
          const parsed = SimulateWebhookSchema.safeParse(body);
          if (!parsed.success) {
            throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid simulate payload");
          }

          const inv = db.prepare("SELECT id, gateway, total_cents, currency FROM invoices WHERE id = ?").get(parsed.data.invoiceId) as
            | { id: string; gateway: GatewayType; total_cents: number; currency: BillingCurrency }
            | undefined;
          if (!inv) throw new HttpError(404, "Invoice not found");

          const eventId = parsed.data.eventId ?? `evt_sim_${crypto.randomBytes(4).toString("hex")}`;
          const gatewayTxId = inv.gateway === "razorpay"
            ? `pay_rzp_${crypto.randomBytes(5).toString("hex")}`
            : `PP-CAP-${crypto.randomBytes(5).toString("hex").toUpperCase()}`;

          const payload = {
            eventId,
            eventType: parsed.data.eventType,
            gateway: inv.gateway,
            invoiceId: inv.id,
            gatewayTxId,
            amountCents: inv.total_cents,
            currency: inv.currency
          };
          const rawWebhookBody = JSON.stringify(payload);
          const { signature, timestamp } = signWebhookPayload(rawWebhookBody, security.webhookSecret);

          const result = processWebhookSettlement({
            rawBody: rawWebhookBody,
            signatureHeader: signature,
            timestampHeader: timestamp,
            idempotencyHeader: eventId
          });

          sendJson(res, result.status, {
            ...result.body,
            signedHeaders: {
              "X-GS-Signature": signature,
              "X-GS-Timestamp": timestamp,
              "X-Idempotency-Key": eventId
            }
          });
          return;
        }

        // Audit Logs
        if (method === "GET" && pathname === "/api/audit-logs") {
          const rows = db.prepare("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 100").all();
          const logs = rows.map((r) => ({
            id: String(r.id),
            actorId: r.actor_id ? String(r.actor_id) : null,
            actorEmail: String(r.actor_email),
            actorRole: String(r.actor_role),
            action: String(r.action),
            entityType: String(r.entity_type),
            entityId: String(r.entity_id),
            details: JSON.parse(String(r.details_json ?? "{}")),
            createdAt: String(r.created_at)
          }));
          sendJson(res, 200, { logs });
          return;
        }

        throw new HttpError(404, `API endpoint not found: ${method} ${pathname}`);
      }

      // Static frontend serving (with path traversal guard + SPA fallback)
      if (method === "GET" && fs.existsSync(staticDir)) {
        const safeRel = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
        const resolved = path.resolve(staticDir, safeRel);
        const rootResolved = path.resolve(staticDir);

        if (!resolved.startsWith(rootResolved)) {
          sendJson(res, 403, { error: "Forbidden path" });
          return;
        }

        const targetFile = fs.existsSync(resolved) && fs.statSync(resolved).isFile()
          ? resolved
          : path.join(rootResolved, "index.html");

        if (fs.existsSync(targetFile) && fs.statSync(targetFile).isFile()) {
          const ext = path.extname(targetFile);
          res.writeHead(200, {
            "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
            "X-Content-Type-Options": "nosniff"
          });
          fs.createReadStream(targetFile).pipe(res);
          return;
        }
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message });
        return;
      }
      const message = err instanceof Error ? err.message : "Internal server error";
      sendJson(res, 500, { error: message });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve());
  });

  const address = server.address();
  const actualPort = typeof address === "object" && address ? address.port : port;

  return {
    server,
    db,
    security,
    port: actualPort,
    url: `http://${host}:${actualPort}`,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      db.close();
    }
  };
}

const isDirectExecution =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectExecution) {
  const seedDemoData = process.env.SEED_DEMO_DATA !== "false";
  startBillingServer({ seedDemoData }).then((instance) => {
    console.log(`[gs-billing-hub] Standalone server listening on ${instance.url}`);
  });
}
