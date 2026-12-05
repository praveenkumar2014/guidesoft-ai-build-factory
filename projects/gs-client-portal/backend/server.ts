import http, { type IncomingMessage, type ServerResponse } from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DatabaseSync } from "node:sqlite";
import { openSqliteDatabase } from "./shared/db.ts";
import {
  getJwtSecret,
  getWebhookSecret,
  hashPassword,
  hasRole,
  signJwt,
  signWebhookPayload,
  verifyJwt,
  verifyPassword,
  verifyWebhookSignature,
  type Role,
  type TokenPayload
} from "./shared/security.ts";
import {
  ALLOWED_MILESTONE_TRANSITIONS,
  CreateBudgetEntrySchema,
  CreateDeliverableSchema,
  CreateEngagementSchema,
  CreateMilestoneSchema,
  InboundWebhookSchema,
  LoginSchema,
  RegisterSchema,
  TransitionMilestoneSchema,
  UpdateEngagementSchema,
  UpdateMilestoneSchema,
  UpdateUserRoleSchema,
  type MilestoneStatus
} from "./shared/validation.ts";

export interface PortalServerOptions {
  port?: number;
  dbPath?: string;
  jwtSecret?: string;
  webhookSecret?: string;
  staticDir?: string;
}

export interface PortalServerInstance {
  server: http.Server;
  db: DatabaseSync;
  port: number;
  baseUrl: string;
  close: () => Promise<void>;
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

class HttpError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function readRawBody(req: IncomingMessage, maxBytes = 1_048_576): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new HttpError(413, "payload_too_large", "Request payload exceeds 1MB limit");
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseJsonBody(raw: string): unknown {
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, "invalid_json", "Malformed JSON request body");
  }
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("x-frame-options", "DENY");
  res.setHeader("referrer-policy", "strict-origin-when-cross-origin");
  res.end(body);
}

function authenticate(
  req: IncomingMessage,
  jwtSecret: string,
  allowedRoles?: Role[]
): TokenPayload {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    throw new HttpError(401, "unauthenticated", "Missing or invalid Bearer token");
  }
  const token = authHeader.slice("Bearer ".length).trim();
  const payload = verifyJwt(token, jwtSecret);
  if (!payload) {
    throw new HttpError(401, "unauthenticated", "Invalid or expired authentication token");
  }
  if (allowedRoles && !hasRole(payload.role, allowedRoles)) {
    throw new HttpError(403, "forbidden", "Insufficient role permissions");
  }
  return payload;
}

function tryAuthenticate(req: IncomingMessage, jwtSecret: string): TokenPayload | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  return verifyJwt(authHeader.slice("Bearer ".length).trim(), jwtSecret);
}

function recordAudit(
  db: DatabaseSync,
  params: {
    actorId: string | null;
    actorEmail: string;
    action: string;
    entityType: string;
    entityId: string;
    metadata: Record<string, unknown>;
  }
): void {
  const id = `aud_${crypto.randomUUID()}`;
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO audit_logs (id, actor_id, actor_email, action, entity_type, entity_id, metadata_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    id,
    params.actorId,
    params.actorEmail,
    params.action,
    params.entityType,
    params.entityId,
    JSON.stringify(params.metadata),
    now
  );
}

function mapEngagement(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    code: String(row.code),
    clientName: String(row.client_name),
    title: String(row.title),
    description: String(row.description),
    status: String(row.status),
    totalBudgetCents: Number(row.total_budget_cents),
    spentBudgetCents: Number(row.spent_budget_cents),
    currency: String(row.currency),
    accountLeadEmail: String(row.account_lead_email),
    startDate: String(row.start_date),
    targetEndDate: String(row.target_end_date),
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

function mapMilestone(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    engagementId: String(row.engagement_id),
    title: String(row.title),
    description: String(row.description),
    deliverableUrl: String(row.deliverable_url ?? ""),
    dueDate: String(row.due_date),
    budgetAllocationCents: Number(row.budget_allocation_cents),
    status: String(row.status) as MilestoneStatus,
    reviewerNotes: String(row.reviewer_notes ?? ""),
    signedOffBy: row.signed_off_by ? String(row.signed_off_by) : null,
    signedOffAt: row.signed_off_at ? String(row.signed_off_at) : null,
    createdBy: String(row.created_by),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

function mapDeliverable(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    milestoneId: String(row.milestone_id),
    name: String(row.name),
    artifactType: String(row.artifact_type),
    storageKey: String(row.storage_key),
    checksumSha256: String(row.checksum_sha256),
    notes: String(row.notes ?? ""),
    submittedBy: String(row.submitted_by),
    createdAt: String(row.created_at)
  };
}

function mapBudgetEntry(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    engagementId: String(row.engagement_id),
    milestoneId: row.milestone_id ? String(row.milestone_id) : null,
    category: String(row.category),
    description: String(row.description),
    amountCents: Number(row.amount_cents),
    recordedBy: String(row.recorded_by),
    recordedAt: String(row.recorded_at)
  };
}

function mapWebhookEvent(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    direction: String(row.direction),
    eventType: String(row.event_type),
    idempotencyKey: row.idempotency_key ? String(row.idempotency_key) : null,
    signature: String(row.signature),
    verified: Boolean(row.verified),
    httpStatus: Number(row.http_status),
    payloadJson: String(row.payload_json),
    createdAt: String(row.created_at)
  };
}

