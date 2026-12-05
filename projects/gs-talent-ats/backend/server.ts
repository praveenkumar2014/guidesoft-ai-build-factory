import crypto from "node:crypto";
import fs from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import {
  CreateApplicationSchema,
  CreateRequisitionSchema,
  CreateScorecardSchema,
  JobBoardWebhookSchema,
  LoginSchema,
  PIPELINE_STAGES,
  RegisterSchema,
  TransitionStageSchema,
  UpdateApplicationSchema,
  UpdateRequisitionSchema,
  UpdateUserRoleSchema,
} from "./shared/schemas.ts";
import {
  hashPassword,
  hasRole,
  type JwtClaims,
  type Role,
  safeResolveStaticPath,
  signJwt,
  signWebhookPayload,
  verifyJwt,
  verifyPassword,
  verifyWebhookSignature,
} from "./shared/security.ts";
import { initializeSqliteDatabase, seedDemoData } from "./store.ts";

export interface AppServerOptions {
  dbPath?: string;
  jwtSecret?: string;
  webhookSecret?: string;
  seedDemo?: boolean;
  staticDir?: string;
}

export interface AppServerHandle {
  server: http.Server;
  db: DatabaseSync;
  jwtSecret: string;
  webhookSecret: string;
  close: () => Promise<void>;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Cache-Control": "no-store",
  });
  res.end(body);
}

async function readRequestBody(req: IncomingMessage, maxBytes = 1_048_576): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new PayloadTooLargeError();
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

class PayloadTooLargeError extends Error {
  constructor() {
    super("Request payload exceeds maximum allowed size");
  }
}

function parseJsonArray(raw: unknown): string[] {
  if (typeof raw !== "string") return [];
  try {
    const val = JSON.parse(raw);
    return Array.isArray(val) ? val.map(String) : [];
  } catch {
    return [];
  }
}

