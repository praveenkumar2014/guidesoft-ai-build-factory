import crypto from "node:crypto";
import { api, APIError, type Header, type Query } from "encore.dev/api";
import { CronJob } from "encore.dev/cron";
import { db, escalationTopic, ticketEventsTopic } from "./db";
import { hasRole, verifyJwt, type AuthTokenPayload, type Role } from "../shared/security";
import {
  computeSlaDueDates,
  CreateCommentInputSchema,
  CreateTicketInputSchema,
  EscalateTicketInputSchema,
  evaluateSlaHealth,
  isValidStatusTransition,
  UpdateSlaPolicyInputSchema,
  UpdateTicketInputSchema,
  type CommentVisibility,
  type TicketPriority,
  type TicketStatus
} from "../shared/validation";

function requireAuth(authorization: string | undefined, allowedRoles?: readonly Role[]): AuthTokenPayload {
  if (!authorization || !authorization.startsWith("Bearer ")) {
    throw APIError.unauthenticated("Missing Bearer authorization token");
  }
  const token = authorization.slice("Bearer ".length).trim();
  const payload = verifyJwt(token);
  if (!payload) {
    throw APIError.unauthenticated("Invalid or expired session token");
  }
  if (allowedRoles && !hasRole(payload.role, allowedRoles)) {
    throw APIError.permissionDenied(`Requires one of roles: ${allowedRoles.join(", ")}`);
  }
  return payload;
}

export interface TicketRecord {
  id: string;
  ticketNumber: string;
  subject: string;
  description: string;
  status: TicketStatus;
  priority: TicketPriority;
  category: string;
  requesterId: string;
  requesterEmail: string;
  assigneeId: string | null;
  firstResponseDueAt: string;
  resolutionDueAt: string;
  firstRespondedAt: string | null;
  resolvedAt: string | null;
  escalatedAt: string | null;
  escalationCount: number;
  createdAt: string;
  updatedAt: string;
  slaHealth: ReturnType<typeof evaluateSlaHealth>;
}

interface RawTicketRow {
  id: string;
  ticket_number: string;
  subject: string;
  description: string;
  status: TicketStatus;
  priority: TicketPriority;
  category: string;
  requester_id: string;
  requester_email: string;
  assignee_id: string | null;
  first_response_due_at: string | Date;
  resolution_due_at: string | Date;
  first_responded_at: string | Date | null;
  resolved_at: string | Date | null;
  escalated_at: string | Date | null;
  escalation_count: number;
  created_at: string | Date;
  updated_at: string | Date;
}

function iso(v: string | Date | null): string | null {
  if (!v) return null;
  return v instanceof Date ? v.toISOString() : new Date(v).toISOString();
}

function mapTicket(row: RawTicketRow): TicketRecord {
  const firstResponseDueAt = iso(row.first_response_due_at)!;
  const resolutionDueAt = iso(row.resolution_due_at)!;
  const firstRespondedAt = iso(row.first_responded_at);
  const resolvedAt = iso(row.resolved_at);
  return {
    id: row.id,
    ticketNumber: row.ticket_number,
    subject: row.subject,
    description: row.description,
    status: row.status,
    priority: row.priority,
    category: row.category,
    requesterId: row.requester_id,
    requesterEmail: row.requester_email,
    assigneeId: row.assignee_id,
    firstResponseDueAt,
    resolutionDueAt,
    firstRespondedAt,
    resolvedAt,
    escalatedAt: iso(row.escalated_at),
    escalationCount: Number(row.escalation_count),
    createdAt: iso(row.created_at)!,
    updatedAt: iso(row.updated_at)!,
    slaHealth: evaluateSlaHealth({
      status: row.status,
      firstResponseDueAt,
      resolutionDueAt,
      firstRespondedAt,
      resolvedAt
    })
  };
}

export const health = api(
  { expose: true, method: "GET", path: "/api/health" },
  async () => {
    return {
      status: "ok",
      service: "gs-support-desk",
      timestamp: new Date().toISOString()
    };
  }
);

export const listTickets = api(
  { expose: true, method: "GET", path: "/api/tickets" },
  async (params: {
    authorization?: Header<"authorization">;
    status?: Query<string>;
    priority?: Query<string>;
    search?: Query<string>;
  }) => {
    requireAuth(params.authorization, ["admin", "editor", "viewer"]);
    const rows: RawTicketRow[] = [];
    for await (const row of db.query<RawTicketRow>`
      SELECT * FROM tickets ORDER BY created_at DESC
    `) {
      rows.push(row);
    }
    const filtered = rows
      .filter((r) => (!params.status ? true : r.status === params.status))
      .filter((r) => (!params.priority ? true : r.priority === params.priority))
      .filter((r) => {
        if (!params.search) return true;
        const q = params.search.toLowerCase();
        return (
          r.subject.toLowerCase().includes(q) ||
          r.ticket_number.toLowerCase().includes(q) ||
          r.description.toLowerCase().includes(q)
        );
      })
      .map(mapTicket);

    return { tickets: filtered, total: filtered.length };
  }
);

