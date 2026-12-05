import { api, APIError, Header, Query } from "encore.dev/api";
import { CronJob } from "encore.dev/cron";
import crypto from "node:crypto";
import { coreDB } from "./db";
import { MilestoneEventsTopic } from "./events";
import { requireAuthHeader } from "../auth/api";
import {
  ALLOWED_MILESTONE_TRANSITIONS,
  CreateBudgetEntrySchema,
  CreateDeliverableSchema,
  CreateEngagementSchema,
  CreateMilestoneSchema,
  TransitionMilestoneSchema,
  UpdateEngagementSchema,
  UpdateMilestoneSchema,
  type MilestoneStatus
} from "../shared/validation";

export interface EngagementDto {
  id: string;
  code: string;
  clientName: string;
  title: string;
  description: string;
  status: string;
  totalBudgetCents: number;
  spentBudgetCents: number;
  currency: string;
  accountLeadEmail: string;
  startDate: string;
  targetEndDate: string;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface MilestoneDto {
  id: string;
  engagementId: string;
  title: string;
  description: string;
  deliverableUrl: string;
  dueDate: string;
  budgetAllocationCents: number;
  status: MilestoneStatus;
  reviewerNotes: string;
  signedOffBy: string | null;
  signedOffAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

async function writeAuditLog(params: {
  actorId: string | null;
  actorEmail: string;
  action: string;
  entityType: string;
  entityId: string;
  metadata: Record<string, unknown>;
}): Promise<void> {
  const id = `aud_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  await coreDB.exec`
    INSERT INTO audit_logs (id, actor_id, actor_email, action, entity_type, entity_id, metadata_json, created_at)
    VALUES (${id}, ${params.actorId}, ${params.actorEmail}, ${params.action}, ${params.entityType}, ${params.entityId}, ${JSON.stringify(params.metadata)}, ${now})
  `;
}

export const health = api(
  { expose: true, method: "GET", path: "/api/health" },
  async (): Promise<{ status: string; service: string; timestamp: string }> => {
    await coreDB.queryRow<{ ok: number }>`SELECT 1 AS ok`;
    return {
      status: "ok",
      service: "gs-client-portal",
      timestamp: new Date().toISOString()
    };
  }
);

export const listEngagements = api(
  { expose: true, method: "GET", path: "/api/engagements" },
  async (req: {
    authorization: Header<"Authorization">;
    status?: Query<string>;
    search?: Query<string>;
  }): Promise<{ engagements: EngagementDto[] }> => {
    requireAuthHeader(req.authorization, ["viewer", "editor", "admin"]);

    const rows = await coreDB.queryAll<{
      id: string;
      code: string;
      client_name: string;
      title: string;
      description: string;
      status: string;
      total_budget_cents: number;
      spent_budget_cents: number;
      currency: string;
      account_lead_email: string;
      start_date: string;
      target_end_date: string;
      created_by: string;
      created_at: string;
      updated_at: string;
    }>`
      SELECT id, code, client_name, title, description, status,
             total_budget_cents::bigint AS total_budget_cents,
             spent_budget_cents::bigint AS spent_budget_cents,
             currency, account_lead_email, start_date, target_end_date,
             created_by, created_at::text AS created_at, updated_at::text AS updated_at
      FROM engagements
      ORDER BY created_at DESC
    `;

    const statusFilter = req.status?.trim();
    const searchFilter = req.search?.trim().toLowerCase();

    const engagements = rows
      .filter((r) => (!statusFilter || statusFilter === "all" ? true : r.status === statusFilter))
      .filter((r) =>
        !searchFilter
          ? true
          : r.title.toLowerCase().includes(searchFilter) ||
            r.client_name.toLowerCase().includes(searchFilter) ||
            r.code.toLowerCase().includes(searchFilter)
      )
      .map((r) => ({
        id: r.id,
        code: r.code,
        clientName: r.client_name,
        title: r.title,
        description: r.description,
        status: r.status,
        totalBudgetCents: Number(r.total_budget_cents),
        spentBudgetCents: Number(r.spent_budget_cents),
        currency: r.currency,
        accountLeadEmail: r.account_lead_email,
        startDate: r.start_date,
        targetEndDate: r.target_end_date,
        createdBy: r.created_by,
        createdAt: r.created_at,
        updatedAt: r.updated_at
      }));

    return { engagements };
  }
);

export const createEngagement = api(
  { expose: true, method: "POST", path: "/api/engagements" },
  async (req: {
    authorization: Header<"Authorization">;
    code: string;
    clientName: string;
    title: string;
    description: string;
    status?: "discovery" | "active" | "on_hold" | "completed";
    totalBudgetCents: number;
    currency?: string;
    accountLeadEmail: string;
    startDate: string;
    targetEndDate: string;
  }): Promise<{ engagement: EngagementDto }> => {
    const actor = requireAuthHeader(req.authorization, ["editor", "admin"]);
    const parsed = CreateEngagementSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid engagement payload");
    }
    const data = parsed.data;
    const existing = await coreDB.queryRow<{ id: string }>`
      SELECT id FROM engagements WHERE code = ${data.code}
    `;
    if (existing) {
      throw APIError.alreadyExists("Engagement code already exists");
    }

    const id = `eng_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    await coreDB.exec`
      INSERT INTO engagements (
        id, code, client_name, title, description, status,
        total_budget_cents, spent_budget_cents, currency,
        account_lead_email, start_date, target_end_date,
        created_by, created_at, updated_at
      ) VALUES (
        ${id}, ${data.code}, ${data.clientName}, ${data.title}, ${data.description}, ${data.status},
        ${data.totalBudgetCents}, 0, ${data.currency.toUpperCase()},
        ${data.accountLeadEmail}, ${data.startDate}, ${data.targetEndDate},
        ${actor.sub}, ${now}, ${now}
      )
    `;

    await writeAuditLog({
      actorId: actor.sub,
      actorEmail: actor.email,
      action: "engagement.created",
      entityType: "engagement",
      entityId: id,
      metadata: { code: data.code, clientName: data.clientName, totalBudgetCents: data.totalBudgetCents }
    });

    return {
      engagement: {
        id,
        code: data.code,
        clientName: data.clientName,
        title: data.title,
        description: data.description,
        status: data.status,
        totalBudgetCents: data.totalBudgetCents,
        spentBudgetCents: 0,
        currency: data.currency.toUpperCase(),
        accountLeadEmail: data.accountLeadEmail,
        startDate: data.startDate,
        targetEndDate: data.targetEndDate,
        createdBy: actor.sub,
        createdAt: now,
        updatedAt: now
      }
    };
  }
);

export const updateEngagement = api(
  { expose: true, method: "PATCH", path: "/api/engagements/:id" },
  async (req: {
    authorization: Header<"Authorization">;
    id: string;
    clientName?: string;
    title?: string;
    description?: string;
    status?: "discovery" | "active" | "on_hold" | "completed";
    totalBudgetCents?: number;
    accountLeadEmail?: string;
    startDate?: string;
    targetEndDate?: string;
  }): Promise<{ engagement: EngagementDto }> => {
    const actor = requireAuthHeader(req.authorization, ["editor", "admin"]);
    const parsed = UpdateEngagementSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid engagement update");
    }

    const current = await coreDB.queryRow<{
      id: string;
      code: string;
      client_name: string;
      title: string;
      description: string;
      status: string;
      total_budget_cents: number;
      spent_budget_cents: number;
      currency: string;
      account_lead_email: string;
      start_date: string;
      target_end_date: string;
      created_by: string;
      created_at: string;
    }>`
      SELECT id, code, client_name, title, description, status,
             total_budget_cents::bigint AS total_budget_cents,
             spent_budget_cents::bigint AS spent_budget_cents,
             currency, account_lead_email, start_date, target_end_date,
             created_by, created_at::text AS created_at
      FROM engagements WHERE id = ${req.id}
    `;
    if (!current) {
      throw APIError.notFound("Engagement not found");
    }

    const d = parsed.data;
    const now = new Date().toISOString();
    const updated = {
      clientName: d.clientName ?? current.client_name,
      title: d.title ?? current.title,
      description: d.description ?? current.description,
      status: d.status ?? current.status,
      totalBudgetCents: d.totalBudgetCents ?? Number(current.total_budget_cents),
      accountLeadEmail: d.accountLeadEmail ?? current.account_lead_email,
      startDate: d.startDate ?? current.start_date,
      targetEndDate: d.targetEndDate ?? current.target_end_date
    };

    await coreDB.exec`
      UPDATE engagements
      SET client_name = ${updated.clientName},
          title = ${updated.title},
          description = ${updated.description},
          status = ${updated.status},
          total_budget_cents = ${updated.totalBudgetCents},
          account_lead_email = ${updated.accountLeadEmail},
          start_date = ${updated.startDate},
          target_end_date = ${updated.targetEndDate},
          updated_at = ${now}
      WHERE id = ${req.id}
    `;

    await writeAuditLog({
      actorId: actor.sub,
      actorEmail: actor.email,
      action: "engagement.updated",
      entityType: "engagement",
      entityId: req.id,
      metadata: { status: updated.status }
    });

    return {
      engagement: {
        id: current.id,
        code: current.code,
        clientName: updated.clientName,
        title: updated.title,
        description: updated.description,
        status: updated.status,
        totalBudgetCents: updated.totalBudgetCents,
        spentBudgetCents: Number(current.spent_budget_cents),
        currency: current.currency,
        accountLeadEmail: updated.accountLeadEmail,
        startDate: updated.startDate,
        targetEndDate: updated.targetEndDate,
        createdBy: current.created_by,
        createdAt: current.created_at,
        updatedAt: now
      }
    };
  }
);