export async function createPortalServer(
  options: PortalServerOptions = {}
): Promise<PortalServerInstance> {
  const dbPath =
    options.dbPath ??
    process.env.SQLITE_PATH ??
    path.resolve(process.cwd(), "data/gs-client-portal.db");
  const jwtSecret = options.jwtSecret ?? getJwtSecret();
  const webhookSecret = options.webhookSecret ?? getWebhookSecret();
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const staticDir =
    options.staticDir ?? path.resolve(__dirname, "../dist/frontend");

  const db = openSqliteDatabase(dbPath);

  const server = http.createServer(async (req, res) => {
    try {
      const origin = process.env.CORS_ORIGIN ?? "*";
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("access-control-allow-methods", "GET,POST,PATCH,DELETE,OPTIONS");
      res.setHeader(
        "access-control-allow-headers",
        "Content-Type,Authorization,X-GS-Signature,X-GS-Timestamp,X-GS-Idempotency-Key"
      );

      if (req.method === "OPTIONS") {
        res.statusCode = 204;
        res.end();
        return;
      }

      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const pathname = url.pathname;
      const method = (req.method ?? "GET").toUpperCase();

      // Healthcheck
      if (method === "GET" && pathname === "/api/health") {
        db.prepare("SELECT 1 AS ok").get();
        sendJson(res, 200, {
          status: "ok",
          service: "gs-client-portal",
          timestamp: new Date().toISOString()
        });
        return;
      }

      // Bootstrap status (public, no secret info)
      if (method === "GET" && pathname === "/api/auth/bootstrap-status") {
        const row = db
          .prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'")
          .get() as { count: number };
        sendJson(res, 200, { hasAdmin: Number(row.count) > 0 });
        return;
      }

      // Auth: Register
      if (method === "POST" && pathname === "/api/auth/register") {
        const body = parseJsonBody(await readRawBody(req));
        const parsed = RegisterSchema.safeParse(body);
        if (!parsed.success) {
          throw new HttpError(400, "validation_error", parsed.error.issues[0]?.message ?? "Invalid input");
        }
        const { email, password, fullName, company, role } = parsed.data;
        const normalizedEmail = email.toLowerCase();

        const adminRow = db
          .prepare("SELECT COUNT(*) AS count FROM users WHERE role = 'admin'")
          .get() as { count: number };
        const adminCount = Number(adminRow.count);

        let effectiveRole: Role = role;
        if (role === "admin" && adminCount > 0) {
          const caller = tryAuthenticate(req, jwtSecret);
          if (!caller) {
            throw new HttpError(403, "forbidden", "Admin registration requires an existing admin");
          }
          if (caller.role !== "admin") {
            throw new HttpError(403, "forbidden", "Only admins may create additional admin accounts");
          }
        }
        if (adminCount === 0 && (body as Record<string, unknown>).role === undefined) {
          effectiveRole = "admin";
        }

        const existing = db
          .prepare("SELECT id FROM users WHERE email = ?")
          .get(normalizedEmail) as { id: string } | undefined;
        if (existing) {
          throw new HttpError(409, "conflict", "An account with this email already exists");
        }

        const id = `usr_${crypto.randomUUID()}`;
        const now = new Date().toISOString();
        const passwordHash = hashPassword(password);
        db.prepare(
          `INSERT INTO users (id, email, full_name, company, role, password_hash, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(id, normalizedEmail, fullName, company, effectiveRole, passwordHash, now, now);

        recordAudit(db, {
          actorId: id,
          actorEmail: normalizedEmail,
          action: "user.registered",
          entityType: "user",
          entityId: id,
          metadata: { role: effectiveRole, company }
        });

        const token = signJwt(
          { sub: id, email: normalizedEmail, fullName, company, role: effectiveRole },
          60 * 60 * 12,
          jwtSecret
        );

        sendJson(res, 201, {
          token,
          user: {
            id,
            email: normalizedEmail,
            fullName,
            company,
            role: effectiveRole,
            createdAt: now
          }
        });
        return;
      }

      // Auth: Login
      if (method === "POST" && pathname === "/api/auth/login") {
        const body = parseJsonBody(await readRawBody(req));
        const parsed = LoginSchema.safeParse(body);
        if (!parsed.success) {
          throw new HttpError(400, "validation_error", "Invalid login payload");
        }
        const normalizedEmail = parsed.data.email.toLowerCase();
        const row = db
          .prepare(
            `SELECT id, email, full_name, company, role, password_hash, created_at
             FROM users WHERE email = ?`
          )
          .get(normalizedEmail) as Record<string, unknown> | undefined;

        if (!row || !verifyPassword(parsed.data.password, String(row.password_hash))) {
          throw new HttpError(401, "unauthenticated", "Invalid email or password");
        }

        const token = signJwt(
          {
            sub: String(row.id),
            email: String(row.email),
            fullName: String(row.full_name),
            company: String(row.company),
            role: String(row.role) as Role
          },
          60 * 60 * 12,
          jwtSecret
        );

        sendJson(res, 200, {
          token,
          user: {
            id: String(row.id),
            email: String(row.email),
            fullName: String(row.full_name),
            company: String(row.company),
            role: String(row.role),
            createdAt: String(row.created_at)
          }
        });
        return;
      }

      // Auth: Me
      if (method === "GET" && pathname === "/api/auth/me") {
        const actor = authenticate(req, jwtSecret);
        sendJson(res, 200, {
          user: {
            id: actor.sub,
            email: actor.email,
            fullName: actor.fullName,
            company: actor.company,
            role: actor.role
          }
        });
        return;
      }

      // Users list (Admin only)
      if (method === "GET" && pathname === "/api/users") {
        authenticate(req, jwtSecret, ["admin"]);
        const rows = db
          .prepare(
            `SELECT id, email, full_name, company, role, created_at
             FROM users ORDER BY created_at DESC`
          )
          .all() as Array<Record<string, unknown>>;
        sendJson(res, 200, {
          users: rows.map((r) => ({
            id: String(r.id),
            email: String(r.email),
            fullName: String(r.full_name),
            company: String(r.company),
            role: String(r.role),
            createdAt: String(r.created_at)
          }))
        });
        return;
      }

      // Update User Role (Admin only)
      const userRoleMatch = pathname.match(/^\/api\/users\/([^/]+)\/role$/);
      if (method === "PATCH" && userRoleMatch) {
        const actor = authenticate(req, jwtSecret, ["admin"]);
        const userId = decodeURIComponent(userRoleMatch[1]!);
        const body = parseJsonBody(await readRawBody(req));
        const parsed = UpdateUserRoleSchema.safeParse(body);
        if (!parsed.success) {
          throw new HttpError(400, "validation_error", "Invalid role");
        }
        const existing = db
          .prepare("SELECT id, email FROM users WHERE id = ?")
          .get(userId) as { id: string; email: string } | undefined;
        if (!existing) {
          throw new HttpError(404, "not_found", "User not found");
        }
        const now = new Date().toISOString();
        db.prepare("UPDATE users SET role = ?, updated_at = ? WHERE id = ?").run(
          parsed.data.role,
          now,
          userId
        );
        recordAudit(db, {
          actorId: actor.sub,
          actorEmail: actor.email,
          action: "user.role_updated",
          entityType: "user",
          entityId: userId,
          metadata: { role: parsed.data.role, targetEmail: existing.email }
        });
        sendJson(res, 200, { id: userId, role: parsed.data.role });
        return;
      }

      // Portal summary KPIs
      if (method === "GET" && pathname === "/api/portal/summary") {
        authenticate(req, jwtSecret, ["viewer", "editor", "admin"]);
        const engStats = db
          .prepare(
            `SELECT
               COUNT(*) AS total_engagements,
               SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active_engagements,
               COALESCE(SUM(total_budget_cents), 0) AS total_budget_cents,
               COALESCE(SUM(spent_budget_cents), 0) AS spent_budget_cents
             FROM engagements`
          )
          .get() as Record<string, unknown>;

        const msRows = db
          .prepare("SELECT status, COUNT(*) AS count FROM milestones GROUP BY status")
          .all() as Array<{ status: string; count: number }>;

        const milestoneCounts: Record<MilestoneStatus, number> = {
          draft: 0,
          in_review: 0,
          approved: 0,
          revision_requested: 0
        };
        for (const row of msRows) {
          if (row.status in milestoneCounts) {
            milestoneCounts[row.status as MilestoneStatus] = Number(row.count);
          }
        }

        sendJson(res, 200, {
          totalEngagements: Number(engStats.total_engagements ?? 0),
          activeEngagements: Number(engStats.active_engagements ?? 0),
          totalBudgetCents: Number(engStats.total_budget_cents ?? 0),
          spentBudgetCents: Number(engStats.spent_budget_cents ?? 0),
          milestoneCounts,
          pendingReviewCount: milestoneCounts.in_review
        });
        return;
      }

      // Seed realistic sample GS IT Solutions engagement (Admin only)
      if (method === "POST" && pathname === "/api/portal/seed-sample") {
        const actor = authenticate(req, jwtSecret, ["admin"]);
        const existingCount = db
          .prepare("SELECT COUNT(*) AS count FROM engagements")
          .get() as { count: number };
        if (Number(existingCount.count) > 0) {
          sendJson(res, 200, { seeded: false, message: "Workspace already has engagements" });
          return;
        }

        const now = new Date().toISOString();
        const eng1Id = `eng_${crypto.randomUUID()}`;
        const eng2Id = `eng_${crypto.randomUUID()}`;

        db.prepare(
          `INSERT INTO engagements (id, code, client_name, title, description, status, total_budget_cents, spent_budget_cents, currency, account_lead_email, start_date, target_end_date, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          eng1Id,
          "GS-ENT-2026-01",
          "Meridian Health Systems",
          "Zero-Trust Hybrid Cloud Modernization",
          "Multi-region Kubernetes landing zone, HIPAA-ready observability pipeline, and SSO federation for 14 clinical portals.",
          "active",
          24500000,
          9850000,
          "USD",
          actor.email,
          "2026-01-15",
          "2026-07-30",
          actor.sub,
          now,
          now
        );

        db.prepare(
          `INSERT INTO engagements (id, code, client_name, title, description, status, total_budget_cents, spent_budget_cents, currency, account_lead_email, start_date, target_end_date, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          eng2Id,
          "GS-FIN-2026-04",
          "Northstar Capital Partners",
          "Real-Time Treasury Ledger API",
          "High-throughput Encore.ts settlement bus with PostgreSQL read replicas and automated reconciliation webhooks.",
          "discovery",
          16000000,
          2800000,
          "USD",
          actor.email,
          "2026-02-10",
          "2026-08-15",
          actor.sub,
          now,
          now
        );

        const ms1 = `ms_${crypto.randomUUID()}`;
        const ms2 = `ms_${crypto.randomUUID()}`;
        const ms3 = `ms_${crypto.randomUUID()}`;
        const ms4 = `ms_${crypto.randomUUID()}`;

        const insertMs = db.prepare(
          `INSERT INTO milestones (id, engagement_id, title, description, deliverable_url, due_date, budget_allocation_cents, status, reviewer_notes, signed_off_by, signed_off_at, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        );

        insertMs.run(
          ms1,
          eng1Id,
          "Phase 1: Core Network & Identity Blueprint",
          "Terraform VPC mesh, Entra/OIDC federation spec, and threat model review.",
          "https://artifacts.gs-internal.example/meridian/phase1-blueprint.pdf",
          "2026-03-01",
          6500000,
          "approved",
          "Architecture board and Meridian CISO signed off.",
          actor.sub,
          now,
          actor.sub,
          now,
          now
        );

        insertMs.run(
          ms2,
          eng1Id,
          "Phase 2: Production Cluster & Observability Stack",
          "EKS/AKS hardened cluster modules, OpenTelemetry collector, and SLO dashboards.",
          "https://artifacts.gs-internal.example/meridian/phase2-observability.tar.gz",
          "2026-04-15",
          8500000,
          "in_review",
          "Submitted for Meridian VP Engineering sign-off.",
          null,
          null,
          actor.sub,
          now,
          now
        );

        insertMs.run(
          ms3,
          eng1Id,
          "Phase 3: Clinical Portal Cutover & Pen-Test Remediation",
          "Blue-green traffic shift runbooks and OWASP ASVS Level 2 attestation.",
          "https://artifacts.gs-internal.example/meridian/phase3-pentest.pdf",
          "2026-05-30",
          5500000,
          "revision_requested",
          "Please attach updated mTLS certificate rotation runbook for edge ingress.",
          null,
          null,
          actor.sub,
          now,
          now
        );

        insertMs.run(
          ms4,
          eng2Id,
          "Phase 1: Event Sourcing Schema & SLA Benchmark",
          "PostgreSQL partitioning benchmarks and idempotency specification.",
          "",
          "2026-04-01",
          4500000,
          "draft",
          "",
          null,
          null,
          actor.sub,
          now,
          now
        );

        const del1 = `del_${crypto.randomUUID()}`;
        db.prepare(
          `INSERT INTO deliverables (id, milestone_id, name, artifact_type, storage_key, checksum_sha256, notes, submitted_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          del1,
          ms2,
          "meridian-otel-helm-v2.4.0.tgz",
          "release_build",
          "gs-client-portal-assets/meridian/phase2/otel-helm-v2.4.0.tgz",
          crypto.createHash("sha256").update("meridian-otel-helm-v2.4.0").digest("hex"),
          "Verified zero critical CVEs via Trivy scan",
          actor.sub,
          now
        );

        const insertBdg = db.prepare(
          `INSERT INTO budget_entries (id, engagement_id, milestone_id, category, description, amount_cents, recorded_by, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        );
        insertBdg.run(`bdg_${crypto.randomUUID()}`, eng1Id, ms1, "engineering", "Cloud Architecture & IAM Sprint 1-3", 5200000, actor.sub, now);
        insertBdg.run(`bdg_${crypto.randomUUID()}`, eng1Id, ms2, "cloud_infra", "Staging & Observability Cluster Provisioning", 3150000, actor.sub, now);
        insertBdg.run(`bdg_${crypto.randomUUID()}`, eng1Id, ms3, "qa_security", "External Red-Team Penetration Assessment", 1500000, actor.sub, now);
        insertBdg.run(`bdg_${crypto.randomUUID()}`, eng2Id, ms4, "engineering", "Ledger Throughput Modeling & Schema Design", 2800000, actor.sub, now);

        const samplePayload = JSON.stringify({
          eventId: `evt_${crypto.randomUUID()}`,
          eventType: "milestone.approved",
          milestoneId: ms1,
          engagementId: eng1Id,
          engagementCode: "GS-ENT-2026-01",
          previousStatus: "in_review",
          newStatus: "approved",
          actorEmail: actor.email,
          occurredAt: now
        });
        const ts = Math.floor(Date.now() / 1000);
        const sig = signWebhookPayload(samplePayload, ts, webhookSecret);
        db.prepare(
          `INSERT INTO webhook_events (id, direction, event_type, idempotency_key, signature, verified, http_status, payload_json, created_at)
           VALUES (?, 'outbound', 'milestone.approved', ?, ?, 1, 202, ?, ?)`
        ).run(`whk_${crypto.randomUUID()}`, `seed_${ms1}`, sig, samplePayload, now);

        recordAudit(db, {
          actorId: actor.sub,
          actorEmail: actor.email,
          action: "portal.sample_seeded",
          entityType: "engagement",
          entityId: eng1Id,
          metadata: { engagementsCreated: 2, milestonesCreated: 4 }
        });

        sendJson(res, 201, { seeded: true, engagementId: eng1Id });
        return;
      }

      // Engagements: List
      if (method === "GET" && pathname === "/api/engagements") {
        authenticate(req, jwtSecret, ["viewer", "editor", "admin"]);
        const statusFilter = url.searchParams.get("status")?.trim();
        const search = url.searchParams.get("search")?.trim().toLowerCase();

        const rows = db
          .prepare("SELECT * FROM engagements ORDER BY created_at DESC")
          .all() as Array<Record<string, unknown>>;

        const engagements = rows
          .filter((r) => (!statusFilter || statusFilter === "all" ? true : String(r.status) === statusFilter))
          .filter((r) =>
            !search
              ? true
              : String(r.title).toLowerCase().includes(search) ||
                String(r.client_name).toLowerCase().includes(search) ||
                String(r.code).toLowerCase().includes(search)
          )
          .map(mapEngagement);

        sendJson(res, 200, { engagements });
        return;
      }

      // Engagements: Create
      if (method === "POST" && pathname === "/api/engagements") {
        const actor = authenticate(req, jwtSecret, ["editor", "admin"]);
        const body = parseJsonBody(await readRawBody(req));
        const parsed = CreateEngagementSchema.safeParse(body);
        if (!parsed.success) {
          throw new HttpError(400, "validation_error", parsed.error.issues[0]?.message ?? "Invalid engagement");
        }
        const d = parsed.data;
        const dup = db.prepare("SELECT id FROM engagements WHERE code = ?").get(d.code);
        if (dup) {
          throw new HttpError(409, "conflict", `Engagement code '${d.code}' already exists`);
        }

        const id = `eng_${crypto.randomUUID()}`;
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO engagements (
             id, code, client_name, title, description, status,
             total_budget_cents, spent_budget_cents, currency,
             account_lead_email, start_date, target_end_date,
             created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id,
          d.code,
          d.clientName,
          d.title,
          d.description,
          d.status,
          d.totalBudgetCents,
          d.currency.toUpperCase(),
          d.accountLeadEmail,
          d.startDate,
          d.targetEndDate,
          actor.sub,
          now,
          now
        );

        recordAudit(db, {
          actorId: actor.sub,
          actorEmail: actor.email,
          action: "engagement.created",
          entityType: "engagement",
          entityId: id,
          metadata: { code: d.code, clientName: d.clientName, totalBudgetCents: d.totalBudgetCents }
        });

        const row = db.prepare("SELECT * FROM engagements WHERE id = ?").get(id) as Record<string, unknown>;
        sendJson(res, 201, { engagement: mapEngagement(row) });
        return;
      }

      // Engagements: Detail / Update / Delete
      const engMatch = pathname.match(/^\/api\/engagements\/([^/]+)$/);
      if (engMatch) {
        const engId = decodeURIComponent(engMatch[1]!);

        if (method === "GET") {
          authenticate(req, jwtSecret, ["viewer", "editor", "admin"]);
          const row = db.prepare("SELECT * FROM engagements WHERE id = ?").get(engId) as
            | Record<string, unknown>
            | undefined;
          if (!row) throw new HttpError(404, "not_found", "Engagement not found");

          const msRows = db
            .prepare("SELECT * FROM milestones WHERE engagement_id = ? ORDER BY due_date ASC")
            .all(engId) as Array<Record<string, unknown>>;
          const delRows = db
            .prepare(
              `SELECT d.* FROM deliverables d
               JOIN milestones m ON m.id = d.milestone_id
               WHERE m.engagement_id = ?
               ORDER BY d.created_at DESC`
            )
            .all(engId) as Array<Record<string, unknown>>;
          const bdgRows = db
            .prepare("SELECT * FROM budget_entries WHERE engagement_id = ? ORDER BY recorded_at DESC")
            .all(engId) as Array<Record<string, unknown>>;

          sendJson(res, 200, {
            engagement: mapEngagement(row),
            milestones: msRows.map(mapMilestone),
            deliverables: delRows.map(mapDeliverable),
            budgetEntries: bdgRows.map(mapBudgetEntry)
          });
          return;
        }

        if (method === "PATCH") {
          const actor = authenticate(req, jwtSecret, ["editor", "admin"]);
          const current = db.prepare("SELECT * FROM engagements WHERE id = ?").get(engId) as
            | Record<string, unknown>
            | undefined;
          if (!current) throw new HttpError(404, "not_found", "Engagement not found");

          const body = parseJsonBody(await readRawBody(req));
          const parsed = UpdateEngagementSchema.safeParse(body);
          if (!parsed.success) {
            throw new HttpError(400, "validation_error", parsed.error.issues[0]?.message ?? "Invalid update");
          }
          const d = parsed.data;
          const now = new Date().toISOString();

          db.prepare(
            `UPDATE engagements
             SET client_name = ?, title = ?, description = ?, status = ?,
                 total_budget_cents = ?, currency = ?, account_lead_email = ?,
                 start_date = ?, target_end_date = ?, updated_at = ?
             WHERE id = ?`
          ).run(
            d.clientName ?? String(current.client_name),
            d.title ?? String(current.title),
            d.description ?? String(current.description),
            d.status ?? String(current.status),
            d.totalBudgetCents ?? Number(current.total_budget_cents),
            (d.currency ?? String(current.currency)).toUpperCase(),
            d.accountLeadEmail ?? String(current.account_lead_email),
            d.startDate ?? String(current.start_date),
            d.targetEndDate ?? String(current.target_end_date),
            now,
            engId
          );

          recordAudit(db, {
            actorId: actor.sub,
            actorEmail: actor.email,
            action: "engagement.updated",
            entityType: "engagement",
            entityId: engId,
            metadata: { fields: Object.keys(d) }
          });

          const updated = db.prepare("SELECT * FROM engagements WHERE id = ?").get(engId) as Record<string, unknown>;
          sendJson(res, 200, { engagement: mapEngagement(updated) });
          return;
        }

        if (method === "DELETE") {
          const actor = authenticate(req, jwtSecret, ["admin"]);
          const current = db.prepare("SELECT id, code FROM engagements WHERE id = ?").get(engId) as
            | { id: string; code: string }
            | undefined;
          if (!current) throw new HttpError(404, "not_found", "Engagement not found");

          db.prepare("DELETE FROM engagements WHERE id = ?").run(engId);
          recordAudit(db, {
            actorId: actor.sub,
            actorEmail: actor.email,
            action: "engagement.deleted",
            entityType: "engagement",
            entityId: engId,
            metadata: { code: current.code }
          });
          sendJson(res, 200, { deleted: true, id: engId });
          return;
        }
      }

      // Milestones: List
      if (method === "GET" && pathname === "/api/milestones") {
        authenticate(req, jwtSecret, ["viewer", "editor", "admin"]);
        const engagementId = url.searchParams.get("engagementId")?.trim();
        const status = url.searchParams.get("status")?.trim();

        const rows = db
          .prepare("SELECT * FROM milestones ORDER BY due_date ASC, created_at DESC")
          .all() as Array<Record<string, unknown>>;

        const milestones = rows
          .filter((r) => (!engagementId ? true : String(r.engagement_id) === engagementId))
          .filter((r) => (!status || status === "all" ? true : String(r.status) === status))
          .map(mapMilestone);

        sendJson(res, 200, { milestones });
        return;
      }

      // Milestones: Create
      if (method === "POST" && pathname === "/api/milestones") {
        const actor = authenticate(req, jwtSecret, ["editor", "admin"]);
        const body = parseJsonBody(await readRawBody(req));
        const parsed = CreateMilestoneSchema.safeParse(body);
        if (!parsed.success) {
          throw new HttpError(400, "validation_error", parsed.error.issues[0]?.message ?? "Invalid milestone");
        }
        const d = parsed.data;
        const parent = db.prepare("SELECT id FROM engagements WHERE id = ?").get(d.engagementId);
        if (!parent) throw new HttpError(404, "not_found", "Engagement not found");

        const id = `ms_${crypto.randomUUID()}`;
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO milestones (
             id, engagement_id, title, description, deliverable_url,
             due_date, budget_allocation_cents, status, reviewer_notes,
             created_by, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', '', ?, ?, ?)`
        ).run(
          id,
          d.engagementId,
          d.title,
          d.description,
          d.deliverableUrl,
          d.dueDate,
          d.budgetAllocationCents,
          actor.sub,
          now,
          now
        );

        recordAudit(db, {
          actorId: actor.sub,
          actorEmail: actor.email,
          action: "milestone.created",
          entityType: "milestone",
          entityId: id,
          metadata: { engagementId: d.engagementId, title: d.title }
        });

        const row = db.prepare("SELECT * FROM milestones WHERE id = ?").get(id) as Record<string, unknown>;
        sendJson(res, 201, { milestone: mapMilestone(row) });
        return;
      }

      // Milestones: Transition sign-off workflow
      const msTransitionMatch = pathname.match(/^\/api\/milestones\/([^/]+)\/transition$/);
      if (method === "POST" && msTransitionMatch) {
        const actor = authenticate(req, jwtSecret, ["editor", "admin"]);
        const msId = decodeURIComponent(msTransitionMatch[1]!);
        const body = parseJsonBody(await readRawBody(req));
        const parsed = TransitionMilestoneSchema.safeParse(body);
        if (!parsed.success) {
          throw new HttpError(400, "validation_error", parsed.error.issues[0]?.message ?? "Invalid transition");
        }

        const current = db
          .prepare(
            `SELECT m.*, e.code AS engagement_code
             FROM milestones m
             JOIN engagements e ON e.id = m.engagement_id
             WHERE m.id = ?`
          )
          .get(msId) as Record<string, unknown> | undefined;
        if (!current) throw new HttpError(404, "not_found", "Milestone not found");

        const currentStatus = String(current.status) as MilestoneStatus;
        const { targetStatus, reviewerNotes } = parsed.data;
        const allowed = ALLOWED_MILESTONE_TRANSITIONS[currentStatus];
        if (!allowed.includes(targetStatus)) {
          throw new HttpError(
            400,
            "invalid_transition",
            `Cannot transition milestone from '${currentStatus}' to '${targetStatus}'`
          );
        }

        if ((targetStatus === "approved" || targetStatus === "revision_requested") && actor.role !== "admin") {
          throw new HttpError(
            403,
            "forbidden",
            "Only admin sign-off reviewers may approve or request milestone revisions"
          );
        }

        if (targetStatus === "revision_requested" && reviewerNotes.trim().length < 3) {
          throw new HttpError(
            400,
            "validation_error",
            "reviewerNotes (min 3 characters) is required when requesting revisions"
          );
        }

        const now = new Date().toISOString();
        const signedOffBy =
          targetStatus === "approved"
            ? actor.sub
            : current.signed_off_by
              ? String(current.signed_off_by)
              : null;
        const signedOffAt =
          targetStatus === "approved"
            ? now
            : current.signed_off_at
              ? String(current.signed_off_at)
              : null;

        db.prepare(
          `UPDATE milestones
           SET status = ?, reviewer_notes = ?, signed_off_by = ?, signed_off_at = ?, updated_at = ?
           WHERE id = ?`
        ).run(
          targetStatus,
          reviewerNotes || String(current.reviewer_notes ?? ""),
          signedOffBy,
          signedOffAt,
          now,
          msId
        );

        const eventType =
          targetStatus === "in_review"
            ? "milestone.submitted"
            : targetStatus === "approved"
              ? "milestone.approved"
              : "milestone.revision_requested";

        const eventId = `evt_${crypto.randomUUID()}`;
        const webhookPayload = JSON.stringify({
          eventId,
          eventType,
          milestoneId: msId,
          engagementId: String(current.engagement_id),
          engagementCode: String(current.engagement_code),
          previousStatus: currentStatus,
          newStatus: targetStatus,
          actorEmail: actor.email,
          reviewerNotes,
          occurredAt: now
        });

        const ts = Math.floor(Date.now() / 1000);
        const signature = signWebhookPayload(webhookPayload, ts, webhookSecret);
        const webhookId = `whk_${crypto.randomUUID()}`;

        db.prepare(
          `INSERT INTO webhook_events (id, direction, event_type, idempotency_key, signature, verified, http_status, payload_json, created_at)
           VALUES (?, 'outbound', ?, ?, ?, 1, 202, ?, ?)`
        ).run(webhookId, eventType, eventId, signature, webhookPayload, now);

        recordAudit(db, {
          actorId: actor.sub,
          actorEmail: actor.email,
          action: eventType,
          entityType: "milestone",
          entityId: msId,
          metadata: {
            previousStatus: currentStatus,
            newStatus: targetStatus,
            reviewerNotes
          }
        });

        const updated = db.prepare("SELECT * FROM milestones WHERE id = ?").get(msId) as Record<string, unknown>;
        const whRow = db.prepare("SELECT * FROM webhook_events WHERE id = ?").get(webhookId) as Record<string, unknown>;
        sendJson(res, 200, {
          milestone: mapMilestone(updated),
          webhookEvent: mapWebhookEvent(whRow)
        });
        return;
      }

      // Milestones: Update / Delete
      const msMatch = pathname.match(/^\/api\/milestones\/([^/]+)$/);
      if (msMatch) {
        const msId = decodeURIComponent(msMatch[1]!);

        if (method === "PATCH") {
          const actor = authenticate(req, jwtSecret, ["editor", "admin"]);
          const current = db.prepare("SELECT * FROM milestones WHERE id = ?").get(msId) as
            | Record<string, unknown>
            | undefined;
          if (!current) throw new HttpError(404, "not_found", "Milestone not found");

          const body = parseJsonBody(await readRawBody(req));
          const parsed = UpdateMilestoneSchema.safeParse(body);
          if (!parsed.success) {
            throw new HttpError(400, "validation_error", parsed.error.issues[0]?.message ?? "Invalid update");
          }
          const d = parsed.data;
          const now = new Date().toISOString();

          db.prepare(
            `UPDATE milestones
             SET title = ?, description = ?, deliverable_url = ?, due_date = ?, budget_allocation_cents = ?, updated_at = ?
             WHERE id = ?`
          ).run(
            d.title ?? String(current.title),
            d.description ?? String(current.description),
            d.deliverableUrl ?? String(current.deliverable_url ?? ""),
            d.dueDate ?? String(current.due_date),
            d.budgetAllocationCents ?? Number(current.budget_allocation_cents),
            now,
            msId
          );

          recordAudit(db, {
            actorId: actor.sub,
            actorEmail: actor.email,
            action: "milestone.updated",
            entityType: "milestone",
            entityId: msId,
            metadata: { fields: Object.keys(d) }
          });

          const updated = db.prepare("SELECT * FROM milestones WHERE id = ?").get(msId) as Record<string, unknown>;
          sendJson(res, 200, { milestone: mapMilestone(updated) });
          return;
        }

        if (method === "DELETE") {
          const actor = authenticate(req, jwtSecret, ["admin"]);
          const current = db.prepare("SELECT id, title FROM milestones WHERE id = ?").get(msId) as
            | { id: string; title: string }
            | undefined;
          if (!current) throw new HttpError(404, "not_found", "Milestone not found");

          db.prepare("DELETE FROM milestones WHERE id = ?").run(msId);
          recordAudit(db, {
            actorId: actor.sub,
            actorEmail: actor.email,
            action: "milestone.deleted",
            entityType: "milestone",
            entityId: msId,
            metadata: { title: current.title }
          });
          sendJson(res, 200, { deleted: true, id: msId });
          return;
        }
      }

      // Deliverables: List / Create / Delete
      if (method === "GET" && pathname === "/api/deliverables") {
        authenticate(req, jwtSecret, ["viewer", "editor", "admin"]);
        const milestoneId = url.searchParams.get("milestoneId")?.trim();
        const rows = (milestoneId
          ? db
              .prepare("SELECT * FROM deliverables WHERE milestone_id = ? ORDER BY created_at DESC")
              .all(milestoneId)
          : db.prepare("SELECT * FROM deliverables ORDER BY created_at DESC").all()) as Array<
          Record<string, unknown>
        >;
        sendJson(res, 200, { deliverables: rows.map(mapDeliverable) });
        return;
      }

      if (method === "POST" && pathname === "/api/deliverables") {
        const actor = authenticate(req, jwtSecret, ["editor", "admin"]);
        const body = parseJsonBody(await readRawBody(req));
        const parsed = CreateDeliverableSchema.safeParse(body);
        if (!parsed.success) {
          throw new HttpError(400, "validation_error", parsed.error.issues[0]?.message ?? "Invalid deliverable");
        }
        const d = parsed.data;
        const ms = db.prepare("SELECT id FROM milestones WHERE id = ?").get(d.milestoneId);
        if (!ms) throw new HttpError(404, "not_found", "Milestone not found");

        const id = `del_${crypto.randomUUID()}`;
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO deliverables (id, milestone_id, name, artifact_type, storage_key, checksum_sha256, notes, submitted_by, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(id, d.milestoneId, d.name, d.artifactType, d.storageKey, d.checksumSha256, d.notes, actor.sub, now);

        recordAudit(db, {
          actorId: actor.sub,
          actorEmail: actor.email,
          action: "deliverable.attached",
          entityType: "deliverable",
          entityId: id,
          metadata: { milestoneId: d.milestoneId, artifactType: d.artifactType }
        });

        const row = db.prepare("SELECT * FROM deliverables WHERE id = ?").get(id) as Record<string, unknown>;
        sendJson(res, 201, { deliverable: mapDeliverable(row) });
        return;
      }

      const delMatch = pathname.match(/^\/api\/deliverables\/([^/]+)$/);
      if (method === "DELETE" && delMatch) {
        const actor = authenticate(req, jwtSecret, ["admin"]);
        const delId = decodeURIComponent(delMatch[1]!);
        const existing = db.prepare("SELECT id, name FROM deliverables WHERE id = ?").get(delId) as
          | { id: string; name: string }
          | undefined;
        if (!existing) throw new HttpError(404, "not_found", "Deliverable not found");
        db.prepare("DELETE FROM deliverables WHERE id = ?").run(delId);
        recordAudit(db, {
          actorId: actor.sub,
          actorEmail: actor.email,
          action: "deliverable.deleted",
          entityType: "deliverable",
          entityId: delId,
          metadata: { name: existing.name }
        });
        sendJson(res, 200, { deleted: true, id: delId });
        return;
      }

      // Budget Entries: List / Create / Delete
      if (method === "GET" && pathname === "/api/budget-entries") {
        authenticate(req, jwtSecret, ["viewer", "editor", "admin"]);
        const engagementId = url.searchParams.get("engagementId")?.trim();
        const rows = (engagementId
          ? db
              .prepare("SELECT * FROM budget_entries WHERE engagement_id = ? ORDER BY recorded_at DESC")
              .all(engagementId)
          : db.prepare("SELECT * FROM budget_entries ORDER BY recorded_at DESC").all()) as Array<
          Record<string, unknown>
        >;
        const byCategory: Record<string, number> = {};
        let totalSpentCents = 0;
        for (const r of rows) {
          const cat = String(r.category);
          const amt = Number(r.amount_cents);
          byCategory[cat] = (byCategory[cat] ?? 0) + amt;
          totalSpentCents += amt;
        }
        sendJson(res, 200, {
          entries: rows.map(mapBudgetEntry),
          summary: { totalSpentCents, byCategory }
        });
        return;
      }

      if (method === "POST" && pathname === "/api/budget-entries") {
        const actor = authenticate(req, jwtSecret, ["editor", "admin"]);
        const body = parseJsonBody(await readRawBody(req));
        const parsed = CreateBudgetEntrySchema.safeParse(body);
        if (!parsed.success) {
          throw new HttpError(400, "validation_error", parsed.error.issues[0]?.message ?? "Invalid budget entry");
        }
        const d = parsed.data;
        const eng = db
          .prepare("SELECT id, spent_budget_cents FROM engagements WHERE id = ?")
          .get(d.engagementId) as { id: string; spent_budget_cents: number } | undefined;
        if (!eng) throw new HttpError(404, "not_found", "Engagement not found");

        if (d.milestoneId) {
          const ms = db
            .prepare("SELECT id FROM milestones WHERE id = ? AND engagement_id = ?")
            .get(d.milestoneId, d.engagementId);
          if (!ms) throw new HttpError(404, "not_found", "Milestone not found for engagement");
        }

        const id = `bdg_${crypto.randomUUID()}`;
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO budget_entries (id, engagement_id, milestone_id, category, description, amount_cents, recorded_by, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(id, d.engagementId, d.milestoneId ?? null, d.category, d.description, d.amountCents, actor.sub, now);

        const newSpent = Number(eng.spent_budget_cents) + d.amountCents;
        db.prepare("UPDATE engagements SET spent_budget_cents = ?, updated_at = ? WHERE id = ?").run(
          newSpent,
          now,
          d.engagementId
        );

        recordAudit(db, {
          actorId: actor.sub,
          actorEmail: actor.email,
          action: "budget.entry_recorded",
          entityType: "budget_entry",
          entityId: id,
          metadata: { engagementId: d.engagementId, category: d.category, amountCents: d.amountCents }
        });

        const row = db.prepare("SELECT * FROM budget_entries WHERE id = ?").get(id) as Record<string, unknown>;
        sendJson(res, 201, {
          entry: mapBudgetEntry(row),
          spentBudgetCents: newSpent
        });
        return;
      }

      const budgetMatch = pathname.match(/^\/api\/budget-entries\/([^/]+)$/);
      if (method === "DELETE" && budgetMatch) {
        const actor = authenticate(req, jwtSecret, ["admin"]);
        const entryId = decodeURIComponent(budgetMatch[1]!);
        const existing = db
          .prepare("SELECT id, engagement_id, amount_cents FROM budget_entries WHERE id = ?")
          .get(entryId) as { id: string; engagement_id: string; amount_cents: number } | undefined;
        if (!existing) throw new HttpError(404, "not_found", "Budget entry not found");

        db.prepare("DELETE FROM budget_entries WHERE id = ?").run(entryId);
        const eng = db
          .prepare("SELECT spent_budget_cents FROM engagements WHERE id = ?")
          .get(existing.engagement_id) as { spent_budget_cents: number };
        const newSpent = Math.max(0, Number(eng.spent_budget_cents) - Number(existing.amount_cents));
        db.prepare("UPDATE engagements SET spent_budget_cents = ?, updated_at = ? WHERE id = ?").run(
          newSpent,
          new Date().toISOString(),
          existing.engagement_id
        );

        recordAudit(db, {
          actorId: actor.sub,
          actorEmail: actor.email,
          action: "budget.entry_deleted",
          entityType: "budget_entry",
          entityId: entryId,
          metadata: { engagementId: existing.engagement_id, amountCents: existing.amount_cents }
        });

        sendJson(res, 200, { deleted: true, id: entryId, spentBudgetCents: newSpent });
        return;
      }

      // Inbound HMAC-SHA256 Milestone Webhook
      if (method === "POST" && pathname === "/api/webhooks/milestone-events") {
        const rawBody = await readRawBody(req);
        const sigHeader = req.headers["x-gs-signature"];
        const tsHeader = req.headers["x-gs-timestamp"];
        const idemHeader = req.headers["x-gs-idempotency-key"];

        const signature = Array.isArray(sigHeader) ? sigHeader[0] : sigHeader;
        const timestamp = Array.isArray(tsHeader) ? tsHeader[0] : tsHeader;
        const idempotencyKey =
          (Array.isArray(idemHeader) ? idemHeader[0] : idemHeader) ||
          `inb_${crypto.createHash("sha256").update(rawBody).digest("hex").slice(0, 24)}`;

        const verification = verifyWebhookSignature({
          rawBody,
          signatureHeader: signature,
          timestampHeader: timestamp,
          secret: webhookSecret
        });

        const now = new Date().toISOString();
        if (!verification.valid) {
          db.prepare(
            `INSERT INTO webhook_events (id, direction, event_type, idempotency_key, signature, verified, http_status, payload_json, created_at)
             VALUES (?, 'inbound', 'signature.rejected', ?, ?, 0, 401, ?, ?)`
          ).run(
            `whk_${crypto.randomUUID()}`,
            null,
            signature ?? "missing",
            JSON.stringify({ error: verification.reason }),
            now
          );
          sendJson(res, 401, {
            accepted: false,
            verified: false,
            error: verification.reason ?? "Invalid webhook signature"
          });
          return;
        }

        const parsedJson = parseJsonBody(rawBody);
        const parsed = InboundWebhookSchema.safeParse(parsedJson);
        if (!parsed.success) {
          throw new HttpError(400, "validation_error", parsed.error.issues[0]?.message ?? "Invalid webhook payload");
        }

        const dup = db
          .prepare("SELECT id FROM webhook_events WHERE idempotency_key = ?")
          .get(idempotencyKey) as { id: string } | undefined;
        if (dup) {
          sendJson(res, 202, {
            accepted: true,
            verified: true,
            duplicate: true,
            eventType: parsed.data.eventType,
            idempotencyKey
          });
          return;
        }

        const whId = `whk_${crypto.randomUUID()}`;
        db.prepare(
          `INSERT INTO webhook_events (id, direction, event_type, idempotency_key, signature, verified, http_status, payload_json, created_at)
           VALUES (?, 'inbound', ?, ?, ?, 1, 202, ?, ?)`
        ).run(whId, parsed.data.eventType, idempotencyKey, signature ?? "", rawBody, now);

        recordAudit(db, {
          actorId: null,
          actorEmail: parsed.data.actor,
          action: `webhook.${parsed.data.eventType}`,
          entityType: "webhook",
          entityId: whId,
          metadata: {
            milestoneId: parsed.data.milestoneId ?? null,
            engagementCode: parsed.data.engagementCode ?? null,
            notes: parsed.data.notes
          }
        });

        sendJson(res, 202, {
          accepted: true,
          verified: true,
          duplicate: false,
          eventType: parsed.data.eventType,
          idempotencyKey
        });
        return;
      }

      // Test signed webhook dispatch (Admin / Editor)
      if (method === "POST" && pathname === "/api/webhooks/test-dispatch") {
        const actor = authenticate(req, jwtSecret, ["editor", "admin"]);
        const body = parseJsonBody(await readRawBody(req)) as { milestoneId?: string; notes?: string };
        const now = new Date().toISOString();
        const ts = Math.floor(Date.now() / 1000);
        const rawPayload = JSON.stringify({
          eventType: "milestone.external_verified",
          milestoneId: body.milestoneId ?? "ms_verification_probe",
          actor: actor.email,
          notes: body.notes ?? "HMAC-SHA256 verification probe from GS Client Portal"
        });
        const signature = signWebhookPayload(rawPayload, ts, webhookSecret);
        const verification = verifyWebhookSignature({
          rawBody: rawPayload,
          signatureHeader: signature,
          timestampHeader: String(ts),
          secret: webhookSecret
        });
        const whId = `whk_${crypto.randomUUID()}`;
        const idem = `probe_${crypto.randomUUID()}`;
        db.prepare(
          `INSERT INTO webhook_events (id, direction, event_type, idempotency_key, signature, verified, http_status, payload_json, created_at)
           VALUES (?, 'inbound', 'milestone.external_verified', ?, ?, ?, 202, ?, ?)`
        ).run(whId, idem, signature, verification.valid ? 1 : 0, rawPayload, now);

        const row = db.prepare("SELECT * FROM webhook_events WHERE id = ?").get(whId) as Record<string, unknown>;
        sendJson(res, 202, { webhookEvent: mapWebhookEvent(row) });
        return;
      }

      // Webhook events list
      if (method === "GET" && pathname === "/api/webhooks/events") {
        authenticate(req, jwtSecret, ["viewer", "editor", "admin"]);
        const rows = db
          .prepare("SELECT * FROM webhook_events ORDER BY created_at DESC LIMIT 60")
          .all() as Array<Record<string, unknown>>;
        sendJson(res, 200, { events: rows.map(mapWebhookEvent) });
        return;
      }

      // Audit logs list
      if (method === "GET" && pathname === "/api/audit-logs") {
        authenticate(req, jwtSecret, ["viewer", "editor", "admin"]);
        const rows = db
          .prepare("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 80")
          .all() as Array<Record<string, unknown>>;
        sendJson(res, 200, {
          logs: rows.map((r) => ({
            id: String(r.id),
            actorId: r.actor_id ? String(r.actor_id) : null,
            actorEmail: String(r.actor_email),
            action: String(r.action),
            entityType: String(r.entity_type),
            entityId: String(r.entity_id),
            metadataJson: String(r.metadata_json),
            createdAt: String(r.created_at)
          }))
        });
        return;
      }

      // Unknown /api/* route
      if (pathname.startsWith("/api/")) {
        throw new HttpError(404, "not_found", `No route matched ${method} ${pathname}`);
      }

      // Static frontend serving with path traversal protection
      if (method === "GET" || method === "HEAD") {
        const resolvedStaticRoot = path.resolve(staticDir);
        const reqPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
        const candidate = path.resolve(resolvedStaticRoot, reqPath);

        if (!candidate.startsWith(resolvedStaticRoot + path.sep) && candidate !== resolvedStaticRoot) {
          throw new HttpError(403, "forbidden", "Invalid asset path");
        }

        let targetFile = candidate;
        if (!fs.existsSync(targetFile) || fs.statSync(targetFile).isDirectory()) {
          targetFile = path.join(resolvedStaticRoot, "index.html");
        }

        if (fs.existsSync(targetFile) && fs.statSync(targetFile).isFile()) {
          const ext = path.extname(targetFile);
          res.statusCode = 200;
          res.setHeader("content-type", MIME_TYPES[ext] ?? "application/octet-stream");
          res.setHeader("x-content-type-options", "nosniff");
          res.end(fs.readFileSync(targetFile));
          return;
        }
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      if (err instanceof HttpError) {
        sendJson(res, err.status, { error: err.message, code: err.code });
        return;
      }
      const message = err instanceof Error ? err.message : "Internal server error";
      sendJson(res, 500, { error: message, code: "internal_error" });
    }
  });

  const requestedPort = options.port ?? Number(process.env.PORT ?? 4106);
  const host = process.env.HOST ?? "127.0.0.1";
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : requestedPort;

  return {
    server,
    db,
    port: actualPort,
    baseUrl: `http://127.0.0.1:${actualPort}`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          db.close();
          if (err) reject(err);
          else resolve();
        });
      })
  };
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const port = Number(process.env.PORT ?? 4106);
  const instance = await createPortalServer({ port });
  console.log(`GS IT Solutions Client Portal listening on ${instance.baseUrl}`);
}