export const createTicket = api(
  { expose: true, method: "POST", path: "/api/tickets" },
  async (params: {
    authorization?: Header<"authorization">;
    subject: string;
    description: string;
    priority?: TicketPriority;
    category?: string;
    assigneeId?: string | null;
  }) => {
    const actor = requireAuth(params.authorization, ["admin", "editor", "viewer"]);
    const parsed = CreateTicketInputSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid ticket payload");
    }

    const policy = await db.queryRow<{
      first_response_minutes: number;
      resolution_minutes: number;
    }>`
      SELECT first_response_minutes, resolution_minutes
      FROM sla_policies WHERE priority = ${parsed.data.priority}
    `;
    if (!policy) {
      throw APIError.invalidArgument("Unknown SLA priority");
    }

    const nowIso = new Date().toISOString();
    const { firstResponseDueAt, resolutionDueAt } = computeSlaDueDates(
      nowIso,
      policy.first_response_minutes,
      policy.resolution_minutes
    );
    const id = crypto.randomUUID();
    const ticketNumber = `GS-${Math.floor(1000 + Math.random() * 9000)}`;

    const row = await db.queryRow<RawTicketRow>`
      INSERT INTO tickets (
        id, ticket_number, subject, description, status, priority, category,
        requester_id, requester_email, assignee_id,
        first_response_due_at, resolution_due_at, created_at, updated_at
      ) VALUES (
        ${id}, ${ticketNumber}, ${parsed.data.subject}, ${parsed.data.description},
        'open', ${parsed.data.priority}, ${parsed.data.category},
        ${actor.sub}, ${actor.email}, ${parsed.data.assigneeId ?? null},
        ${firstResponseDueAt}, ${resolutionDueAt}, ${nowIso}, ${nowIso}
      )
      RETURNING *
    `;

    await ticketEventsTopic.publish({
      eventType: "ticket.created",
      ticketId: id,
      ticketNumber,
      status: "open",
      priority: parsed.data.priority,
      actorId: actor.sub,
      occurredAt: nowIso
    });

    return { ticket: mapTicket(row!) };
  }
);

export const updateTicket = api(
  { expose: true, method: "PATCH", path: "/api/tickets/:id" },
  async (params: {
    id: string;
    authorization?: Header<"authorization">;
    subject?: string;
    description?: string;
    status?: TicketStatus;
    priority?: TicketPriority;
    category?: string;
    assigneeId?: string | null;
  }) => {
    const actor = requireAuth(params.authorization, ["admin", "editor"]);
    const parsed = UpdateTicketInputSchema.safeParse({
      subject: params.subject,
      description: params.description,
      status: params.status,
      priority: params.priority,
      category: params.category,
      assigneeId: params.assigneeId
    });
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid update payload");
    }

    const existing = await db.queryRow<RawTicketRow>`
      SELECT * FROM tickets WHERE id = ${params.id}
    `;
    if (!existing) {
      throw APIError.notFound("Ticket not found");
    }

    const nextStatus = parsed.data.status ?? existing.status;
    if (!isValidStatusTransition(existing.status, nextStatus)) {
      throw APIError.invalidArgument(`Invalid status transition from ${existing.status} to ${nextStatus}`);
    }

    const nextPriority = parsed.data.priority ?? existing.priority;
    let firstResponseDueAt = iso(existing.first_response_due_at)!;
    let resolutionDueAt = iso(existing.resolution_due_at)!;
    if (nextPriority !== existing.priority) {
      const policy = await db.queryRow<{
        first_response_minutes: number;
        resolution_minutes: number;
      }>`SELECT first_response_minutes, resolution_minutes FROM sla_policies WHERE priority = ${nextPriority}`;
      if (policy) {
        const recalculated = computeSlaDueDates(
          iso(existing.created_at)!,
          policy.first_response_minutes,
          policy.resolution_minutes
        );
        firstResponseDueAt = recalculated.firstResponseDueAt;
        resolutionDueAt = recalculated.resolutionDueAt;
      }
    }

    const nowIso = new Date().toISOString();
    const resolvedAt =
      nextStatus === "resolved"
        ? iso(existing.resolved_at) ?? nowIso
        : nextStatus === "open"
          ? null
          : iso(existing.resolved_at);

    const updated = await db.queryRow<RawTicketRow>`
      UPDATE tickets SET
        subject = ${parsed.data.subject ?? existing.subject},
        description = ${parsed.data.description ?? existing.description},
        status = ${nextStatus},
        priority = ${nextPriority},
        category = ${parsed.data.category ?? existing.category},
        assignee_id = ${parsed.data.assigneeId === undefined ? existing.assignee_id : parsed.data.assigneeId},
        first_response_due_at = ${firstResponseDueAt},
        resolution_due_at = ${resolutionDueAt},
        resolved_at = ${resolvedAt},
        updated_at = ${nowIso}
      WHERE id = ${params.id}
      RETURNING *
    `;

    await ticketEventsTopic.publish({
      eventType: nextStatus !== existing.status ? "ticket.status_changed" : "ticket.updated",
      ticketId: params.id,
      ticketNumber: existing.ticket_number,
      status: nextStatus,
      priority: nextPriority,
      actorId: actor.sub,
      occurredAt: nowIso
    });

    return { ticket: mapTicket(updated!) };
  }
);

