import { z } from "zod";

export const registerSchema = z.object({
  email: z.string().trim().email("Valid email is required").max(254),
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(120),
  password: z.string().min(8, "Password must be at least 8 characters").max(128)
});

export const loginSchema = z.object({
  email: z.string().trim().email("Valid email is required"),
  password: z.string().min(1, "Password is required")
});

export const roleUpdateSchema = z.object({
  role: z.enum(["admin", "editor", "viewer"])
});

export const supplierCreateSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(32)
    .regex(/^[A-Z0-9_-]+$/i, "Supplier code must be alphanumeric with - or _"),
  name: z.string().trim().min(2).max(160),
  contactName: z.string().trim().max(120).optional().default(""),
  contactEmail: z.string().trim().email().or(z.literal("")).optional().default(""),
  phone: z.string().trim().max(40).optional().default(""),
  leadTimeDays: z.number().int().min(0).max(365).optional().default(7),
  paymentTerms: z.string().trim().max(64).optional().default("Net 30")
});

export const supplierUpdateSchema = supplierCreateSchema.partial().extend({
  isActive: z.boolean().optional()
});

export const skuCreateSchema = z.object({
  skuCode: z
    .string()
    .trim()
    .min(2)
    .max(48)
    .regex(/^[A-Z0-9_-]+$/i, "SKU code must be alphanumeric with - or _"),
  name: z.string().trim().min(2).max(160),
  description: z.string().trim().max(500).optional().default(""),
  category: z.string().trim().min(2).max(80),
  binLocation: z.string().trim().min(1).max(40).optional().default("A-01-01"),
  unitCostCents: z.number().int().min(0).max(100_000_000),
  sellPriceCents: z.number().int().min(0).max(100_000_000),
  stockQty: z.number().int().min(0).max(10_000_000).optional().default(0),
  reorderPoint: z.number().int().min(0).max(1_000_000).optional().default(10),
  reorderQty: z.number().int().min(1).max(1_000_000).optional().default(25),
  supplierId: z.string().trim().min(1).nullable().optional().default(null)
});

export const skuUpdateSchema = skuCreateSchema.partial().extend({
  isActive: z.boolean().optional()
});

export const stockMovementSchema = z.object({
  skuId: z.string().trim().min(1, "skuId is required"),
  movementType: z.enum(["in", "out", "audit"]),
  quantity: z.number().int().min(0, "quantity must be a non-negative integer").max(10_000_000),
  referenceType: z.string().trim().max(40).optional().default("manual"),
  referenceId: z.string().trim().max(80).optional().default(""),
  reason: z.string().trim().min(2, "Reason is required").max(300)
});

export const purchaseOrderItemInputSchema = z.object({
  skuId: z.string().trim().min(1),
  quantity: z.number().int().min(1).max(1_000_000),
  unitCostCents: z.number().int().min(0).max(100_000_000).optional()
});

export const purchaseOrderCreateSchema = z.object({
  supplierId: z.string().trim().min(1, "supplierId is required"),
  expectedDate: z.string().trim().max(32).optional().default(""),
  notes: z.string().trim().max(500).optional().default(""),
  items: z.array(purchaseOrderItemInputSchema).min(1, "At least one line item is required")
});

export const purchaseOrderTransitionSchema = z.object({
  status: z.enum(["ordered", "received", "cancelled"]),
  notes: z.string().trim().max(500).optional()
});

export const scannerWebhookSchema = z.object({
  eventId: z.string().trim().max(100).optional(),
  scannerId: z.string().trim().min(2, "scannerId is required").max(80),
  action: z.enum(["scan_in", "scan_out", "cycle_count"]),
  skuCode: z.string().trim().min(2, "skuCode is required").max(48),
  quantity: z.number().int().min(0).max(10_000_000),
  binLocation: z.string().trim().max(40).optional(),
  note: z.string().trim().max(300).optional().default("")
});

export function formatZodError(error: z.ZodError): string {
  return error.issues
    .map((issue) => {
      const path = issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
      return `${path}${issue.message}`;
    })
    .join("; ");
}