export const deleteEngagement = api(
  { expose: true, method: "DELETE", path: "/api/engagements/:id" },
  async (req: { authorization: Header<"Authorization">; id: string }): Promise<{ deleted: true; id: string }> => {
    const actor = requireAuthHeader(req.authorization, ["admin"]);
    const current = await coreDB.queryRow<{ id: string; code: string }>`
      SELECT id, code FROM engagements WHERE id = ${req.id}
    `;
    if (!current) {
      throw APIError.notFound("Engagement not found");
    }

    await coreDB.exec`DELETE FROM engagements WHERE id = ${req.id}`;
    await writeAuditLog({
      actorId: actor.sub,
      actorEmail: actor.email,
      action: "engagement.deleted",
      entityType: "engagement",
      entityId: req.id,
      metadata: { code: current.code }
    });

    return { deleted: true, id: req.id };
  }
);

export const createMilestone = api(
  { expose: true, method: "POST", path: "/api/milestones" },
  async (req: {
    authorization: Header<"Authorization">;
    engagementId: string;
    title: string;
    description: string;
    deliverableUrl?: string;
    dueDate: string;
    budgetAllocationCents?: number;
  }): Promise<{ milestone: MilestoneDto }> => {
    const actor = requireAuthHeader(req.authorization, ["editor", "admin"]);
    const parsed = CreateMilestoneSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid milestone payload");
    }
    const d = parsed.data;
    const engagement = await coreDB.queryRow<{ id: string }>`
      SELECT id FROM engagements WHERE id = ${d.engagementId}
    `;
    if (!engagement) {
      throw APIError.notFound("Parent engagement not found");
    }

    const id = `ms_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    await coreDB.exec`
      INSERT INTO milestones (
        id, engagement_id, title, description, deliverable_url,
        due_date, budget_allocation_cents, status, reviewer_notes,
        created_by, created_at, updated_at
      ) VALUES (
        ${id}, ${d.engagementId}, ${d.title}, ${d.description}, ${d.deliverableUrl},
        ${d.dueDate}, ${d.budgetAllocationCents}, 'draft', '',
        ${actor.sub}, ${now}, ${now}
      )
    `;

    await writeAuditLog({
      actorId: actor.sub,
      actorEmail: actor.email,
      action: "milestone.created",
      entityType: "milestone",
      entityId: id,
      metadata: { engagementId: d.engagementId, title: d.title }
    });

    return {
      milestone: {
        id,
        engagementId: d.engagementId,
        title: d.title,
        description: d.description,
        deliverableUrl: d.deliverableUrl,
        dueDate: d.dueDate,
        budgetAllocationCents: d.budgetAllocationCents,
        status: "draft",
        reviewerNotes: "",
        signedOffBy: null,
        signedOffAt: null,
        createdBy: actor.sub,
        createdAt: now,
        updatedAt: now
      }
    };
  }
);

export const updateMilestone = api(
  { expose: true, method: "PATCH", path: "/api/milestones/:id" },
  async (req: {
    authorization: Header<"Authorization">;
    id: string;
    title?: string;
    description?: string;
    deliverableUrl?: string;
    dueDate?: string;
    budgetAllocationCents?: number;
  }): Promise<{ milestone: MilestoneDto }> => {
    const actor = requireAuthHeader(req.authorization, ["editor", "admin"]);
    const parsed = UpdateMilestoneSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid milestone update");
    }
    const existing = await coreDB.queryRow<{
      id: string;
      engagement_id: string;
      title: string;
      description: string;
      deliverable_url: string;
      due_date: string;
      budget_allocation_cents: number;
      status: MilestoneStatus;
      reviewer_notes: string;
      signed_off_by: string | null;
      signed_off_at: string | null;
      created_by: string;
      created_at: string;
    }>`
      SELECT id, engagement_id, title, description, deliverable_url, due_date,
             budget_allocation_cents::bigint AS budget_allocation_cents, status,
             reviewer_notes, signed_off_by, signed_off_at::text AS signed_off_at,
             created_by, created_at::text AS created_at
      FROM milestones WHERE id = ${req.id}
    `;
    if (!existing) {
      throw APIError.notFound("Milestone not found");
    }

    const d = parsed.data;
    const now = new Date().toISOString();
    const title = d.title ?? existing.title;
    const description = d.description ?? existing.description;
    const deliverableUrl = d.deliverableUrl ?? existing.deliverable_url;
    const dueDate = d.dueDate ?? existing.due_date;
    const budgetAllocationCents = d.budgetAllocationCents ?? Number(existing.budget_allocation_cents);

    await coreDB.exec`
      UPDATE milestones
      SET title = ${title},
          description = ${description},
          deliverable_url = ${deliverableUrl},
          due_date = ${dueDate},
          budget_allocation_cents = ${budgetAllocationCents},
          updated_at = ${now}
      WHERE id = ${req.id}
    `;

    await writeAuditLog({
      actorId: actor.sub,
      actorEmail: actor.email,
      action: "milestone.updated",
      entityType: "milestone",
      entityId: req.id,
      metadata: { title }
    });

    return {
      milestone: {
        id: existing.id,
        engagementId: existing.engagement_id,
        title,
        description,
        deliverableUrl,
        dueDate,
        budgetAllocationCents,
        status: existing.status,
        reviewerNotes: existing.reviewer_notes,
        signedOffBy: existing.signed_off_by,
        signedOffAt: existing.signed_off_at,
        createdBy: existing.created_by,
        createdAt: existing.created_at,
        updatedAt: now
      }
    };
  }
);

export const transitionMilestone = api(
  { expose: true, method: "POST", path: "/api/milestones/:id/transition" },
  async (req: {
    authorization: Header<"Authorization">;
    id: string;
    targetStatus: MilestoneStatus;
    reviewerNotes?: string;
  }): Promise<{ milestone: MilestoneDto }> => {
    const actor = requireAuthHeader(req.authorization, ["editor", "admin"]);
    const parsed = TransitionMilestoneSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid transition request");
    }

    const row = await coreDB.queryRow<{
      id: string;
      engagement_id: string;
      engagement_code: string;
      title: string;
      description: string;
      deliverable_url: string;
      due_date: string;
      budget_allocation_cents: number;
      status: MilestoneStatus;
      reviewer_notes: string;
      signed_off_by: string | null;
      signed_off_at: string | null;
      created_by: string;
      created_at: string;
    }>`
      SELECT m.id, m.engagement_id, e.code AS engagement_code, m.title, m.description,
             m.deliverable_url, m.due_date, m.budget_allocation_cents::bigint AS budget_allocation_cents,
             m.status, m.reviewer_notes, m.signed_off_by, m.signed_off_at::text AS signed_off_at,
             m.created_by, m.created_at::text AS created_at
      FROM milestones m
      JOIN engagements e ON e.id = m.engagement_id
      WHERE m.id = ${req.id}
    `;

    if (!row) {
      throw APIError.notFound("Milestone not found");
    }

    const { targetStatus, reviewerNotes } = parsed.data;
    const allowed = ALLOWED_MILESTONE_TRANSITIONS[row.status];
    if (!allowed.includes(targetStatus)) {
      throw APIError.failedPrecondition(
        `Invalid workflow transition from '${row.status}' to '${targetStatus}'`
      );
    }

    if ((targetStatus === "approved" || targetStatus === "revision_requested") && actor.role !== "admin") {
      throw APIError.permissionDenied("Only admin sign-off reviewers can approve or request revisions");
    }

    if (targetStatus === "revision_requested" && reviewerNotes.trim().length < 3) {
      throw APIError.invalidArgument("reviewerNotes is required when requesting revisions");
    }

    const now = new Date().toISOString();
    const signedOffBy = targetStatus === "approved" ? actor.sub : row.signed_off_by;
    const signedOffAt = targetStatus === "approved" ? now : row.signed_off_at;

    await coreDB.exec`
      UPDATE milestones
      SET status = ${targetStatus},
          reviewer_notes = ${reviewerNotes || row.reviewer_notes},
          signed_off_by = ${signedOffBy},
          signed_off_at = ${signedOffAt},
          updated_at = ${now}
      WHERE id = ${req.id}
    `;

    const eventType =
      targetStatus === "in_review"
        ? "milestone.submitted"
        : targetStatus === "approved"
          ? "milestone.approved"
          : "milestone.revision_requested";

    await MilestoneEventsTopic.publish({
      eventId: `evt_${crypto.randomUUID()}`,
      eventType,
      milestoneId: row.id,
      engagementId: row.engagement_id,
      engagementCode: row.engagement_code,
      previousStatus: row.status,
      newStatus: targetStatus,
      actorEmail: actor.email,
      reviewerNotes: reviewerNotes || "",
      occurredAt: now
    });

    await writeAuditLog({
      actorId: actor.sub,
      actorEmail: actor.email,
      action: eventType,
      entityType: "milestone",
      entityId: row.id,
      metadata: {
        previousStatus: row.status,
        newStatus: targetStatus,
        reviewerNotes
      }
    });

    return {
      milestone: {
        id: row.id,
        engagementId: row.engagement_id,
        title: row.title,
        description: row.description,
        deliverableUrl: row.deliverable_url,
        dueDate: row.due_date,
        budgetAllocationCents: Number(row.budget_allocation_cents),
        status: targetStatus,
        reviewerNotes: reviewerNotes || row.reviewer_notes,
        signedOffBy,
        signedOffAt,
        createdBy: row.created_by,
        createdAt: row.created_at,
        updatedAt: now
      }
    };
  }
);

export const createDeliverable = api(
  { expose: true, method: "POST", path: "/api/deliverables" },
  async (req: {
    authorization: Header<"Authorization">;
    milestoneId: string;
    name: string;
    artifactType: "architecture_doc" | "release_build" | "security_report" | "design_spec" | "runbook";
    storageKey: string;
    checksumSha256: string;
    notes?: string;
  }): Promise<{ id: string; milestoneId: string; name: string }> => {
    const actor = requireAuthHeader(req.authorization, ["editor", "admin"]);
    const parsed = CreateDeliverableSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid deliverable");
    }
    const d = parsed.data;
    const ms = await coreDB.queryRow<{ id: string }>`
      SELECT id FROM milestones WHERE id = ${d.milestoneId}
    `;
    if (!ms) {
      throw APIError.notFound("Milestone not found");
    }

    const id = `del_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    await coreDB.exec`
      INSERT INTO deliverables (id, milestone_id, name, artifact_type, storage_key, checksum_sha256, notes, submitted_by, created_at)
      VALUES (${id}, ${d.milestoneId}, ${d.name}, ${d.artifactType}, ${d.storageKey}, ${d.checksumSha256}, ${d.notes}, ${actor.sub}, ${now})
    `;

    await writeAuditLog({
      actorId: actor.sub,
      actorEmail: actor.email,
      action: "deliverable.attached",
      entityType: "deliverable",
      entityId: id,
      metadata: { milestoneId: d.milestoneId, artifactType: d.artifactType }
    });

    return { id, milestoneId: d.milestoneId, name: d.name };
  }
);