export const deleteTicket = api(
  { expose: true, method: "DELETE", path: "/api/tickets/:id" },
  async (params: { id: string; authorization?: Header<"authorization"> }) => {
    const actor = requireAuth(params.authorization, ["admin"]);
    const existing = await db.queryRow<RawTicketRow>`SELECT * FROM tickets WHERE id = ${params.id}`;
    if (!existing) {
      throw APIError.notFound("Ticket not found");
    }
    await db.exec`DELETE FROM tickets WHERE id = ${params.id}`;
    await ticketEventsTopic.publish({
      eventType: "ticket.deleted",
      ticketId: params.id,
      ticketNumber: existing.ticket_number,
      status: existing.status,
      priority: existing.priority,
      actorId: actor.sub,
      occurredAt: new Date().toISOString()
    });
    return { deleted: true, id: params.id };
  }
);

export const addComment = api(
  { expose: true, method: "POST", path: "/api/tickets/:id/comments" },
  async (params: {
    id: string;
    authorization?: Header<"authorization">;
    body: string;
    visibility?: CommentVisibility;
  }) => {
    const actor = requireAuth(params.authorization, ["admin", "editor", "viewer"]);
    const parsed = CreateCommentInputSchema.safeParse({
      body: params.body,
      visibility: params.visibility ?? "public"
    });
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid comment payload");
    }
    if (parsed.data.visibility === "internal" && actor.role === "viewer") {
      throw APIError.permissionDenied("Viewers cannot create internal notes");
    }

    const ticket = await db.queryRow<RawTicketRow>`SELECT * FROM tickets WHERE id = ${params.id}`;
    if (!ticket) {
      throw APIError.notFound("Ticket not found");
    }

    const id = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    await db.exec`
      INSERT INTO ticket_comments (id, ticket_id, author_id, author_name, author_role, visibility, body, created_at)
      VALUES (${id}, ${params.id}, ${actor.sub}, ${actor.name}, ${actor.role}, ${parsed.data.visibility}, ${parsed.data.body}, ${nowIso})
    `;

    if (parsed.data.visibility === "public" && actor.role !== "viewer" && !ticket.first_responded_at) {
      await db.exec`UPDATE tickets SET first_responded_at = ${nowIso}, updated_at = ${nowIso} WHERE id = ${params.id}`;
    }

    return {
      comment: {
        id,
        ticketId: params.id,
        authorId: actor.sub,
        authorName: actor.name,
        authorRole: actor.role,
        visibility: parsed.data.visibility,
        body: parsed.data.body,
        createdAt: nowIso
      }
    };
  }
);

export const listSlaPolicies = api(
  { expose: true, method: "GET", path: "/api/sla-policies" },
  async (params: { authorization?: Header<"authorization"> }) => {
    requireAuth(params.authorization, ["admin", "editor", "viewer"]);
    const policies = [];
    for await (const row of db.query<{
      priority: TicketPriority;
      label: string;
      first_response_minutes: number;
      resolution_minutes: number;
      escalation_after_minutes: number;
      updated_at: string | Date;
    }>`SELECT * FROM sla_policies ORDER BY first_response_minutes ASC`) {
      policies.push({
        priority: row.priority,
        label: row.label,
        firstResponseMinutes: row.first_response_minutes,
        resolutionMinutes: row.resolution_minutes,
        escalationAfterMinutes: row.escalation_after_minutes,
        updatedAt: iso(row.updated_at)!
      });
    }
    return { policies };
  }
);

