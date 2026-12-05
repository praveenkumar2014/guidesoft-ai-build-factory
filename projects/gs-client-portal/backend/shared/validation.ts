import { z } from "zod";

export const RoleSchema = z.enum(["admin", "editor", "viewer"]);
export const EngagementStatusSchema = z.enum(["discovery", "active", "on_hold", "completed"]);
export const MilestoneStatusSchema = z.enum([
  "draft",
  "in_review",
  "approved",
  "revision_requested"
]);
export const ArtifactTypeSchema = z.enum([
  "architecture_doc",
  "release_build",
  "security_report",
  "design_spec",
  "runbook"
]);
export const BudgetCategorySchema = z.enum([
  "engineering",
  "cloud_infra",
  "design",
  "qa_security",
  "retainer"
]);

export const RegisterSchema = z.object({
  email: z.string().trim().email().max(180),
  password: z.string().min(8).max(128),
  fullName: z.string().trim().min(2).max(120),
  company: z.string().trim().min(2).max(120).default("GS IT Solutions"),
  role: RoleSchema.default("viewer")
});

export const LoginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1)
});

export const UpdateUserRoleSchema = z.object({
  role: RoleSchema
});

export const CreateEngagementSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^[A-Z0-9-]{4,32}$/, "Code must be 4-32 uppercase alphanumeric/hyphen characters"),
  clientName: z.string().trim().min(2).max(140),
  title: z.string().trim().min(3).max(180),
  description: z.string().trim().min(5).max(2000),
  status: EngagementStatusSchema.default("active"),
  totalBudgetCents: z.number().int().min(0).max(1_000_000_000_00),
  currency: z.string().trim().length(3).default("USD"),
  accountLeadEmail: z.string().trim().email(),
  startDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
  targetEndDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/)
});

export const UpdateEngagementSchema = CreateEngagementSchema.partial().omit({ code: true });

export const CreateMilestoneSchema = z.object({
  engagementId: z.string().trim().min(1),
  title: z.string().trim().min(3).max(180),
  description: z.string().trim().min(5).max(2000),
  deliverableUrl: z.string().trim().max(500).optional().default(""),
  dueDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/),
  budgetAllocationCents: z.number().int().min(0).default(0)
});

export const UpdateMilestoneSchema = z.object({
  title: z.string().trim().min(3).max(180).optional(),
  description: z.string().trim().min(5).max(2000).optional(),
  deliverableUrl: z.string().trim().max(500).optional(),
  dueDate: z.string().trim().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  budgetAllocationCents: z.number().int().min(0).optional()
});

export const TransitionMilestoneSchema = z.object({
  targetStatus: MilestoneStatusSchema,
  reviewerNotes: z.string().trim().max(1000).optional().default("")
});

export const CreateDeliverableSchema = z.object({
  milestoneId: z.string().trim().min(1),
  name: z.string().trim().min(2).max(160),
  artifactType: ArtifactTypeSchema,
  storageKey: z.string().trim().min(3).max(300),
  checksumSha256: z.string().trim().regex(/^[a-fA-F0-9]{64}$/, "Must be a 64-char SHA-256 hex digest"),
  notes: z.string().trim().max(1000).optional().default("")
});

export const CreateBudgetEntrySchema = z.object({
  engagementId: z.string().trim().min(1),
  milestoneId: z.string().trim().optional().nullable(),
  category: BudgetCategorySchema,
  description: z.string().trim().min(3).max(300),
  amountCents: z.number().int().positive().max(500_000_000_00)
});

export const InboundWebhookSchema = z.object({
  eventType: z.enum([
    "milestone.external_verified",
    "milestone.client_acknowledged",
    "deliverable.checksum_attested"
  ]),
  milestoneId: z.string().trim().min(1).optional(),
  engagementCode: z.string().trim().min(1).optional(),
  actor: z.string().trim().min(1).default("external-ci-runner"),
  notes: z.string().trim().max(500).optional().default("")
});

export type MilestoneStatus = z.infer<typeof MilestoneStatusSchema>;

export const ALLOWED_MILESTONE_TRANSITIONS: Record<MilestoneStatus, MilestoneStatus[]> = {
  draft: ["in_review"],
  in_review: ["approved", "revision_requested"],
  revision_requested: ["in_review"],
  approved: []
};
