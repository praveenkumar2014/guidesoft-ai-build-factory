import { z } from "zod";

export const PIPELINE_STAGES = ["new", "qualified", "proposal", "won", "lost"] as const;
export type PipelineStage = (typeof PIPELINE_STAGES)[number];

export const STAGE_DEFAULT_PROBABILITY: Record<PipelineStage, number> = {
  new: 15,
  qualified: 40,
  proposal: 70,
  won: 100,
  lost: 0
};

export const ROLES = ["admin", "editor", "viewer"] as const;
export const ACTIVITY_TYPES = ["note", "call", "email", "meeting", "stage_change"] as const;

export const RegisterSchema = z.object({
  email: z.string().trim().email("Valid email address is required").max(160),
  password: z.string().min(8, "Password must be at least 8 characters").max(128),
  fullName: z.string().trim().min(2, "Full name is required").max(120)
});

export const LoginSchema = z.object({
  email: z.string().trim().email("Valid email address is required"),
  password: z.string().min(1, "Password is required")
});

export const UpdateUserRoleSchema = z.object({
  role: z.enum(ROLES)
});

export const CreateDealSchema = z.object({
  title: z.string().trim().min(2, "Deal title must be at least 2 characters").max(160),
  company: z.string().trim().min(1, "Company name is required").max(140),
  contactName: z.string().trim().min(1, "Contact name is required").max(120),
  contactEmail: z.string().trim().email("Valid contact email is required").max(160),
  contactPhone: z.string().trim().max(40).optional().default(""),
  stage: z.enum(PIPELINE_STAGES).optional().default("new"),
  valueCents: z.number().int().min(0, "Deal value cannot be negative").max(1_000_000_000_00),
  currency: z.string().trim().min(3).max(3).optional().default("USD"),
  probability: z.number().int().min(0).max(100).optional(),
  source: z.string().trim().min(1).max(60).optional().default("manual"),
  notes: z.string().trim().max(4000).optional().default(""),
  expectedCloseDate: z.string().trim().max(32).optional().default(""),
  ownerId: z.string().trim().optional()
});

export const UpdateDealSchema = z
  .object({
    title: z.string().trim().min(2).max(160).optional(),
    company: z.string().trim().min(1).max(140).optional(),
    contactName: z.string().trim().min(1).max(120).optional(),
    contactEmail: z.string().trim().email().max(160).optional(),
    contactPhone: z.string().trim().max(40).optional(),
    stage: z.enum(PIPELINE_STAGES).optional(),
    valueCents: z.number().int().min(0).max(1_000_000_000_00).optional(),
    currency: z.string().trim().min(3).max(3).optional(),
    probability: z.number().int().min(0).max(100).optional(),
    source: z.string().trim().min(1).max(60).optional(),
    notes: z.string().trim().max(4000).optional(),
    expectedCloseDate: z.string().trim().max(32).optional(),
    ownerId: z.string().trim().nullable().optional()
  })
  .refine((obj) => Object.keys(obj).length > 0, {
    message: "At least one field must be provided for update"
  });

export const CreateActivitySchema = z.object({
  activityType: z.enum(["note", "call", "email", "meeting"]).default("note"),
  content: z.string().trim().min(1, "Activity note cannot be empty").max(3000)
});

export const InboundLeadWebhookSchema = z.object({
  eventId: z.string().trim().max(120).optional(),
  title: z.string().trim().min(2).max(160).optional(),
  company: z.string().trim().min(1, "company is required").max(140),
  contactName: z.string().trim().min(1, "contactName is required").max(120),
  contactEmail: z.string().trim().email("Valid contactEmail is required").max(160),
  contactPhone: z.string().trim().max(40).optional().default(""),
  estimatedValueCents: z.number().int().min(0).max(1_000_000_000_00).optional().default(0),
  source: z.string().trim().min(1).max(60).optional().default("inbound-webhook"),
  notes: z.string().trim().max(4000).optional().default("")
});