export const updateSlaPolicy = api(
  { expose: true, method: "PATCH", path: "/api/sla-policies/:priority" },
  async (params: {
    priority: TicketPriority;
    authorization?: Header<"authorization">;
    label?: string;
    firstResponseMinutes?: number;
    resolutionMinutes?: number;
    escalationAfterMinutes?: number;
  }) => {
    requireAuth(params.authorization, ["admin"]);
    const parsed = UpdateSlaPolicyInputSchema.safeParse({
      label: params.label,
      firstResponseMinutes: params.firstResponseMinutes,
      resolutionMinutes: params.resolutionMinutes,
      escalationAfterMinutes: params.escalationAfterMinutes
    });
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid SLA policy payload");
    }

    const existing = await db.queryRow<{
      priority: TicketPriority;
      label: string;
      first_response_minutes: number;
      resolution_minutes: number;
      escalation_after_minutes: number;
    }>`SELECT * FROM sla_policies WHERE priority = ${params.priority}`;
    if (!existing) {
      throw APIError.notFound("SLA policy not found");
    }

    const nowIso = new Date().toISOString();
    const updated = await db.queryRow<{
      priority: TicketPriority;
      label: string;
      first_response_minutes: number;
      resolution_minutes: number;
      escalation_after_minutes: number;
      updated_at: string | Date;
    }>`
      UPDATE sla_policies SET
        label = ${parsed.data.label ?? existing.label},
        first_response_minutes = ${parsed.data.firstResponseMinutes ?? existing.first_response_minutes},
        resolution_minutes = ${parsed.data.resolutionMinutes ?? existing.resolution_minutes},
        escalation_after_minutes = ${parsed.data.escalationAfterMinutes ?? existing.escalation_after_minutes},
        updated_at = ${nowIso}
      WHERE priority = ${params.priority}
      RETURNING *
    `;

    return {
      policy: {
        priority: updated!.priority,
        label: updated!.label,
        firstResponseMinutes: updated!.first_response_minutes,
        resolutionMinutes: updated!.resolution_minutes,
        escalationAfterMinutes: updated!.escalation_after_minutes,
        updatedAt: iso(updated!.updated_at)!
      }
    };
  }
);

export const escalateTicket = api(
  { expose: true, method: "POST", path: "/api/tickets/:id/escalate" },
  async (params: {
    id: string;
    authorization?: Header<"authorization">;
    reason?: string;
    targetUrl?: string;
  }) => {
    const actor = requireAuth(params.authorization, ["admin", "editor"]);
    const parsed = EscalateTicketInputSchema.safeParse({
      reason: params.reason,
      targetUrl: params.targetUrl
    });
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid escalation payload");
    }

    const ticket = await db.queryRow<RawTicketRow>`SELECT * FROM tickets WHERE id = ${params.id}`;
    if (!ticket) {
      throw APIError.notFound("Ticket not found");
    }

    const nowIso = new Date().toISOString();
    const deliveryId = crypto.randomUUID();
    await db.exec`
      UPDATE tickets
      SET escalated_at = ${nowIso}, escalation_count = escalation_count + 1, updated_at = ${nowIso}
      WHERE id = ${params.id}
    `;

    await escalationTopic.publish({
      deliveryId,
      ticketId: ticket.id,
      ticketNumber: ticket.ticket_number,
      priority: ticket.priority,
      reason: parsed.data.reason,
      targetUrl: parsed.data.targetUrl,
      triggeredBy: actor.email,
      occurredAt: nowIso
    });

    return {
      escalated: true,
      deliveryId,
      ticketId: ticket.id,
      escalatedAt: nowIso
    };
  }
);

export const scanSlaBreaches = api(
  { expose: false, method: "POST", path: "/internal/sla/scan" },
  async () => {
    const nowIso = new Date().toISOString();
    let escalated = 0;
    for await (const ticket of db.query<RawTicketRow>`
      SELECT * FROM tickets
      WHERE status IN ('open', 'pending')
        AND resolution_due_at < NOW()
        AND escalated_at IS NULL
    `) {
      const deliveryId = crypto.randomUUID();
      await db.exec`
        UPDATE tickets
        SET escalated_at = ${nowIso}, escalation_count = escalation_count + 1, updated_at = ${nowIso}
        WHERE id = ${ticket.id}
      `;
      await escalationTopic.publish({
        deliveryId,
        ticketId: ticket.id,
        ticketNumber: ticket.ticket_number,
        priority: ticket.priority,
        reason: "Automated SLA resolution breach threshold exceeded",
        triggeredBy: "cron:sla-monitor",
        occurredAt: nowIso
      });
      escalated += 1;
    }
    return { scannedAt: nowIso, escalated };
  }
);

export const slaMonitorCron = new CronJob("gs-support-desk-sla-monitor", {
  title: "Scan overdue support tickets for SLA escalation",
  every: "5m",
  endpoint: scanSlaBreaches
});