function formatRequisition(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    code: String(row.code),
    title: String(row.title),
    department: String(row.department),
    location: String(row.location),
    employment_type: String(row.employment_type),
    work_mode: String(row.work_mode),
    status: String(row.status),
    headcount: Number(row.headcount),
    salary_min: Number(row.salary_min),
    salary_max: Number(row.salary_max),
    currency: String(row.currency),
    description: String(row.description),
    requirements: parseJsonArray(row.requirements_json),
    hiring_manager_id: row.hiring_manager_id ? String(row.hiring_manager_id) : null,
    created_by: row.created_by ? String(row.created_by) : null,
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function formatApplication(row: Record<string, unknown>) {
  return {
    id: String(row.id),
    requisition_id: String(row.requisition_id),
    candidate_name: String(row.candidate_name),
    candidate_email: String(row.candidate_email),
    candidate_phone: String(row.candidate_phone ?? ""),
    location: String(row.location ?? ""),
    source: String(row.source),
    current_stage: String(row.current_stage),
    status: String(row.status),
    resume_url: String(row.resume_url ?? ""),
    linkedin_url: String(row.linkedin_url ?? ""),
    skills: parseJsonArray(row.skills_json),
    notes: String(row.notes ?? ""),
    rating_avg: Number(row.rating_avg ?? 0),
    scorecard_count: Number(row.scorecard_count ?? 0),
    external_id: String(row.external_id ?? ""),
    created_at: String(row.created_at),
    updated_at: String(row.updated_at),
  };
}

function recordAudit(
  db: DatabaseSync,
  actor: { id: string; email: string; role: string },
  action: string,
  resourceType: string,
  resourceId: string,
  metadata: Record<string, unknown> = {}
): void {
  db.prepare(`
    INSERT INTO audit_logs (id, actor_id, actor_email, actor_role, action, resource_type, resource_id, metadata_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    actor.id,
    actor.email,
    actor.role,
    action,
    resourceType,
    resourceId,
    JSON.stringify(metadata),
    new Date().toISOString()
  );
}

function resolveSecrets(options: AppServerOptions): { jwtSecret: string; webhookSecret: string } {
  const jwtSecret =
    options.jwtSecret ??
    process.env.JWT_SECRET ??
    (process.env.NODE_ENV === "production"
      ? (() => {
          throw new Error("JWT_SECRET must be set in production");
        })()
      : "gs-talent-ats-dev-jwt-secret-32chars");

  const webhookSecret =
    options.webhookSecret ??
    process.env.WEBHOOK_SECRET ??
    (process.env.NODE_ENV === "production"
      ? (() => {
          throw new Error("WEBHOOK_SECRET must be set in production");
        })()
      : "gs-talent-ats-dev-webhook-secret-32c");

  return { jwtSecret, webhookSecret };
}

export function createAppServer(options: AppServerOptions = {}): AppServerHandle {
  const dbPath = options.dbPath ?? process.env.SQLITE_DB_PATH ?? "./data/gs_talent_ats.sqlite";
  const db = initializeSqliteDatabase(dbPath);
  const shouldSeed = options.seedDemo ?? process.env.SEED_DEMO_DATA !== "false";
  if (shouldSeed) {
    seedDemoData(db);
  }

  const { jwtSecret, webhookSecret } = resolveSecrets(options);
  const staticDir =
    options.staticDir ?? path.resolve(import.meta.dirname, "..", "dist", "frontend");

  const authenticate = (req: IncomingMessage, res: ServerResponse, allowedRoles?: readonly Role[]): JwtClaims | null => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      sendJson(res, 401, { error: "Authentication required" });
      return null;
    }
    const token = authHeader.slice("Bearer ".length).trim();
    const claims = verifyJwt(token, jwtSecret);
    if (!claims) {
      sendJson(res, 401, { error: "Invalid or expired session token" });
      return null;
    }
    if (allowedRoles && !hasRole(claims.role, allowedRoles)) {
      sendJson(res, 403, { error: `Forbidden: requires role ${allowedRoles.join(" or ")}` });
      return null;
    }
    return claims;
  };

  const ingestSignedWebhook = (
    rawBody: string,
    signatureHeader: string | undefined,
    timestampHeader: string | undefined,
    idempotencyKeyHeader: string | undefined
  ): { status: number; body: Record<string, unknown> } => {
    const idempotencyKey =
      idempotencyKeyHeader && idempotencyKeyHeader.trim().length > 0
        ? idempotencyKeyHeader.trim()
        : crypto.createHash("sha256").update(rawBody).digest("hex").slice(0, 24);

    const verification = verifyWebhookSignature({
      rawBody,
      signatureHeader,
      timestampHeader,
      secret: webhookSecret,
    });

    const now = new Date().toISOString();
    if (!verification.valid) {
      db.prepare(`
        INSERT INTO webhook_events (
          id, direction, provider, event_type, idempotency_key, signature_valid,
          status, payload_json, response_json, error_message, created_at
        )
        VALUES (?, 'inbound', 'unknown', 'job_board', ?, 0, 'rejected', ?, '{}', ?, ?)
      `).run(crypto.randomUUID(), idempotencyKey, rawBody.slice(0, 4000), verification.reason ?? "Invalid HMAC signature", now);

      return { status: 401, body: { error: verification.reason ?? "Invalid webhook signature" } };
    }

    let rawJson: unknown;
    try {
      rawJson = JSON.parse(rawBody);
    } catch {
      return { status: 400, body: { error: "Invalid JSON webhook payload" } };
    }

    const parsed = JobBoardWebhookSchema.safeParse(rawJson);
    if (!parsed.success) {
      return {
        status: 400,
        body: { error: parsed.error.issues[0]?.message ?? "Invalid webhook payload" },
      };
    }

    const existingIdem = db
      .prepare(
        "SELECT id, response_json FROM webhook_events WHERE direction = 'inbound' AND idempotency_key = ? AND status = 'processed' LIMIT 1"
      )
      .get(idempotencyKey) as { id: string; response_json: string } | undefined;

    if (existingIdem) {
      return {
        status: 202,
        body: {
          accepted: true,
          deduplicated: true,
          idempotency_key: idempotencyKey,
        },
      };
    }

    const reqRow = parsed.data.requisition_id
      ? (db.prepare("SELECT id, code FROM requisitions WHERE id = ?").get(parsed.data.requisition_id) as
          | { id: string; code: string }
          | undefined)
      : parsed.data.requisition_code
        ? (db.prepare("SELECT id, code FROM requisitions WHERE code = ?").get(parsed.data.requisition_code) as
            | { id: string; code: string }
            | undefined)
        : (db
            .prepare("SELECT id, code FROM requisitions WHERE status = 'open' ORDER BY created_at DESC LIMIT 1")
            .get() as { id: string; code: string } | undefined);

    if (!reqRow) {
      return { status: 404, body: { error: "Target requisition not found" } };
    }

    const email = parsed.data.candidate.email.toLowerCase();
    const existingApp = db
      .prepare("SELECT id FROM applications WHERE requisition_id = ? AND candidate_email = ?")
      .get(reqRow.id, email) as { id: string } | undefined;

    let applicationId = existingApp?.id ?? "";
    if (!applicationId) {
      applicationId = crypto.randomUUID();
      db.prepare(`
        INSERT INTO applications (
          id, requisition_id, candidate_name, candidate_email, candidate_phone, location,
          source, current_stage, status, resume_url, linkedin_url, skills_json, notes,
          rating_avg, scorecard_count, external_id, created_at, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, 'webhook', 'applied', 'active', ?, ?, ?, ?, 0, 0, ?, ?, ?)
      `).run(
        applicationId,
        reqRow.id,
        parsed.data.candidate.name,
        email,
        parsed.data.candidate.phone,
        parsed.data.candidate.location,
        parsed.data.candidate.resume_url,
        parsed.data.candidate.linkedin_url,
        JSON.stringify(parsed.data.candidate.skills),
        parsed.data.candidate.notes || `Ingested via ${parsed.data.provider} webhook`,
        parsed.data.candidate.external_id,
        now,
        now
      );

      db.prepare(`
        INSERT INTO stage_transitions (id, application_id, from_stage, to_stage, changed_by, changed_by_name, reason, created_at)
        VALUES (?, ?, 'none', 'applied', NULL, ?, ?, ?)
      `).run(
        crypto.randomUUID(),
        applicationId,
        `${parsed.data.provider} webhook`,
        "Inbound job-board webhook ingestion",
        now
      );
    }

    const responseMeta = {
      accepted: true,
      application_id: applicationId,
      requisition_id: reqRow.id,
      requisition_code: reqRow.code,
      idempotency_key: idempotencyKey,
    };

    db.prepare(`
      INSERT INTO webhook_events (
        id, direction, provider, event_type, idempotency_key, signature_valid,
        status, payload_json, response_json, error_message, created_at
      )
      VALUES (?, 'inbound', ?, ?, ?, 1, 'processed', ?, ?, '', ?)
    `).run(
      crypto.randomUUID(),
      parsed.data.provider,
      parsed.data.event_type,
      idempotencyKey,
      rawBody,
      JSON.stringify(responseMeta),
      now
    );

    return { status: 202, body: responseMeta };
  };

  const server = http.createServer(async (req, res) => {
    try {
      const method = (req.method ?? "GET").toUpperCase();
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const pathname = url.pathname;

      if (method === "OPTIONS") {
        res.writeHead(204, {
          "Access-Control-Allow-Origin": "*",
          "Access-Control-Allow-Methods": "GET,POST,PATCH,DELETE,OPTIONS",
          "Access-Control-Allow-Headers": "Content-Type,Authorization,X-GS-Signature,X-GS-Timestamp,X-GS-Idempotency-Key",
        });
        res.end();
        return;
      }

      // Health check
      if (method === "GET" && pathname === "/health") {
        sendJson(res, 200, {
          status: "ok",
          service: "gs-talent-ats",
          database: "sqlite",
          timestamp: new Date().toISOString(),
        });
        return;
      }

      // Auth: Register (always creates viewer to prevent self-escalation)
      if (method === "POST" && pathname === "/api/auth/register") {
        const raw = await readRequestBody(req);
        let body: unknown;
        try {
          body = JSON.parse(raw);
        } catch {
          sendJson(res, 400, { error: "Invalid JSON body" });
          return;
        }
        const parsed = RegisterSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { error: parsed.error.issues[0]?.message ?? "Invalid registration payload" });
          return;
        }
        const email = parsed.data.email.toLowerCase();
        const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(email) as { id: string } | undefined;
        if (existing) {
          sendJson(res, 409, { error: "An account with this email already exists" });
          return;
        }
        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        const role: Role = "viewer";
        db.prepare(`
          INSERT INTO users (id, email, name, password_hash, role, department, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, email, parsed.data.name, hashPassword(parsed.data.password), role, parsed.data.department, now, now);

        recordAudit(db, { id, email, role }, "auth.register", "user", id, { department: parsed.data.department });

        const token = signJwt({ sub: id, email, name: parsed.data.name, role }, jwtSecret);
        sendJson(res, 201, {
          token,
          user: { id, email, name: parsed.data.name, role, department: parsed.data.department, created_at: now },
        });
        return;
      }

      // Auth: Login
      if (method === "POST" && pathname === "/api/auth/login") {
        const raw = await readRequestBody(req);
        let body: unknown;
        try {
          body = JSON.parse(raw);
        } catch {
          sendJson(res, 400, { error: "Invalid JSON body" });
          return;
        }
        const parsed = LoginSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { error: parsed.error.issues[0]?.message ?? "Invalid login payload" });
          return;
        }
        const email = parsed.data.email.toLowerCase();
        const user = db
          .prepare("SELECT id, email, name, password_hash, role, department, created_at FROM users WHERE email = ?")
          .get(email) as
          | {
              id: string;
              email: string;
              name: string;
              password_hash: string;
              role: Role;
              department: string;
              created_at: string;
            }
          | undefined;

        if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
          sendJson(res, 401, { error: "Invalid email or password" });
          return;
        }

        const token = signJwt({ sub: user.id, email: user.email, name: user.name, role: user.role }, jwtSecret);
        recordAudit(db, { id: user.id, email: user.email, role: user.role }, "auth.login", "user", user.id);

        sendJson(res, 200, {
          token,
          user: {
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
            department: user.department,
            created_at: user.created_at,
          },
        });
        return;
      }

      // Auth: Current user
      if (method === "GET" && pathname === "/api/auth/me") {
        const actor = authenticate(req, res);
        if (!actor) return;
        const user = db
          .prepare("SELECT id, email, name, role, department, created_at FROM users WHERE id = ?")
          .get(actor.sub) as Record<string, unknown> | undefined;
        if (!user) {
          sendJson(res, 404, { error: "User not found" });
          return;
        }
        sendJson(res, 200, { user });
        return;
      }

      // Auth: List users (admin only)
      if (method === "GET" && pathname === "/api/auth/users") {
        const actor = authenticate(req, res, ["admin"]);
        if (!actor) return;
        const users = db
          .prepare("SELECT id, email, name, role, department, created_at FROM users ORDER BY created_at DESC")
          .all();
        sendJson(res, 200, { users });
        return;
      }

      // Auth: Update user role (admin only)
      const userRoleMatch = pathname.match(/^\/api\/auth\/users\/([^/]+)\/role$/);
      if (method === "PATCH" && userRoleMatch) {
        const actor = authenticate(req, res, ["admin"]);
        if (!actor) return;
        const userId = decodeURIComponent(userRoleMatch[1] ?? "");
        const raw = await readRequestBody(req);
        let body: unknown;
        try {
          body = JSON.parse(raw);
        } catch {
          sendJson(res, 400, { error: "Invalid JSON body" });
          return;
        }
        const parsed = UpdateUserRoleSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { error: parsed.error.issues[0]?.message ?? "Invalid role" });
          return;
        }
        const target = db.prepare("SELECT id FROM users WHERE id = ?").get(userId);
        if (!target) {
          sendJson(res, 404, { error: "User not found" });
          return;
        }
        const now = new Date().toISOString();
        db.prepare("UPDATE users SET role = ?, updated_at = ? WHERE id = ?").run(parsed.data.role, now, userId);
        const updated = db
          .prepare("SELECT id, email, name, role, department, created_at FROM users WHERE id = ?")
          .get(userId);
        recordAudit(
          db,
          { id: actor.sub, email: actor.email, role: actor.role },
          "user.role_updated",
          "user",
          userId,
          { role: parsed.data.role }
        );
        sendJson(res, 200, { user: updated });
        return;
      }

      // Dashboard metrics
      if (method === "GET" && pathname === "/api/dashboard/metrics") {
        const actor = authenticate(req, res, ["admin", "editor", "viewer"]);
        if (!actor) return;

        const reqCounts = db
          .prepare("SELECT status, COUNT(*) AS cnt, COALESCE(SUM(headcount), 0) AS seats FROM requisitions GROUP BY status")
          .all() as Array<{ status: string; cnt: number; seats: number }>;

        const stageCountsRaw = db
          .prepare("SELECT current_stage, COUNT(*) AS cnt FROM applications WHERE status = 'active' GROUP BY current_stage")
          .all() as Array<{ current_stage: string; cnt: number }>;

        const stageMap: Record<string, number> = {};
        for (const s of PIPELINE_STAGES) stageMap[s] = 0;
        for (const row of stageCountsRaw) {
          stageMap[row.current_stage] = Number(row.cnt);
        }

        const scorecardStats = db
          .prepare("SELECT COUNT(*) AS cnt, COALESCE(AVG(overall_score), 0) AS avg_score FROM scorecards")
          .get() as { cnt: number; avg_score: number };

        const totalApplications = Object.values(stageMap).reduce((sum, n) => sum + n, 0);
        const openRequisitions = reqCounts.find((r) => r.status === "open")?.cnt ?? 0;
        const totalOpenSeats = reqCounts.find((r) => r.status === "open")?.seats ?? 0;

        sendJson(res, 200, {
          open_requisitions: Number(openRequisitions),
          total_open_seats: Number(totalOpenSeats),
          total_active_applications: totalApplications,
          total_scorecards: Number(scorecardStats.cnt),
          average_rubric_score: Number(Number(scorecardStats.avg_score).toFixed(2)),
          stages: stageMap,
        });
        return;
      }

      // Requisitions: List
      if (method === "GET" && pathname === "/api/requisitions") {
        const actor = authenticate(req, res, ["admin", "editor", "viewer"]);
        if (!actor) return;
        const statusFilter = url.searchParams.get("status");
        const deptFilter = url.searchParams.get("department");
        const q = url.searchParams.get("q")?.trim().toLowerCase() ?? "";

        const rows = db
          .prepare("SELECT * FROM requisitions ORDER BY created_at DESC")
          .all() as Array<Record<string, unknown>>;

        const appCountsRows = db
          .prepare("SELECT requisition_id, COUNT(*) AS cnt FROM applications GROUP BY requisition_id")
          .all() as Array<{ requisition_id: string; cnt: number }>;
        const countMap = new Map(appCountsRows.map((r) => [r.requisition_id, Number(r.cnt)]));

        const filtered = rows
          .filter((r) => (!statusFilter || r.status === statusFilter))
          .filter((r) => (!deptFilter || r.department === deptFilter))
          .filter((r) => {
            if (!q) return true;
            return (
              String(r.title).toLowerCase().includes(q) ||
              String(r.code).toLowerCase().includes(q) ||
              String(r.department).toLowerCase().includes(q) ||
              String(r.location).toLowerCase().includes(q)
            );
          })
          .map((r) => ({
            ...formatRequisition(r),
            application_count: countMap.get(String(r.id)) ?? 0,
          }));

        sendJson(res, 200, { requisitions: filtered });
        return;
      }

      // Requisitions: Create (admin, editor)
      if (method === "POST" && pathname === "/api/requisitions") {
        const actor = authenticate(req, res, ["admin", "editor"]);
        if (!actor) return;
        const raw = await readRequestBody(req);
        let body: unknown;
        try {
          body = JSON.parse(raw);
        } catch {
          sendJson(res, 400, { error: "Invalid JSON body" });
          return;
        }
        const parsed = CreateRequisitionSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { error: parsed.error.issues[0]?.message ?? "Invalid requisition payload" });
          return;
        }
        const id = crypto.randomUUID();
        const code = parsed.data.code ?? `REQ-${crypto.randomInt(1000, 9999)}`;
        const existingCode = db.prepare("SELECT id FROM requisitions WHERE code = ?").get(code);
        if (existingCode) {
          sendJson(res, 409, { error: `Requisition code ${code} already exists` });
          return;
        }

        const now = new Date().toISOString();
        db.prepare(`
          INSERT INTO requisitions (
            id, code, title, department, location, employment_type, work_mode, status,
            headcount, salary_min, salary_max, currency, description, requirements_json,
            hiring_manager_id, created_by, created_at, updated_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          id,
          code,
          parsed.data.title,
          parsed.data.department,
          parsed.data.location,
          parsed.data.employment_type,
          parsed.data.work_mode,
          parsed.data.status,
          parsed.data.headcount,
          parsed.data.salary_min,
          parsed.data.salary_max,
          parsed.data.currency,
          parsed.data.description,
          JSON.stringify(parsed.data.requirements),
          actor.sub,
          actor.sub,
          now,
          now
        );

        recordAudit(
          db,
          { id: actor.sub, email: actor.email, role: actor.role },
          "requisition.created",
          "requisition",
          id,
          { code, title: parsed.data.title }
        );

        const created = db.prepare("SELECT * FROM requisitions WHERE id = ?").get(id) as Record<string, unknown>;
        sendJson(res, 201, { requisition: { ...formatRequisition(created), application_count: 0 } });
        return;
      }

      // Requisitions: Get / Update / Delete by ID
      const reqIdMatch = pathname.match(/^\/api\/requisitions\/([^/]+)$/);
      if (reqIdMatch) {
        const reqId = decodeURIComponent(reqIdMatch[1] ?? "");

        if (method === "GET") {
          const actor = authenticate(req, res, ["admin", "editor", "viewer"]);
          if (!actor) return;
          const row = db.prepare("SELECT * FROM requisitions WHERE id = ?").get(reqId) as
            | Record<string, unknown>
            | undefined;
          if (!row) {
            sendJson(res, 404, { error: "Requisition not found" });
            return;
          }
          const appCount = db
            .prepare("SELECT COUNT(*) AS cnt FROM applications WHERE requisition_id = ?")
            .get(reqId) as { cnt: number };
          sendJson(res, 200, {
            requisition: { ...formatRequisition(row), application_count: Number(appCount.cnt) },
          });
          return;
        }

        if (method === "PATCH") {
          const actor = authenticate(req, res, ["admin", "editor"]);
          if (!actor) return;
          const existing = db.prepare("SELECT * FROM requisitions WHERE id = ?").get(reqId) as
            | Record<string, unknown>
            | undefined;
          if (!existing) {
            sendJson(res, 404, { error: "Requisition not found" });
            return;
          }
          const raw = await readRequestBody(req);
          let body: unknown;
          try {
            body = JSON.parse(raw);
          } catch {
            sendJson(res, 400, { error: "Invalid JSON body" });
            return;
          }
          const parsed = UpdateRequisitionSchema.safeParse(body);
          if (!parsed.success) {
            sendJson(res, 400, { error: parsed.error.issues[0]?.message ?? "Invalid requisition update" });
            return;
          }

          const nextSalMin = parsed.data.salary_min ?? Number(existing.salary_min);
          const nextSalMax = parsed.data.salary_max ?? Number(existing.salary_max);
          if (nextSalMax < nextSalMin) {
            sendJson(res, 400, { error: "salary_max must be greater than or equal to salary_min" });
            return;
          }

          const now = new Date().toISOString();
          db.prepare(`
            UPDATE requisitions
            SET title = ?, department = ?, location = ?, employment_type = ?, work_mode = ?,
                status = ?, headcount = ?, salary_min = ?, salary_max = ?, currency = ?,
                description = ?, requirements_json = ?, updated_at = ?
            WHERE id = ?
          `).run(
            parsed.data.title ?? String(existing.title),
            parsed.data.department ?? String(existing.department),
            parsed.data.location ?? String(existing.location),
            parsed.data.employment_type ?? String(existing.employment_type),
            parsed.data.work_mode ?? String(existing.work_mode),
            parsed.data.status ?? String(existing.status),
            parsed.data.headcount ?? Number(existing.headcount),
            nextSalMin,
            nextSalMax,
            parsed.data.currency ?? String(existing.currency),
            parsed.data.description ?? String(existing.description),
            JSON.stringify(parsed.data.requirements ?? parseJsonArray(existing.requirements_json)),
            now,
            reqId
          );

          recordAudit(
            db,
            { id: actor.sub, email: actor.email, role: actor.role },
            "requisition.updated",
            "requisition",
            reqId,
            parsed.data
          );

          const updated = db.prepare("SELECT * FROM requisitions WHERE id = ?").get(reqId) as Record<string, unknown>;
          sendJson(res, 200, { requisition: formatRequisition(updated) });
          return;
        }

        if (method === "DELETE") {
          const actor = authenticate(req, res, ["admin"]);
          if (!actor) return;
          const existing = db.prepare("SELECT id, code FROM requisitions WHERE id = ?").get(reqId) as
            | { id: string; code: string }
            | undefined;
          if (!existing) {
            sendJson(res, 404, { error: "Requisition not found" });
            return;
          }
          db.prepare("DELETE FROM requisitions WHERE id = ?").run(reqId);
          recordAudit(
            db,
            { id: actor.sub, email: actor.email, role: actor.role },
            "requisition.deleted",
            "requisition",
            reqId,
            { code: existing.code }
          );
          sendJson(res, 200, { deleted: true, id: reqId });
          return;
        }
      }

      // Applications: List
      if (method === "GET" && pathname === "/api/applications") {
        const actor = authenticate(req, res, ["admin", "editor", "viewer"]);
        if (!actor) return;
        const reqFilter = url.searchParams.get("requisition_id");
        const stageFilter = url.searchParams.get("stage");
        const statusFilter = url.searchParams.get("status");
        const q = url.searchParams.get("q")?.trim().toLowerCase() ?? "";

        const rows = db
          .prepare(`
            SELECT a.*, r.code AS requisition_code, r.title AS requisition_title
            FROM applications a
            JOIN requisitions r ON r.id = a.requisition_id
            ORDER BY a.updated_at DESC
          `)
          .all() as Array<Record<string, unknown>>;

        const filtered = rows
          .filter((r) => (!reqFilter || r.requisition_id === reqFilter))
          .filter((r) => (!stageFilter || r.current_stage === stageFilter))
          .filter((r) => (!statusFilter || r.status === statusFilter))
          .filter((r) => {
            if (!q) return true;
            return (
              String(r.candidate_name).toLowerCase().includes(q) ||
              String(r.candidate_email).toLowerCase().includes(q) ||
              String(r.requisition_title).toLowerCase().includes(q) ||
              String(r.skills_json).toLowerCase().includes(q)
            );
          })
          .map((r) => ({
            ...formatApplication(r),
            requisition_code: String(r.requisition_code),
            requisition_title: String(r.requisition_title),
          }));

        sendJson(res, 200, { applications: filtered });
        return;
      }

      // Applications: Create
      if (method === "POST" && pathname === "/api/applications") {
        const actor = authenticate(req, res, ["admin", "editor"]);
        if (!actor) return;
        const raw = await readRequestBody(req);
        let body: unknown;
        try {
          body = JSON.parse(raw);
        } catch {
          sendJson(res, 400, { error: "Invalid JSON body" });
          return;
        }
        const parsed = CreateApplicationSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { error: parsed.error.issues[0]?.message ?? "Invalid application payload" });
          return;
        }
        const reqRow = db
          .prepare("SELECT id, code, title FROM requisitions WHERE id = ?")
          .get(parsed.data.requisition_id) as { id: string; code: string; title: string } | undefined;
        if (!reqRow) {
          sendJson(res, 404, { error: "Target requisition not found" });
          return;
        }

        const email = parsed.data.candidate_email.toLowerCase();
        const dup = db
          .prepare("SELECT id FROM applications WHERE requisition_id = ? AND candidate_email = ?")
          .get(reqRow.id, email);
        if (dup) {
          sendJson(res, 409, { error: "Candidate has already applied to this requisition" });
          return;
        }

        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        db.prepare(`
          INSERT INTO applications (
            id, requisition_id, candidate_name, candidate_email, candidate_phone, location,
            source, current_stage, status, resume_url, linkedin_url, skills_json, notes,
            rating_avg, scorecard_count, external_id, created_at, updated_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, 0, 0, '', ?, ?)
        `).run(
          id,
          reqRow.id,
          parsed.data.candidate_name,
          email,
          parsed.data.candidate_phone,
          parsed.data.location,
          parsed.data.source,
          parsed.data.current_stage,
          parsed.data.resume_url,
          parsed.data.linkedin_url,
          JSON.stringify(parsed.data.skills),
          parsed.data.notes,
          now,
          now
        );

        db.prepare(`
          INSERT INTO stage_transitions (id, application_id, from_stage, to_stage, changed_by, changed_by_name, reason, created_at)
          VALUES (?, ?, 'none', ?, ?, ?, ?, ?)
        `).run(crypto.randomUUID(), id, parsed.data.current_stage, actor.sub, actor.name, "Initial application created", now);

        recordAudit(
          db,
          { id: actor.sub, email: actor.email, role: actor.role },
          "application.created",
          "application",
          id,
          { requisition_id: reqRow.id, candidate_email: email }
        );

        const created = db.prepare("SELECT * FROM applications WHERE id = ?").get(id) as Record<string, unknown>;
        sendJson(res, 201, {
          application: {
            ...formatApplication(created),
            requisition_code: reqRow.code,
            requisition_title: reqRow.title,
          },
        });
        return;
      }

      // Applications: Stage Transition
      const stageMatch = pathname.match(/^\/api\/applications\/([^/]+)\/stage$/);
      if (method === "PATCH" && stageMatch) {
        const actor = authenticate(req, res, ["admin", "editor"]);
        if (!actor) return;
        const appId = decodeURIComponent(stageMatch[1] ?? "");
        const existing = db.prepare("SELECT * FROM applications WHERE id = ?").get(appId) as
          | Record<string, unknown>
          | undefined;
        if (!existing) {
          sendJson(res, 404, { error: "Application not found" });
          return;
        }

        const raw = await readRequestBody(req);
        let body: unknown;
        try {
          body = JSON.parse(raw);
        } catch {
          sendJson(res, 400, { error: "Invalid JSON body" });
          return;
        }
        const parsed = TransitionStageSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { error: parsed.error.issues[0]?.message ?? "Invalid stage transition" });
          return;
        }

        const now = new Date().toISOString();
        const fromStage = String(existing.current_stage);
        const nextStatus = parsed.data.status ?? String(existing.status);

        db.prepare("UPDATE applications SET current_stage = ?, status = ?, updated_at = ? WHERE id = ?").run(
          parsed.data.to_stage,
          nextStatus,
          now,
          appId
        );

        db.prepare(`
          INSERT INTO stage_transitions (id, application_id, from_stage, to_stage, changed_by, changed_by_name, reason, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(crypto.randomUUID(), appId, fromStage, parsed.data.to_stage, actor.sub, actor.name, parsed.data.reason, now);

        const outboundPayload = JSON.stringify({
          event_type: "application.stage_changed",
          application_id: appId,
          requisition_id: String(existing.requisition_id),
          candidate_email: String(existing.candidate_email),
          from_stage: fromStage,
          to_stage: parsed.data.to_stage,
          actor: actor.email,
          occurred_at: now,
        });
        const ts = String(Math.floor(Date.now() / 1000));
        const signature = signWebhookPayload(outboundPayload, ts, webhookSecret);

        db.prepare(`
          INSERT INTO webhook_events (
            id, direction, provider, event_type, idempotency_key, signature_valid,
            status, payload_json, response_json, error_message, created_at
          )
          VALUES (?, 'outbound', 'internal_relay', 'application.stage_changed', ?, 1, 'delivered', ?, ?, '', ?)
        `).run(
          crypto.randomUUID(),
          `${appId}:${parsed.data.to_stage}:${ts}`,
          outboundPayload,
          JSON.stringify({ signed_header: signature.slice(0, 24) + "..." }),
          now
        );

        recordAudit(
          db,
          { id: actor.sub, email: actor.email, role: actor.role },
          "application.stage_changed",
          "application",
          appId,
          { from_stage: fromStage, to_stage: parsed.data.to_stage }
        );

        const updated = db.prepare("SELECT * FROM applications WHERE id = ?").get(appId) as Record<string, unknown>;
        sendJson(res, 200, { application: formatApplication(updated) });
        return;
      }

      // Applications: Get / Update / Delete by ID
      const appIdMatch = pathname.match(/^\/api\/applications\/([^/]+)$/);
      if (appIdMatch) {
        const appId = decodeURIComponent(appIdMatch[1] ?? "");
        if (method === "GET") {
          const actor = authenticate(req, res, ["admin", "editor", "viewer"]);
          if (!actor) return;
          const row = db
            .prepare(`
              SELECT a.*, r.code AS requisition_code, r.title AS requisition_title
              FROM applications a
              JOIN requisitions r ON r.id = a.requisition_id
              WHERE a.id = ?
            `)
            .get(appId) as Record<string, unknown> | undefined;
          if (!row) {
            sendJson(res, 404, { error: "Application not found" });
            return;
          }
          const scorecards = db
            .prepare("SELECT * FROM scorecards WHERE application_id = ? ORDER BY created_at DESC")
            .all(appId);
          const transitions = db
            .prepare("SELECT * FROM stage_transitions WHERE application_id = ? ORDER BY created_at DESC")
            .all(appId);
          sendJson(res, 200, {
            application: {
              ...formatApplication(row),
              requisition_code: String(row.requisition_code),
              requisition_title: String(row.requisition_title),
            },
            scorecards,
            transitions,
          });
          return;
        }

        if (method === "PATCH") {
          const actor = authenticate(req, res, ["admin", "editor"]);
          if (!actor) return;
          const existing = db.prepare("SELECT * FROM applications WHERE id = ?").get(appId) as
            | Record<string, unknown>
            | undefined;
          if (!existing) {
            sendJson(res, 404, { error: "Application not found" });
            return;
          }
          const raw = await readRequestBody(req);
          let body: unknown;
          try {
            body = JSON.parse(raw);
          } catch {
            sendJson(res, 400, { error: "Invalid JSON body" });
            return;
          }
          const parsed = UpdateApplicationSchema.safeParse(body);
          if (!parsed.success) {
            sendJson(res, 400, { error: parsed.error.issues[0]?.message ?? "Invalid application update" });
            return;
          }
          const now = new Date().toISOString();
          db.prepare(`
            UPDATE applications
            SET candidate_name = ?, candidate_phone = ?, location = ?, status = ?,
                resume_url = ?, linkedin_url = ?, skills_json = ?, notes = ?, updated_at = ?
            WHERE id = ?
          `).run(
            parsed.data.candidate_name ?? String(existing.candidate_name),
            parsed.data.candidate_phone ?? String(existing.candidate_phone),
            parsed.data.location ?? String(existing.location),
            parsed.data.status ?? String(existing.status),
            parsed.data.resume_url ?? String(existing.resume_url),
            parsed.data.linkedin_url ?? String(existing.linkedin_url),
            JSON.stringify(parsed.data.skills ?? parseJsonArray(existing.skills_json)),
            parsed.data.notes ?? String(existing.notes),
            now,
            appId
          );
          const updated = db.prepare("SELECT * FROM applications WHERE id = ?").get(appId) as Record<string, unknown>;
          sendJson(res, 200, { application: formatApplication(updated) });
          return;
        }

        if (method === "DELETE") {
          const actor = authenticate(req, res, ["admin"]);
          if (!actor) return;
          const existing = db.prepare("SELECT id FROM applications WHERE id = ?").get(appId);
          if (!existing) {
            sendJson(res, 404, { error: "Application not found" });
            return;
          }
          db.prepare("DELETE FROM applications WHERE id = ?").run(appId);
          recordAudit(db, { id: actor.sub, email: actor.email, role: actor.role }, "application.deleted", "application", appId);
          sendJson(res, 200, { deleted: true, id: appId });
          return;
        }
      }

      // Scorecards: List
      if (method === "GET" && pathname === "/api/scorecards") {
        const actor = authenticate(req, res, ["admin", "editor", "viewer"]);
        if (!actor) return;
        const appFilter = url.searchParams.get("application_id");
        const rows = appFilter
          ? db
              .prepare(`
                SELECT s.*, a.candidate_name, a.candidate_email, r.code AS requisition_code
                FROM scorecards s
                JOIN applications a ON a.id = s.application_id
                JOIN requisitions r ON r.id = a.requisition_id
                WHERE s.application_id = ?
                ORDER BY s.created_at DESC
              `)
              .all(appFilter)
          : db
              .prepare(`
                SELECT s.*, a.candidate_name, a.candidate_email, r.code AS requisition_code
                FROM scorecards s
                JOIN applications a ON a.id = s.application_id
                JOIN requisitions r ON r.id = a.requisition_id
                ORDER BY s.created_at DESC
              `)
              .all();

        sendJson(res, 200, { scorecards: rows });
        return;
      }

      // Scorecards: Create (1-5 ratings)
      if (method === "POST" && pathname === "/api/scorecards") {
        const actor = authenticate(req, res, ["admin", "editor"]);
        if (!actor) return;
        const raw = await readRequestBody(req);
        let body: unknown;
        try {
          body = JSON.parse(raw);
        } catch {
          sendJson(res, 400, { error: "Invalid JSON body" });
          return;
        }
        const parsed = CreateScorecardSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { error: parsed.error.issues[0]?.message ?? "Invalid scorecard payload" });
          return;
        }
        const appRow = db.prepare("SELECT id FROM applications WHERE id = ?").get(parsed.data.application_id);
        if (!appRow) {
          sendJson(res, 404, { error: "Application not found" });
          return;
        }

        const overallScore = Number(
          (
            (parsed.data.technical_depth +
              parsed.data.problem_solving +
              parsed.data.communication +
              parsed.data.culture_add +
              parsed.data.role_alignment) /
            5
          ).toFixed(2)
        );
        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        const interviewerName = parsed.data.interviewer_name ?? actor.name;

        db.prepare(`
          INSERT INTO scorecards (
            id, application_id, interviewer_id, interviewer_name, interview_round,
            technical_depth, problem_solving, communication, culture_add, role_alignment,
            overall_score, recommendation, strengths, concerns, summary, created_at, updated_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          id,
          parsed.data.application_id,
          actor.sub,
          interviewerName,
          parsed.data.interview_round,
          parsed.data.technical_depth,
          parsed.data.problem_solving,
          parsed.data.communication,
          parsed.data.culture_add,
          parsed.data.role_alignment,
          overallScore,
          parsed.data.recommendation,
          parsed.data.strengths,
          parsed.data.concerns,
          parsed.data.summary,
          now,
          now
        );

        const stats = db
          .prepare("SELECT COALESCE(AVG(overall_score), 0) AS avg_score, COUNT(*) AS cnt FROM scorecards WHERE application_id = ?")
          .get(parsed.data.application_id) as { avg_score: number; cnt: number };

        db.prepare("UPDATE applications SET rating_avg = ?, scorecard_count = ?, updated_at = ? WHERE id = ?").run(
          Number(Number(stats.avg_score).toFixed(2)),
          Number(stats.cnt),
          now,
          parsed.data.application_id
        );

        recordAudit(
          db,
          { id: actor.sub, email: actor.email, role: actor.role },
          "scorecard.submitted",
          "scorecard",
          id,
          { application_id: parsed.data.application_id, overall_score: overallScore, recommendation: parsed.data.recommendation }
        );

        const created = db.prepare("SELECT * FROM scorecards WHERE id = ?").get(id);
        sendJson(res, 201, { scorecard: created });
        return;
      }

      // Webhooks: Inbound Job-Board HMAC-SHA256 ingestion
      if (method === "POST" && pathname === "/api/webhooks/job-boards") {
        const rawBody = await readRequestBody(req);
        const sigHeader = Array.isArray(req.headers["x-gs-signature"])
          ? req.headers["x-gs-signature"][0]
          : req.headers["x-gs-signature"];
        const tsHeader = Array.isArray(req.headers["x-gs-timestamp"])
          ? req.headers["x-gs-timestamp"][0]
          : req.headers["x-gs-timestamp"];
        const idemHeader = Array.isArray(req.headers["x-gs-idempotency-key"])
          ? req.headers["x-gs-idempotency-key"][0]
          : req.headers["x-gs-idempotency-key"];

        const result = ingestSignedWebhook(rawBody, sigHeader, tsHeader, idemHeader);
        sendJson(res, result.status, result.body);
        return;
      }

      // Webhooks: Server-signed simulator for UI inspector (admin, editor)
      if (method === "POST" && pathname === "/api/webhooks/simulate") {
        const actor = authenticate(req, res, ["admin", "editor"]);
        if (!actor) return;
        const rawBody = await readRequestBody(req);
        const ts = String(Math.floor(Date.now() / 1000));
        const sig = signWebhookPayload(rawBody, ts, webhookSecret);
        const idemKey = `sim-${crypto.randomUUID().slice(0, 12)}`;
        const result = ingestSignedWebhook(rawBody, sig, ts, idemKey);
        sendJson(res, result.status, { ...result.body, simulated: true, signature_preview: sig.slice(0, 24) + "..." });
        return;
      }

      // Webhooks: Event delivery log (admin, editor)
      if (method === "GET" && pathname === "/api/webhooks/events") {
        const actor = authenticate(req, res, ["admin", "editor"]);
        if (!actor) return;
        const events = db
          .prepare("SELECT * FROM webhook_events ORDER BY created_at DESC LIMIT 60")
          .all()
          .map((row) => ({
            ...row,
            signature_valid: Boolean((row as { signature_valid: number }).signature_valid),
          }));
        sendJson(res, 200, { events });
        return;
      }

      // Audit logs (admin, editor)
      if (method === "GET" && pathname === "/api/audit-logs") {
        const actor = authenticate(req, res, ["admin", "editor"]);
        if (!actor) return;
        const logs = db.prepare("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 60").all();
        sendJson(res, 200, { logs });
        return;
      }

      // Unknown /api routes return 404 JSON
      if (pathname.startsWith("/api/")) {
        sendJson(res, 404, { error: "API route not found" });
        return;
      }

      // Static frontend serving (with path-traversal protection)
      if (fs.existsSync(staticDir)) {
        const requested = pathname === "/" ? "index.html" : pathname;
        const resolved = safeResolveStaticPath(staticDir, requested);
        if (!resolved) {
          sendJson(res, 403, { error: "Forbidden path" });
          return;
        }
        let targetFile = resolved;
        if (!fs.existsSync(targetFile) || fs.statSync(targetFile).isDirectory()) {
          targetFile = path.join(staticDir, "index.html");
        }
        if (fs.existsSync(targetFile) && fs.statSync(targetFile).isFile()) {
          const ext = path.extname(targetFile).toLowerCase();
          const contentType = MIME_TYPES[ext] ?? "application/octet-stream";
          const data = fs.readFileSync(targetFile);
          res.writeHead(200, {
            "Content-Type": contentType,
            "X-Content-Type-Options": "nosniff",
          });
          res.end(data);
          return;
        }
      }

      sendJson(res, 404, { error: "Not found" });
    } catch (err) {
      if (err instanceof PayloadTooLargeError) {
        sendJson(res, 413, { error: err.message });
        return;
      }
      sendJson(res, 500, { error: "Internal server error" });
    }
  });

  return {
    server,
    db,
    jwtSecret,
    webhookSecret,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          try {
            db.close();
          } catch {
            // ignore close error
          }
          if (err) reject(err);
          else resolve();
        });
      }),
  };
}

const isMain =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const port = Number(process.env.PORT ?? 4108);
  const host = process.env.HOST ?? "0.0.0.0";
  const handle = createAppServer();
  handle.server.listen(port, host, () => {
    console.log(`[gs-talent-ats] Listening on http://${host}:${port}`);
  });
}
