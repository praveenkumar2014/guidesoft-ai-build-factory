import { z } from "zod";

export const registerSchema = z.object({
  email: z.string().trim().email("Valid email is required").max(160),
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(100),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(128)
});

export const loginSchema = z.object({
  email: z.string().trim().email("Valid email is required"),
  password: z.string().min(1, "Password is required")
});

export const updateUserRoleSchema = z.object({
  role: z.enum(["admin", "editor", "viewer"])
});

const safeHttpUrlSchema = z
  .string()
  .trim()
  .url("Must be a valid HTTP or HTTPS URL")
  .refine((val) => {
    try {
      const parsed = new URL(val);
      return parsed.protocol === "http:" || parsed.protocol === "https:";
    } catch {
      return false;
    }
  }, "Only http:// and https:// URLs are permitted");

export const createSubscriptionSchema = z.object({
  name: z.string().trim().min(2, "Subscription name is required").max(120),
  targetUrl: safeHttpUrlSchema,
  description: z.string().trim().max(400).optional().default(""),
  eventPatterns: z
    .array(z.string().trim().min(1).max(100))
    .min(1, "At least one event pattern is required")
    .max(25),
  customHeaders: z.record(z.string(), z.string()).optional().default({}),
  maxRetries: z.number().int().min(1).max(10).optional().default(3),
  active: z.boolean().optional().default(true)
});

export const updateSubscriptionSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  targetUrl: safeHttpUrlSchema.optional(),
  description: z.string().trim().max(400).optional(),
  eventPatterns: z.array(z.string().trim().min(1).max(100)).min(1).max(25).optional(),
  customHeaders: z.record(z.string(), z.string()).optional(),
  maxRetries: z.number().int().min(1).max(10).optional(),
  active: z.boolean().optional()
});

export const publishEventSchema = z.object({
  eventType: z
    .string()
    .trim()
    .min(2, "eventType is required")
    .max(120)
    .regex(/^[a-zA-Z0-9._-]+$/, "eventType must only contain letters, numbers, '.', '_', '-'"),
  source: z.string().trim().min(1).max(100).optional().default("gs.control-plane"),
  idempotencyKey: z.string().trim().max(120).optional(),
  payload: z.record(z.string(), z.unknown())
});

export const deliveryFilterSchema = z.object({
  status: z.enum(["all", "delivered", "failed", "dead_letter", "pending"]).optional().default("all"),
  subscriptionId: z.string().optional(),
  eventType: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50)
});
