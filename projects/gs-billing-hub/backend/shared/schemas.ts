import { z } from "zod";

export const CurrencySchema = z.enum(["INR", "USD", "EUR", "GBP", "SGD", "AUD"]);
export const GatewaySchema = z.enum(["razorpay", "paypal"]);
export const RoleSchema = z.enum(["admin", "editor", "viewer"]);
export const BillingIntervalSchema = z.enum(["monthly", "quarterly", "yearly"]);
export const InvoiceStatusSchema = z.enum([
  "draft",
  "pending",
  "authorized",
  "paid",
  "failed",
  "refunded",
  "void"
]);
export const SubscriptionStatusSchema = z.enum([
  "trialing",
  "active",
  "past_due",
  "paused",
  "canceled"
]);

export const RegisterSchema = z.object({
  email: z.string().trim().email().max(160),
  name: z.string().trim().min(2).max(120),
  password: z.string().min(8).max(128)
});

export const LoginSchema = z.object({
  email: z.string().trim().email().max(160),
  password: z.string().min(1).max(128)
});

export const CreateUserAdminSchema = z.object({
  email: z.string().trim().email().max(160),
  name: z.string().trim().min(2).max(120),
  password: z.string().min(8).max(128),
  role: RoleSchema
});

export const UpdateUserRoleSchema = z.object({
  role: RoleSchema
});

export const TaxRoutingPreviewSchema = z.object({
  subtotalCents: z.number().int().min(0).max(1_000_000_000),
  billingCountry: z.string().trim().length(2),
  billingState: z.string().trim().max(32).optional().default(""),
  currency: CurrencySchema.optional(),
  taxExempt: z.boolean().optional().default(false),
  gatewayOverride: GatewaySchema.optional()
});

export const CreatePlanSchema = z.object({
  code: z.string().trim().min(2).max(48).regex(/^[a-z0-9_-]+$/i),
  name: z.string().trim().min(2).max(120),
  description: z.string().trim().max(400).optional().default(""),
  amountCents: z.number().int().min(0).max(1_000_000_000),
  currency: CurrencySchema,
  billingInterval: BillingIntervalSchema,
  trialDays: z.number().int().min(0).max(365).optional().default(0)
});

export const CreateSubscriptionSchema = z.object({
  planId: z.string().trim().min(1),
  customerName: z.string().trim().min(2).max(140),
  customerEmail: z.string().trim().email().max(160),
  billingCountry: z.string().trim().length(2),
  billingState: z.string().trim().max(32).optional().default(""),
  taxId: z.string().trim().max(40).optional().default(""),
  taxExempt: z.boolean().optional().default(false),
  gatewayOverride: GatewaySchema.optional(),
  generateInitialInvoice: z.boolean().optional().default(true)
});

export const UpdateSubscriptionSchema = z.object({
  status: SubscriptionStatusSchema.optional(),
  planId: z.string().trim().min(1).optional(),
  billingCountry: z.string().trim().length(2).optional(),
  billingState: z.string().trim().max(32).optional(),
  taxExempt: z.boolean().optional(),
  cancelAtPeriodEnd: z.boolean().optional()
});

export const InvoiceItemInputSchema = z.object({
  description: z.string().trim().min(1).max(200),
  quantity: z.number().int().min(1).max(100_000),
  unitPriceCents: z.number().int().min(0).max(1_000_000_000),
  sacHsnCode: z.string().trim().max(24).optional().default("998314")
});

export const CreateInvoiceSchema = z.object({
  customerName: z.string().trim().min(2).max(140),
  customerEmail: z.string().trim().email().max(160),
  billingCountry: z.string().trim().length(2),
  billingState: z.string().trim().max(32).optional().default(""),
  taxId: z.string().trim().max(40).optional().default(""),
  taxExempt: z.boolean().optional().default(false),
  currency: CurrencySchema.optional(),
  gatewayOverride: GatewaySchema.optional(),
  subscriptionId: z.string().trim().optional(),
  dueDays: z.number().int().min(0).max(365).optional().default(14),
  notes: z.string().trim().max(500).optional().default(""),
  issueImmediately: z.boolean().optional().default(false),
  items: z.array(InvoiceItemInputSchema).min(1).max(50)
});

export const UpdateInvoiceSchema = z.object({
  customerName: z.string().trim().min(2).max(140).optional(),
  customerEmail: z.string().trim().email().max(160).optional(),
  billingCountry: z.string().trim().length(2).optional(),
  billingState: z.string().trim().max(32).optional(),
  taxId: z.string().trim().max(40).optional(),
  taxExempt: z.boolean().optional(),
  currency: CurrencySchema.optional(),
  notes: z.string().trim().max(500).optional(),
  items: z.array(InvoiceItemInputSchema).min(1).max(50).optional()
});

export const InvoiceTransitionSchema = z.object({
  status: InvoiceStatusSchema,
  gatewayPaymentRef: z.string().trim().max(140).optional(),
  reason: z.string().trim().max(240).optional()
});

export const PaymentWebhookSchema = z.object({
  eventId: z.string().trim().min(3).max(120),
  eventType: z.enum([
    "payment.authorized",
    "payment.captured",
    "payment.paid",
    "payment.failed",
    "payment.refunded"
  ]),
  gateway: GatewaySchema,
  invoiceId: z.string().trim().min(1),
  gatewayTxId: z.string().trim().min(2).max(140),
  amountCents: z.number().int().min(0).optional(),
  currency: CurrencySchema.optional(),
  metadata: z.record(z.unknown()).optional()
});

export const SimulateWebhookSchema = z.object({
  invoiceId: z.string().trim().min(1),
  eventType: z.enum([
    "payment.authorized",
    "payment.captured",
    "payment.paid",
    "payment.failed",
    "payment.refunded"
  ]),
  eventId: z.string().trim().min(3).max(120).optional()
});
