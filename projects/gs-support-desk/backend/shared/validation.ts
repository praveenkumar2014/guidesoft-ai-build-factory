import { z } from "zod";

export const TicketPrioritySchema = z.enum(["urgent", "high", "normal", "low"]);
export type TicketPriority = z.infer<typeof TicketPrioritySchema>;

export const TicketStatusSchema = z.enum(["open", "pending", "resolved", "closed"]);
export type TicketStatus = z.infer<typeof TicketStatusSchema>;

export const CommentVisibilitySchema = z.enum(["public", "internal"]);
export type CommentVisibility = z.infer<typeof CommentVisibilitySchema>;

export const RoleSchema = z.enum(["admin", "editor", "viewer"]);

export const RegisterInputSchema = z.object({
  email: z.string().trim().email().max(180),
  name: z.string().trim().min(2).max(100),
  password: z.string().min(8).max(128)
});

export const LoginInputSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1).max(128)
});

export const UpdateRoleInputSchema = z.object({
  role: RoleSchema
});

export const CreateTicketInputSchema = z.object({
  subject: z.string().trim().min(4).max(180),
  description: z.string().trim().min(10).max(5000),
  priority: TicketPrioritySchema.default("normal"),
  category: z.string().trim().min(2).max(60).default("general"),
  assigneeId: z.string().trim().min(1).optional().nullable()
});

export const UpdateTicketInputSchema = z
  .object({
    subject: z.string().trim().min(4).max(180).optional(),
    description: z.string().trim().min(10).max(5000).optional(),
    status: TicketStatusSchema.optional(),
    priority: TicketPrioritySchema.optional(),
    category: z.string().trim().min(2).max(60).optional(),
    assigneeId: z.string().trim().min(1).nullable().optional()
  })
  .refine((val) => Object.keys(val).length > 0, {
    message: "At least one field must be provided for update"
  });

export const CreateCommentInputSchema = z.object({
  body: z.string().trim().min(2).max(4000),
  visibility: CommentVisibilitySchema.default("public")
});

export const UpdateSlaPolicyInputSchema = z
  .object({
    label: z.string().trim().min(2).max(60).optional(),
    firstResponseMinutes: z.number().int().min(1).max(10080).optional(),
    resolutionMinutes: z.number().int().min(5).max(43200).optional(),
    escalationAfterMinutes: z.number().int().min(1).max(43200).optional()
  })
  .refine((val) => Object.keys(val).length > 0, {
    message: "At least one SLA policy field must be provided"
  });

export const EscalateTicketInputSchema = z.object({
  reason: z.string().trim().min(4).max(500).default("Manual SLA escalation triggered"),
  targetUrl: z.string().url().optional()
});

export const InboundEscalationWebhookSchema = z.object({
  event: z.enum(["sla.escalate", "sla.breach_ack", "ticket.priority_bump"]),
  ticketId: z.string().trim().min(1),
  reason: z.string().trim().min(2).max(500).optional(),
  escalatedBy: z.string().trim().min(1).max(120).optional(),
  bumpPriority: z.boolean().optional()
});

export const ALLOWED_STATUS_TRANSITIONS: Record<TicketStatus, readonly TicketStatus[]> = {
  open: ["open", "pending", "resolved", "closed"],
  pending: ["pending", "open", "resolved", "closed"],
  resolved: ["resolved", "open", "closed"],
  closed: ["closed", "open"]
};

export function isValidStatusTransition(from: TicketStatus, to: TicketStatus): boolean {
  return ALLOWED_STATUS_TRANSITIONS[from].includes(to);
}

export function computeSlaDueDates(
  createdAtIso: string,
  firstResponseMinutes: number,
  resolutionMinutes: number
): { firstResponseDueAt: string; resolutionDueAt: string } {
  const baseMs = Date.parse(createdAtIso);
  return {
    firstResponseDueAt: new Date(baseMs + firstResponseMinutes * 60_000).toISOString(),
    resolutionDueAt: new Date(baseMs + resolutionMinutes * 60_000).toISOString()
  };
}

export type SlaHealth = "met" | "healthy" | "at_risk" | "breached";

export function evaluateSlaHealth(ticket: {
  status: TicketStatus;
  firstResponseDueAt: string;
  resolutionDueAt: string;
  firstRespondedAt: string | null;
  resolvedAt: string | null;
}, nowMs = Date.now()): {
  firstResponseState: SlaHealth;
  resolutionState: SlaHealth;
  overallState: SlaHealth;
  remainingResolutionMinutes: number;
} {
  const resDueMs = Date.parse(ticket.resolutionDueAt);
  const firstDueMs = Date.parse(ticket.firstResponseDueAt);

  let firstResponseState: SlaHealth;
  if (ticket.firstRespondedAt) {
    firstResponseState = Date.parse(ticket.firstRespondedAt) <= firstDueMs ? "met" : "breached";
  } else if (ticket.status === "resolved" || ticket.status === "closed") {
    firstResponseState = "met";
  } else if (nowMs > firstDueMs) {
    firstResponseState = "breached";
  } else if (firstDueMs - nowMs <= 30 * 60_000) {
    firstResponseState = "at_risk";
  } else {
    firstResponseState = "healthy";
  }

  let resolutionState: SlaHealth;
  const remainingResolutionMinutes = Math.round((resDueMs - nowMs) / 60_000);
  if (ticket.status === "resolved" || ticket.status === "closed") {
    const resolvedMs = ticket.resolvedAt ? Date.parse(ticket.resolvedAt) : nowMs;
    resolutionState = resolvedMs <= resDueMs ? "met" : "breached";
  } else if (nowMs > resDueMs) {
    resolutionState = "breached";
  } else if (resDueMs - nowMs <= 60 * 60_000) {
    resolutionState = "at_risk";
  } else {
    resolutionState = "healthy";
  }

  const rank: Record<SlaHealth, number> = {
    met: 0,
    healthy: 1,
    at_risk: 2,
    breached: 3
  };
  const overallState = rank[firstResponseState] >= rank[resolutionState] ? firstResponseState : resolutionState;

  return {
    firstResponseState,
    resolutionState,
    overallState,
    remainingResolutionMinutes
  };
}