export const createBudgetEntry = api(
  { expose: true, method: "POST", path: "/api/budget-entries" },
  async (req: {
    authorization: Header<"Authorization">;
    engagementId: string;
    milestoneId?: string | null;
    category: "engineering" | "cloud_infra" | "design" | "qa_security" | "retainer";
    description: string;
    amountCents: number;
  }): Promise<{ id: string; engagementId: string; amountCents: number; spentBudgetCents: number }> => {
    const actor = requireAuthHeader(req.authorization, ["editor", "admin"]);
    const parsed = CreateBudgetEntrySchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid budget entry");
    }
    const d = parsed.data;

    const eng = await coreDB.queryRow<{ id: string; spent_budget_cents: number }>`
      SELECT id, spent_budget_cents::bigint AS spent_budget_cents
      FROM engagements WHERE id = ${d.engagementId}
    `;
    if (!eng) {
      throw APIError.notFound("Engagement not found");
    }

    const id = `bdg_${crypto.randomUUID()}`;
    const now = new Date().toISOString();
    await coreDB.exec`
      INSERT INTO budget_entries (id, engagement_id, milestone_id, category, description, amount_cents, recorded_by, recorded_at)
      VALUES (${id}, ${d.engagementId}, ${d.milestoneId ?? null}, ${d.category}, ${d.description}, ${d.amountCents}, ${actor.sub}, ${now})
    `;

    const newSpent = Number(eng.spent_budget_cents) + d.amountCents;
    await coreDB.exec`
      UPDATE engagements SET spent_budget_cents = ${newSpent}, updated_at = ${now} WHERE id = ${d.engagementId}
    `;

    await writeAuditLog({
      actorId: actor.sub,
      actorEmail: actor.email,
      action: "budget.entry_recorded",
      entityType: "budget_entry",
      entityId: id,
      metadata: { engagementId: d.engagementId, category: d.category, amountCents: d.amountCents }
    });

    return {
      id,
      engagementId: d.engagementId,
      amountCents: d.amountCents,
      spentBudgetCents: newSpent
    };
  }
);

export const checkReviewSla = api(
  { expose: false, method: "POST", path: "/internal/cron/review-sla" },
  async (): Promise<{ pendingReviewCount: number }> => {
    const row = await coreDB.queryRow<{ count: number }>`
      SELECT COUNT(*)::int AS count FROM milestones WHERE status = 'in_review'
    `;
    return { pendingReviewCount: Number(row?.count ?? 0) };
  }
);

export const reviewSlaCron = new CronJob("gs-client-portal-review-sla", {
  title: "Check milestones awaiting client sign-off",
  every: "6h",
  endpoint: checkReviewSla
});
