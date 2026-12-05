import { z } from "zod";

export const roleSchema = z.enum(["admin", "editor", "viewer"]);
export const monitorStatusSchema = z.enum(["up", "degraded", "down"]);
export const httpMethodSchema = z.enum(["GET", "POST", "HEAD"]);
export const regionSchema = z.enum(["us-east", "us-west", "eu-west", "ap-south"]);
export const incidentSeveritySchema = z.enum(["critical", "high", "medium", "low"]);
export const incidentStatusSchema = z.enum(["open", "acknowledged", "resolved"]);

export const registerSchema = z.object({
  email: z.string().trim().email("Valid email is required").max(160),
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(100),
  password: z.string().min(8, "Password must be at least 8 characters").max(128)
});

export const loginSchema = z.object({
  email: z.string().trim().email("Valid email is required"),
  password: z.string().min(1, "Password is required")
});

export const createUserSchema = z.object({
  email: z.string().trim().email().max(160),
  name: z.string().trim().min(2).max(100),
  password: z.string().min(8).max(128),
  role: roleSchema
});

export const updateRoleSchema = z.object({
  role: roleSchema
});

export const createMonitorSchema = z.object({
  name: z.string().trim().min(2, "Monitor name must be at least 2 characters").max(120),
  url: z
    .string()
    .trim()
    .url("Must be a valid http(s) URL")
    .refine((val) => val.startsWith("http://") || val.startsWith("https://"), {
      message: "URL must start with http:// or https://"
    }),
  method: httpMethodSchema.default("GET"),
  region: regionSchema.default("us-east"),
  intervalSeconds: z.number().int().min(10).max(3600).default(60),
  timeoutMs: z.number().int().min(200).max(30000).default(5000),
  expectedStatus: z.number().int().min(100).max(599).default(200),
  isPublic: z.boolean().default(true)
});

export const updateMonitorSchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    url: z
      .string()
      .trim()
      .url()
      .refine((val) => val.startsWith("http://") || val.startsWith("https://"), {
        message: "URL must start with http:// or https://"
      })
      .optional(),
    method: httpMethodSchema.optional(),
    region: regionSchema.optional(),
    intervalSeconds: z.number().int().min(10).max(3600).optional(),
    timeoutMs: z.number().int().min(200).max(30000).optional(),
    expectedStatus: z.number().int().min(100).max(599).optional(),
    status: monitorStatusSchema.optional(),
    isPublic: z.boolean().optional()
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: "At least one field must be provided for update"
  });

export const simulateCheckSchema = z.object({
  simulateStatus: monitorStatusSchema.optional(),
  latencyMs: z.number().int().min(1).max(30000).optional(),
  statusCode: z.number().int().min(100).max(599).optional(),
  region: regionSchema.optional(),
  errorMessage: z.string().trim().max(300).optional()
});

export const createIncidentSchema = z.object({
  monitorId: z.string().trim().min(1).optional().nullable(),
  title: z.string().trim().min(3, "Incident title must be at least 3 characters").max(180),
  description: z.string().trim().min(3, "Description must be at least 3 characters").max(2000),
  severity: incidentSeveritySchema.default("high")
});

export const incidentNoteSchema = z.object({
  note: z.string().trim().max(500).optional()
});

export const inboundAlertWebhookSchema = z.object({
  eventType: z.enum(["monitor.down", "monitor.degraded", "monitor.recovered", "alert.fired"]),
  monitorId: z.string().trim().optional(),
  monitorName: z.string().trim().min(1).max(120).optional(),
  severity: incidentSeveritySchema.default("critical"),
  title: z.string().trim().min(3).max(180),
  description: z.string().trim().min(3).max(2000),
  latencyMs: z.number().int().min(0).max(60000).optional()
});

export const testWebhookDispatchSchema = z.object({
  eventType: z.enum(["monitor.down", "monitor.degraded", "monitor.recovered", "alert.fired"]).default("alert.fired"),
  monitorId: z.string().trim().optional(),
  severity: incidentSeveritySchema.default("high"),
  title: z.string().trim().min(3).max(180),
  description: z.string().trim().min(3).max(2000),
  targetUrl: z.string().trim().url().optional()
});
