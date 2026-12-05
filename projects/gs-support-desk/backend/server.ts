import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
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
  type AuthTokenPayload,
  type Role
} from "./shared/security";
import {
  computeSlaDueDates,
  CreateCommentInputSchema,
  CreateTicketInputSchema,
  EscalateTicketInputSchema,
  evaluateSlaHealth,
  InboundEscalationWebhookSchema,
  isValidStatusTransition,
  LoginInputSchema,
  RegisterInputSchema,
  UpdateRoleInputSchema,
  UpdateSlaPolicyInputSchema,
  UpdateTicketInputSchema,
  type TicketPriority,
  type TicketStatus
} from "./shared/validation";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..");
const DIST_DIR = path.join(PROJECT_ROOT, "dist");

const MAX_BODY_BYTES = 1_048_576; // 1 MB

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2"
};

export interface AppServerOptions {
  dbPath?: string;
  seedDemo?: boolean;
  jwtSecret?: string;
  webhookSecret?: string;
}

export interface AppServerInstance {
  server: http.Server;
  db: DatabaseSync;
  listen: (port?: number, host?: string) => Promise<{ port: number; url: string }>;
  close: () => Promise<void>;
}

interface SqlUserRow {
  id: string;
  email: string;
  name: string;
  password_hash: string;
  role: Role;
  created_at: string;
}

interface SqlTicketRow {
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
  first_response_due_at: string;
  resolution_due_at: string;
  first_responded_at: string | null;
  resolved_at: string | null;
  escalated_at: string | null;
  escalation_count: number;
  created_at: string;
  updated_at: string;
}

interface SqlPolicyRow {
  priority: TicketPriority;
  label: string;
  first_response_minutes: number;
  resolution_minutes: number;
  escalation_after_minutes: number;
  updated_at: string;
}

interface SqlCommentRow {
  id: string;
  ticket_id: string;
  author_id: string;
  author_name: string;
  author_role: Role;
  visibility: "public" | "internal";
  body: string;
  created_at: string;
}

interface SqlWebhookRow {
  id: string;
  delivery_id: string;
  direction: "outbound" | "inbound";
  event_type: string;
  ticket_id: string | null;
  target_url: string | null;
  signature: string;
  payload_json: string;
  status_code: number;
  verified: number;
  error_message: string | null;
  created_at: string;
}

interface SqlAuditRow {
  id: string;
  actor_id: string | null;
  actor_email: string | null;
  actor_role: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  details_json: string;
  created_at: string;
}

class HttpError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly code = "BAD_REQUEST"
  ) {
    super(message);
  }
}

function initSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sla_policies (
      priority TEXT PRIMARY KEY CHECK (priority IN ('urgent', 'high', 'normal', 'low')),
      label TEXT NOT NULL,
      first_response_minutes INTEGER NOT NULL,
      resolution_minutes INTEGER NOT NULL,
      escalation_after_minutes INTEGER NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tickets (
      id TEXT PRIMARY KEY,
      ticket_number TEXT NOT NULL UNIQUE,
      subject TEXT NOT NULL,
      description TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('open', 'pending', 'resolved', 'closed')),
      priority TEXT NOT NULL REFERENCES sla_policies(priority),
      category TEXT NOT NULL DEFAULT 'general',
      requester_id TEXT NOT NULL REFERENCES users(id),
      requester_email TEXT NOT NULL,
      assignee_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      first_response_due_at TEXT NOT NULL,
      resolution_due_at TEXT NOT NULL,
      first_responded_at TEXT,
      resolved_at TEXT,
      escalated_at TEXT,
      escalation_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_tickets_status_priority ON tickets (status, priority);
    CREATE INDEX IF NOT EXISTS idx_tickets_resolution_due ON tickets (resolution_due_at);

    CREATE TABLE IF NOT EXISTS ticket_comments (
      id TEXT PRIMARY KEY,
      ticket_id TEXT NOT NULL REFERENCES tickets(id) ON DELETE CASCADE,
      author_id TEXT NOT NULL REFERENCES users(id),
      author_name TEXT NOT NULL,
      author_role TEXT NOT NULL,
      visibility TEXT NOT NULL CHECK (visibility IN ('public', 'internal')),
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_comments_ticket ON ticket_comments (ticket_id, created_at);

    CREATE TABLE IF NOT EXISTS webhook_events (
      id TEXT PRIMARY KEY,
      delivery_id TEXT NOT NULL UNIQUE,
      direction TEXT NOT NULL CHECK (direction IN ('outbound', 'inbound')),
      event_type TEXT NOT NULL,
      ticket_id TEXT REFERENCES tickets(id) ON DELETE SET NULL,
      target_url TEXT,
      signature TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      status_code INTEGER NOT NULL,
      verified INTEGER NOT NULL DEFAULT 1,
      error_message TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_id TEXT,
      actor_email TEXT,
      actor_role TEXT,
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT,
      details_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  const nowIso = new Date().toISOString();
  const insertPolicy = db.prepare(`
    INSERT OR IGNORE INTO sla_policies (
      priority, label, first_response_minutes, resolution_minutes, escalation_after_minutes, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?)
  `);
  insertPolicy.run("urgent", "P1 · Urgent", 15, 240, 120, nowIso);
  insertPolicy.run("high", "P2 · High", 60, 480, 360, nowIso);
  insertPolicy.run("normal", "P3 · Normal", 240, 1440, 1080, nowIso);
  insertPolicy.run("low", "P4 · Low", 480, 4320, 2880, nowIso);
}

function seedDemoData(db: DatabaseSync): void {
  const existingUsers = db.prepare("SELECT COUNT(*) as count FROM users").get() as { count: number };
  if (existingUsers.count > 0) return;

  const now = Date.now();
  const isoAt = (offsetMinutes: number) => new Date(now + offsetMinutes * 60_000).toISOString();

  const adminId = "usr-admin-001";
  const agentId = "usr-editor-001";
  const viewerId = "usr-viewer-001";

  const insertUser = db.prepare(`
    INSERT INTO users (id, email, name, password_hash, role, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  insertUser.run(adminId, "admin@gs-support.local", "Elena Vance (Lead Admin)", hashPassword("AdminPass123!"), "admin", isoAt(-2880));
  insertUser.run(agentId, "agent@gs-support.local", "Marcus Chen (SRE Support)", hashPassword("AgentPass123!"), "editor", isoAt(-2800));
  insertUser.run(viewerId, "viewer@gs-support.local", "Priya Nair (Customer)", hashPassword("ViewerPass123!"), "viewer", isoAt(-2700));

  const insertTicket = db.prepare(`
    INSERT INTO tickets (
      id, ticket_number, subject, description, status, priority, category,
      requester_id, requester_email, assignee_id,
      first_response_due_at, resolution_due_at, first_responded_at, resolved_at,
      escalated_at, escalation_count, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  // Ticket 1: Urgent, past resolution SLA (breached)
  insertTicket.run(
    "tkt-1001",
    "GS-1001",
    "Production SSO SAML handshake returning 502 on EU cluster",
    "Enterprise tenants in eu-central-1 are experiencing intermittent 502 responses on /sso/acs after key rotation.",
    "open",
    "urgent",
    "authentication",
    viewerId,
    "viewer@gs-support.local",
    agentId,
    isoAt(-285),
    isoAt(-60),
    isoAt(-292),
    null,
    isoAt(-30),
    1,
    isoAt(-300),
    isoAt(-30)
  );

  // Ticket 2: High, pending, at-risk
  insertTicket.run(
    "tkt-1002",
    "GS-1002",
    "Webhook delivery latency spike exceeding 12s p95",
    "Outbound webhook workers in queue shard-04 show elevated retry backlog during burst traffic.",
    "pending",
    "high",
    "webhooks",
    viewerId,
    "viewer@gs-support.local",
    agentId,
    isoAt(-380),
    isoAt(35),
    isoAt(-410),
    null,
    null,
    0,
    isoAt(-445),
    isoAt(-120)
  );

  // Ticket 3: Normal, open, healthy
  insertTicket.run(
    "tkt-1003",
    "GS-1003",
    "Request to increase MinIO attachment quota for workspace exports",
    "Customer finance team needs 25 GB bucket quota for quarterly compliance archive exports.",
    "open",
    "normal",
    "storage",
    viewerId,
    "viewer@gs-support.local",
    null,
    isoAt(180),
    isoAt(1380),
    null,
    null,
    null,
    0,
    isoAt(-60),
    isoAt(-60)
  );

  // Ticket 4: Low, resolved, SLA met
  insertTicket.run(
    "tkt-1004",
    "GS-1004",
    "Clarify CSV export timezone format in SLA audit reports",
    "Audit report exports use UTC ISO-8601 timestamps; customer requested documentation confirmation.",
    "resolved",
    "low",
    "reporting",
    viewerId,
    "viewer@gs-support.local",
    agentId,
    isoAt(-1000),
    isoAt(2800),
    isoAt(-1420),
    isoAt(-1200),
    null,
    0,
    isoAt(-1500),
    isoAt(-1200)
  );

  const insertComment = db.prepare(`
    INSERT INTO ticket_comments (id, ticket_id, author_id, author_name, author_role, visibility, body, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertComment.run(
    "cmt-1",
    "tkt-1001",
    agentId,
    "Marcus Chen (SRE Support)",
    "editor",
    "public",
    "We have isolated the SAML IdP metadata cache mismatch on ingress-eu-02 and are rolling a hotfix.",
    isoAt(-292)
  );
  insertComment.run(
    "cmt-2",
    "tkt-1001",
    agentId,
    "Marcus Chen (SRE Support)",
    "editor",
    "internal",
    "Internal SRE note: Redis cluster failover triggered stale cert cache; escalation dispatched to on-call lead.",
    isoAt(-180)
  );
  insertComment.run(
    "cmt-3",
    "tkt-1002",
    agentId,
    "Marcus Chen (SRE Support)",
    "editor",
    "public",
    "Waiting on customer confirmation of endpoint timeout increase from 5s to 15s.",
    isoAt(-120)
  );

  db.prepare(`
    INSERT INTO audit_logs (id, actor_id, actor_email, actor_role, action, resource_type, resource_id, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    "aud-seed-1",
    adminId,
    "admin@gs-support.local",
    "admin",
    "sla.workspace_initialized",
    "system",
    "gs-support-desk",
    JSON.stringify({ policies: 4, seededTickets: 4 }),
    isoAt(-2880)
  );
}

function mapTicketRow(row: SqlTicketRow, userMap: Map<string, { id: string; name: string; email: string; role: Role }>) {
  const assignee = row.assignee_id ? userMap.get(row.assignee_id) ?? null : null;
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
    assigneeName: assignee?.name ?? null,
    firstResponseDueAt: row.first_response_due_at,
    resolutionDueAt: row.resolution_due_at,
    firstRespondedAt: row.first_responded_at,
    resolvedAt: row.resolved_at,
    escalatedAt: row.escalated_at,
    escalationCount: row.escalation_count,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    slaHealth: evaluateSlaHealth({
      status: row.status,
      firstResponseDueAt: row.first_response_due_at,
      resolutionDueAt: row.resolution_due_at,
      firstRespondedAt: row.first_responded_at,
      resolvedAt: row.resolved_at
    })
  };
}

function sendJson(res: http.ServerResponse, statusCode: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY",
    "referrer-policy": "strict-origin-when-cross-origin"
  });
  res.end(body);
}

async function readRawBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new HttpError(413, "Request body too large", "PAYLOAD_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function parseJsonBody(raw: string): unknown {
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Malformed JSON payload", "INVALID_JSON");
  }
}

function bumpPriorityLevel(priority: TicketPriority): TicketPriority {
  const order: TicketPriority[] = ["low", "normal", "high", "urgent"];
  const idx = order.indexOf(priority);
  if (idx === -1 || idx === order.length - 1) return "urgent";
  return order[idx + 1] ?? "urgent";
}

function serveStaticAsset(reqPath: string, res: http.ServerResponse): boolean {
  if (!fs.existsSync(DIST_DIR)) return false;
  const decodedPath = decodeURIComponent(reqPath.split("?")[0] || "/");
  const normalized = decodedPath === "/" ? "index.html" : decodedPath.replace(/^\/+/, "");
  const resolved = path.resolve(DIST_DIR, normalized);

  // Strict path traversal containment check
  if (resolved !== DIST_DIR && !resolved.startsWith(DIST_DIR + path.sep)) {
    sendJson(res, 403, { error: "Forbidden path" });
    return true;
  }

  let filePath = resolved;
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(DIST_DIR, "index.html");
  }
  if (!fs.existsSync(filePath)) return false;

  const ext = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  const content = fs.readFileSync(filePath);
  res.writeHead(200, {
    "content-type": contentType,
    "content-length": content.length,
    "x-content-type-options": "nosniff",
    "x-frame-options": "DENY"
  });
  res.end(content);
  return true;
}

export function createAppServer(options: AppServerOptions = {}): AppServerInstance {
  const dbPath = options.dbPath ?? process.env.SQLITE_DB_PATH ?? path.join(PROJECT_ROOT, "data", "gs_support_desk.sqlite");
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  initSchema(db);

  const shouldSeed = options.seedDemo ?? process.env.SEED_DEMO_DATA !== "false";
  if (shouldSeed) {
    seedDemoData(db);
  }

  const jwtSecret = options.jwtSecret ?? getJwtSecret();
  const webhookSecret = options.webhookSecret ?? getWebhookSecret();

  const writeAudit = (
    actor: Pick<AuthTokenPayload, "sub" | "email" | "role"> | null,
    action: string,
    resourceType: string,
    resourceId: string | null,
    details: Record<string, unknown>
  ) => {
    db.prepare(`
      INSERT INTO audit_logs (id, actor_id, actor_email, actor_role, action, resource_type, resource_id, details_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      actor?.sub ?? null,
      actor?.email ?? null,
      actor?.role ?? null,
      action,
      resourceType,
      resourceId,
      JSON.stringify(details),
      new Date().toISOString()
    );
  };

  const requireAuth = (req: http.IncomingMessage, allowedRoles?: readonly Role[]): AuthTokenPayload => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      throw new HttpError(401, "Missing Bearer authorization token", "UNAUTHENTICATED");
    }
    const token = authHeader.slice("Bearer ".length).trim();
    const claims = verifyJwt(token, jwtSecret);
    if (!claims) {
      throw new HttpError(401, "Invalid or expired session token", "UNAUTHENTICATED");
    }
    // Check current user record in DB so role updates take effect immediately
    const userRow = db.prepare("SELECT id, email, name, role FROM users WHERE id = ?").get(claims.sub) as
      | Pick<SqlUserRow, "id" | "email" | "name" | "role">
      | undefined;
    const effectiveRole = userRow?.role ?? claims.role;
    if (allowedRoles && !hasRole(effectiveRole, allowedRoles)) {
      throw new HttpError(403, `Forbidden: requires role ${allowedRoles.join(" or ")}`, "FORBIDDEN");
    }
    return {
      ...claims,
      role: effectiveRole,
      name: userRow?.name ?? claims.name,
      email: userRow?.email ?? claims.email
    };
  };

  const getUserMap = () => {
    const rows = db.prepare("SELECT id, name, email, role FROM users").all() as Array<{
      id: string;
      name: string;
      email: string;
      role: Role;
    }>;
    return new Map(rows.map((u) => [u.id, u]));
  };

  const dispatchOutboundEscalation = async (params: {
    ticket: SqlTicketRow;
    reason: string;
    triggeredBy: string;
    targetUrl?: string;
  }) => {
    const deliveryId = crypto.randomUUID();
    const nowIso = new Date().toISOString();
    const payloadObj = {
      event: "sla.escalate",
      deliveryId,
      ticketId: params.ticket.id,
      ticketNumber: params.ticket.ticket_number,
      priority: params.ticket.priority,
      reason: params.reason,
      triggeredBy: params.triggeredBy,
      occurredAt: nowIso
    };
    const rawBody = JSON.stringify(payloadObj);
    const { signature } = signWebhookPayload(rawBody, Math.floor(Date.now() / 1000), webhookSecret);
    const targetUrl = params.targetUrl || process.env.ESCALATION_WEBHOOK_URL || "internal://escalation-sink";

    let statusCode = 202;
    let verified = 1;
    let errorMessage: string | null = null;

    if (targetUrl.startsWith("http://") || targetUrl.startsWith("https://")) {
      try {
        const res = await fetch(targetUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-gs-signature": signature,
            "x-gs-timestamp": String(Math.floor(Date.now() / 1000)),
            "x-gs-delivery-id": deliveryId
          },
          body: rawBody
        });
        statusCode = res.status;
        verified = res.ok ? 1 : 0;
      } catch (err) {
        statusCode = 502;
        verified = 0;
        errorMessage = err instanceof Error ? err.message : "Webhook delivery error";
      }
    }

    db.prepare(`
      INSERT INTO webhook_events (
        id, delivery_id, direction, event_type, ticket_id, target_url,
        signature, payload_json, status_code, verified, error_message, created_at
      ) VALUES (?, ?, 'outbound', 'sla.escalate', ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      deliveryId,
      params.ticket.id,
      targetUrl,
      signature,
      rawBody,
      statusCode,
      verified,
      errorMessage,
      nowIso
    );

    return { deliveryId, signature, targetUrl, statusCode, occurredAt: nowIso };
  };

  const server = http.createServer(async (req, res) => {
    const method = req.method || "GET";
    const reqUrl = new URL(req.url || "/", "http://localhost");
    const pathname = reqUrl.pathname;

    // Basic CORS headers for local dev Vite proxy or direct clients
    res.setHeader("access-control-allow-origin", "*");
    res.setHeader("access-control-allow-methods", "GET,POST,PATCH,DELETE,OPTIONS");
    res.setHeader("access-control-allow-headers", "content-type,authorization,x-gs-signature,x-gs-timestamp,x-gs-delivery-id");

    if (method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      if (!pathname.startsWith("/api/")) {
        if (serveStaticAsset(pathname, res)) return;
        sendJson(res, 404, { error: "Not found" });
        return;
      }

      // 1. Health Check
      if (method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, {
          status: "ok",
          service: "gs-support-desk",
          name: "GS Support Desk & SLA Ticketing",
          database: dbPath === ":memory:" ? "sqlite-memory" : "sqlite",
          timestamp: new Date().toISOString()
        });
        return;
      }

      // 2. Auth: Register (always creates viewer)
      if (method === "POST" && pathname === "/api/auth/register") {
        const body = parseJsonBody(await readRawBody(req));
        const parsed = RegisterInputSchema.safeParse(body);
        if (!parsed.success) {
          throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid registration input");
        }
        const email = parsed.data.email.toLowerCase();
        const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
        if (existing) {
          throw new HttpError(409, "An account with this email already exists", "CONFLICT");
        }
        const id = crypto.randomUUID();
        const role: Role = "viewer"; // Fail-closed: public signup never self-assigns privileged roles
        const createdAt = new Date().toISOString();
        const passwordHash = hashPassword(parsed.data.password);
        db.prepare(`
          INSERT INTO users (id, email, name, password_hash, role, created_at)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(id, email, parsed.data.name, passwordHash, role, createdAt);

        const token = signJwt({ sub: id, email, name: parsed.data.name, role }, undefined, jwtSecret);
        writeAudit({ sub: id, email, role }, "auth.register", "user", id, { role });
        sendJson(res, 201, {
          token,
          user: { id, email, name: parsed.data.name, role, createdAt }
        });
        return;
      }

      // 3. Auth: Login
      if (method === "POST" && pathname === "/api/auth/login") {
        const body = parseJsonBody(await readRawBody(req));
        const parsed = LoginInputSchema.safeParse(body);
        if (!parsed.success) {
          throw new HttpError(400, "Valid email and password are required");
        }
        const email = parsed.data.email.toLowerCase();
        const user = db.prepare("SELECT * FROM users WHERE email = ?").get(email) as SqlUserRow | undefined;
        if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
          throw new HttpError(401, "Invalid email or password", "UNAUTHENTICATED");
        }
        const token = signJwt({ sub: user.id, email: user.email, name: user.name, role: user.role }, undefined, jwtSecret);
        writeAudit({ sub: user.id, email: user.email, role: user.role }, "auth.login", "user", user.id, {});
        sendJson(res, 200, {
          token,
          user: {
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
            createdAt: user.created_at
          }
        });
        return;
      }

      // 4. Auth: Me
      if (method === "GET" && pathname === "/api/auth/me") {
        const actor = requireAuth(req);
        sendJson(res, 200, {
          user: { id: actor.sub, email: actor.email, name: actor.name, role: actor.role }
        });
        return;
      }

      // 5. Auth: List users
      if (method === "GET" && pathname === "/api/auth/users") {
        requireAuth(req, ["admin", "editor", "viewer"]);
        const users = db
          .prepare("SELECT id, email, name, role, created_at FROM users ORDER BY created_at ASC")
          .all() as Array<Omit<SqlUserRow, "password_hash">>;
        sendJson(res, 200, {
          users: users.map((u) => ({
            id: u.id,
            email: u.email,
            name: u.name,
            role: u.role,
            createdAt: u.created_at
          }))
        });
        return;
      }

      // 6. Auth: Update user role (Admin only)
      const userRoleMatch = pathname.match(/^\/api\/auth\/users\/([^/]+)\/role$/);
      if (method === "PATCH" && userRoleMatch) {
        const actor = requireAuth(req, ["admin"]);
        const targetId = decodeURIComponent(userRoleMatch[1]!);
        const body = parseJsonBody(await readRawBody(req));
        const parsed = UpdateRoleInputSchema.safeParse(body);
        if (!parsed.success) {
          throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid role payload");
        }
        const existing = db.prepare("SELECT * FROM users WHERE id = ?").get(targetId) as SqlUserRow | undefined;
        if (!existing) {
          throw new HttpError(404, "User not found", "NOT_FOUND");
        }
        db.prepare("UPDATE users SET role = ? WHERE id = ?").run(parsed.data.role, targetId);
        writeAudit(actor, "auth.role_updated", "user", targetId, {
          fromRole: existing.role,
          toRole: parsed.data.role
        });
        sendJson(res, 200, {
          user: {
            id: existing.id,
            email: existing.email,
            name: existing.name,
            role: parsed.data.role,
            createdAt: existing.created_at
          }
        });
        return;
      }

      // 7. Tickets: List
      if (method === "GET" && pathname === "/api/tickets") {
        requireAuth(req, ["admin", "editor", "viewer"]);
        const statusFilter = reqUrl.searchParams.get("status");
        const priorityFilter = reqUrl.searchParams.get("priority");
        const searchFilter = reqUrl.searchParams.get("search")?.toLowerCase().trim() || "";
        const slaStateFilter = reqUrl.searchParams.get("slaState");

        const rows = db.prepare("SELECT * FROM tickets ORDER BY created_at DESC").all() as unknown as SqlTicketRow[];
        const userMap = getUserMap();
        const allMapped = rows.map((r) => mapTicketRow(r, userMap));

        const summary = {
          total: allMapped.length,
          open: allMapped.filter((t) => t.status === "open").length,
          pending: allMapped.filter((t) => t.status === "pending").length,
          resolved: allMapped.filter((t) => t.status === "resolved").length,
          closed: allMapped.filter((t) => t.status === "closed").length,
          breached: allMapped.filter((t) => t.slaHealth.overallState === "breached").length,
          atRisk: allMapped.filter((t) => t.slaHealth.overallState === "at_risk").length
        };

        const filtered = allMapped.filter((t) => {
          if (statusFilter && statusFilter !== "all" && t.status !== statusFilter) return false;
          if (priorityFilter && priorityFilter !== "all" && t.priority !== priorityFilter) return false;
          if (slaStateFilter && slaStateFilter !== "all" && t.slaHealth.overallState !== slaStateFilter) return false;
          if (searchFilter) {
            const matches =
              t.subject.toLowerCase().includes(searchFilter) ||
              t.ticketNumber.toLowerCase().includes(searchFilter) ||
              t.description.toLowerCase().includes(searchFilter) ||
              t.requesterEmail.toLowerCase().includes(searchFilter);
            if (!matches) return false;
          }
          return true;
        });

        sendJson(res, 200, { tickets: filtered, total: filtered.length, summary });
        return;
      }

      // 8. Tickets: Create
      if (method === "POST" && pathname === "/api/tickets") {
        const actor = requireAuth(req, ["admin", "editor", "viewer"]);
        const body = parseJsonBody(await readRawBody(req));
        const parsed = CreateTicketInputSchema.safeParse(body);
        if (!parsed.success) {
          throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid ticket payload");
        }

        const policy = db
          .prepare("SELECT first_response_minutes, resolution_minutes FROM sla_policies WHERE priority = ?")
          .get(parsed.data.priority) as Pick<SqlPolicyRow, "first_response_minutes" | "resolution_minutes"> | undefined;
        if (!policy) {
          throw new HttpError(400, "Unknown SLA priority");
        }

        if (parsed.data.assigneeId) {
          const assigneeExists = db.prepare("SELECT id FROM users WHERE id = ?").get(parsed.data.assigneeId);
          if (!assigneeExists) {
            throw new HttpError(400, "Assignee user does not exist");
          }
        }

        const nowIso = new Date().toISOString();
        const { firstResponseDueAt, resolutionDueAt } = computeSlaDueDates(
          nowIso,
          policy.first_response_minutes,
          policy.resolution_minutes
        );
        const id = crypto.randomUUID();
        const seqRow = db.prepare("SELECT COUNT(*) as count FROM tickets").get() as { count: number };
        const ticketNumber = `GS-${1001 + seqRow.count + Math.floor(Math.random() * 90)}`;

        db.prepare(`
          INSERT INTO tickets (
            id, ticket_number, subject, description, status, priority, category,
            requester_id, requester_email, assignee_id,
            first_response_due_at, resolution_due_at, created_at, updated_at
          ) VALUES (?, ?, ?, ?, 'open', ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          id,
          ticketNumber,
          parsed.data.subject,
          parsed.data.description,
          parsed.data.priority,
          parsed.data.category,
          actor.sub,
          actor.email,
          parsed.data.assigneeId ?? null,
          firstResponseDueAt,
          resolutionDueAt,
          nowIso,
          nowIso
        );

        const createdRow = db.prepare("SELECT * FROM tickets WHERE id = ?").get(id) as unknown as SqlTicketRow;
        writeAudit(actor, "ticket.created", "ticket", id, {
          ticketNumber,
          priority: parsed.data.priority
        });
        sendJson(res, 201, { ticket: mapTicketRow(createdRow, getUserMap()) });
        return;
      }

      // 9. Tickets: Single detail / update / delete
      const ticketMatch = pathname.match(/^\/api\/tickets\/([^/]+)$/);
      if (ticketMatch) {
        const ticketId = decodeURIComponent(ticketMatch[1]!);

        if (method === "GET") {
          const actor = requireAuth(req, ["admin", "editor", "viewer"]);
          const row = db.prepare("SELECT * FROM tickets WHERE id = ?").get(ticketId) as unknown as SqlTicketRow | undefined;
          if (!row) {
            throw new HttpError(404, "Ticket not found", "NOT_FOUND");
          }
          const comments = db
            .prepare("SELECT * FROM ticket_comments WHERE ticket_id = ? ORDER BY created_at ASC")
            .all(ticketId) as unknown as SqlCommentRow[];
          const visibleComments =
            actor.role === "viewer" ? comments.filter((c) => c.visibility === "public") : comments;

          sendJson(res, 200, {
            ticket: mapTicketRow(row, getUserMap()),
            comments: visibleComments.map((c) => ({
              id: c.id,
              ticketId: c.ticket_id,
              authorId: c.author_id,
              authorName: c.author_name,
              authorRole: c.author_role,
              visibility: c.visibility,
              body: c.body,
              createdAt: c.created_at
            }))
          });
          return;
        }

        if (method === "PATCH") {
          const actor = requireAuth(req, ["admin", "editor"]);
          const existing = db.prepare("SELECT * FROM tickets WHERE id = ?").get(ticketId) as unknown as
            | SqlTicketRow
            | undefined;
          if (!existing) {
            throw new HttpError(404, "Ticket not found", "NOT_FOUND");
          }
          const body = parseJsonBody(await readRawBody(req));
          const parsed = UpdateTicketInputSchema.safeParse(body);
          if (!parsed.success) {
            throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid ticket update payload");
          }

          const nextStatus = parsed.data.status ?? existing.status;
          if (!isValidStatusTransition(existing.status, nextStatus)) {
            throw new HttpError(400, `Invalid status transition from '${existing.status}' to '${nextStatus}'`);
          }

          const nextPriority = parsed.data.priority ?? existing.priority;
          let firstResponseDueAt = existing.first_response_due_at;
          let resolutionDueAt = existing.resolution_due_at;
          if (nextPriority !== existing.priority) {
            const policy = db
              .prepare("SELECT first_response_minutes, resolution_minutes FROM sla_policies WHERE priority = ?")
              .get(nextPriority) as Pick<SqlPolicyRow, "first_response_minutes" | "resolution_minutes"> | undefined;
            if (policy) {
              const recalculated = computeSlaDueDates(
                existing.created_at,
                policy.first_response_minutes,
                policy.resolution_minutes
              );
              firstResponseDueAt = recalculated.firstResponseDueAt;
              resolutionDueAt = recalculated.resolutionDueAt;
            }
          }

          const nextAssignee =
            parsed.data.assigneeId === undefined ? existing.assignee_id : parsed.data.assigneeId;
          if (nextAssignee) {
            const assigneeExists = db.prepare("SELECT id FROM users WHERE id = ?").get(nextAssignee);
            if (!assigneeExists) {
              throw new HttpError(400, "Assignee user does not exist");
            }
          }

          const nowIso = new Date().toISOString();
          const resolvedAt =
            nextStatus === "resolved"
              ? existing.resolved_at ?? nowIso
              : nextStatus === "open"
                ? null
                : existing.resolved_at;

          db.prepare(`
            UPDATE tickets SET
              subject = ?, description = ?, status = ?, priority = ?, category = ?,
              assignee_id = ?, first_response_due_at = ?, resolution_due_at = ?,
              resolved_at = ?, updated_at = ?
            WHERE id = ?
          `).run(
            parsed.data.subject ?? existing.subject,
            parsed.data.description ?? existing.description,
            nextStatus,
            nextPriority,
            parsed.data.category ?? existing.category,
            nextAssignee,
            firstResponseDueAt,
            resolutionDueAt,
            resolvedAt,
            nowIso,
            ticketId
          );

          const updated = db.prepare("SELECT * FROM tickets WHERE id = ?").get(ticketId) as unknown as SqlTicketRow;
          writeAudit(actor, "ticket.updated", "ticket", ticketId, {
            fromStatus: existing.status,
            toStatus: nextStatus,
            fromPriority: existing.priority,
            toPriority: nextPriority
          });
          sendJson(res, 200, { ticket: mapTicketRow(updated, getUserMap()) });
          return;
        }

        if (method === "DELETE") {
          const actor = requireAuth(req, ["admin"]);
          const existing = db.prepare("SELECT * FROM tickets WHERE id = ?").get(ticketId) as unknown as
            | SqlTicketRow
            | undefined;
          if (!existing) {
            throw new HttpError(404, "Ticket not found", "NOT_FOUND");
          }
          db.prepare("DELETE FROM tickets WHERE id = ?").run(ticketId);
          writeAudit(actor, "ticket.deleted", "ticket", ticketId, { ticketNumber: existing.ticket_number });
          sendJson(res, 200, { deleted: true, id: ticketId });
          return;
        }
      }

      // 10. Ticket Comments
      const commentMatch = pathname.match(/^\/api\/tickets\/([^/]+)\/comments$/);
      if (commentMatch) {
        const ticketId = decodeURIComponent(commentMatch[1]!);
        const ticket = db.prepare("SELECT * FROM tickets WHERE id = ?").get(ticketId) as unknown as
          | SqlTicketRow
          | undefined;
        if (!ticket) {
          throw new HttpError(404, "Ticket not found", "NOT_FOUND");
        }

        if (method === "GET") {
          const actor = requireAuth(req, ["admin", "editor", "viewer"]);
          const comments = db
            .prepare("SELECT * FROM ticket_comments WHERE ticket_id = ? ORDER BY created_at ASC")
            .all(ticketId) as unknown as SqlCommentRow[];
          const visible = actor.role === "viewer" ? comments.filter((c) => c.visibility === "public") : comments;
          sendJson(res, 200, {
            comments: visible.map((c) => ({
              id: c.id,
              ticketId: c.ticket_id,
              authorId: c.author_id,
              authorName: c.author_name,
              authorRole: c.author_role,
              visibility: c.visibility,
              body: c.body,
              createdAt: c.created_at
            }))
          });
          return;
        }

        if (method === "POST") {
          const actor = requireAuth(req, ["admin", "editor", "viewer"]);
          const body = parseJsonBody(await readRawBody(req));
          const parsed = CreateCommentInputSchema.safeParse(body);
          if (!parsed.success) {
            throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid comment payload");
          }
          if (parsed.data.visibility === "internal" && actor.role === "viewer") {
            throw new HttpError(403, "Viewers cannot post internal notes", "FORBIDDEN");
          }

          const id = crypto.randomUUID();
          const nowIso = new Date().toISOString();
          db.prepare(`
            INSERT INTO ticket_comments (id, ticket_id, author_id, author_name, author_role, visibility, body, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `).run(id, ticketId, actor.sub, actor.name, actor.role, parsed.data.visibility, parsed.data.body, nowIso);

          if (parsed.data.visibility === "public" && actor.role !== "viewer" && !ticket.first_responded_at) {
            db.prepare("UPDATE tickets SET first_responded_at = ?, updated_at = ? WHERE id = ?").run(
              nowIso,
              nowIso,
              ticketId
            );
          }

          writeAudit(actor, "ticket.comment_added", "ticket", ticketId, {
            commentId: id,
            visibility: parsed.data.visibility
          });
          sendJson(res, 201, {
            comment: {
              id,
              ticketId,
              authorId: actor.sub,
              authorName: actor.name,
              authorRole: actor.role,
              visibility: parsed.data.visibility,
              body: parsed.data.body,
              createdAt: nowIso
            }
          });
          return;
        }
      }

      // 11. Ticket Escalation Trigger (Outbound HMAC Webhook)
      const escalateMatch = pathname.match(/^\/api\/tickets\/([^/]+)\/escalate$/);
      if (method === "POST" && escalateMatch) {
        const actor = requireAuth(req, ["admin", "editor"]);
        const ticketId = decodeURIComponent(escalateMatch[1]!);
        const ticket = db.prepare("SELECT * FROM tickets WHERE id = ?").get(ticketId) as unknown as
          | SqlTicketRow
          | undefined;
        if (!ticket) {
          throw new HttpError(404, "Ticket not found", "NOT_FOUND");
        }
        const body = parseJsonBody(await readRawBody(req));
        const parsed = EscalateTicketInputSchema.safeParse(body);
        if (!parsed.success) {
          throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid escalation payload");
        }

        const nowIso = new Date().toISOString();
        db.prepare(`
          UPDATE tickets SET escalated_at = ?, escalation_count = escalation_count + 1, updated_at = ?
          WHERE id = ?
        `).run(nowIso, nowIso, ticketId);

        const delivery = await dispatchOutboundEscalation({
          ticket,
          reason: parsed.data.reason,
          triggeredBy: actor.email,
          targetUrl: parsed.data.targetUrl
        });

        writeAudit(actor, "ticket.escalated", "ticket", ticketId, {
          deliveryId: delivery.deliveryId,
          reason: parsed.data.reason
        });

        const updatedTicket = db.prepare("SELECT * FROM tickets WHERE id = ?").get(ticketId) as unknown as SqlTicketRow;
        sendJson(res, 202, {
          escalated: true,
          delivery,
          ticket: mapTicketRow(updatedTicket, getUserMap())
        });
        return;
      }

      // 12. SLA Policies: List & Update
      if (method === "GET" && pathname === "/api/sla-policies") {
        requireAuth(req, ["admin", "editor", "viewer"]);
        const rows = db
          .prepare("SELECT * FROM sla_policies ORDER BY first_response_minutes ASC")
          .all() as unknown as SqlPolicyRow[];
        sendJson(res, 200, {
          policies: rows.map((p) => ({
            priority: p.priority,
            label: p.label,
            firstResponseMinutes: p.first_response_minutes,
            resolutionMinutes: p.resolution_minutes,
            escalationAfterMinutes: p.escalation_after_minutes,
            updatedAt: p.updated_at
          }))
        });
        return;
      }

      const policyMatch = pathname.match(/^\/api\/sla-policies\/([^/]+)$/);
      if (method === "PATCH" && policyMatch) {
        const actor = requireAuth(req, ["admin"]);
        const priority = decodeURIComponent(policyMatch[1]!) as TicketPriority;
        const existing = db.prepare("SELECT * FROM sla_policies WHERE priority = ?").get(priority) as unknown as
          | SqlPolicyRow
          | undefined;
        if (!existing) {
          throw new HttpError(404, "SLA policy not found", "NOT_FOUND");
        }
        const body = parseJsonBody(await readRawBody(req));
        const parsed = UpdateSlaPolicyInputSchema.safeParse(body);
        if (!parsed.success) {
          throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid SLA policy payload");
        }
        const nowIso = new Date().toISOString();
        db.prepare(`
          UPDATE sla_policies SET
            label = ?, first_response_minutes = ?, resolution_minutes = ?, escalation_after_minutes = ?, updated_at = ?
          WHERE priority = ?
        `).run(
          parsed.data.label ?? existing.label,
          parsed.data.firstResponseMinutes ?? existing.first_response_minutes,
          parsed.data.resolutionMinutes ?? existing.resolution_minutes,
          parsed.data.escalationAfterMinutes ?? existing.escalation_after_minutes,
          nowIso,
          priority
        );
        const updated = db.prepare("SELECT * FROM sla_policies WHERE priority = ?").get(priority) as unknown as SqlPolicyRow;
        writeAudit(actor, "sla_policy.updated", "sla_policy", priority, {
          firstResponseMinutes: updated.first_response_minutes,
          resolutionMinutes: updated.resolution_minutes
        });
        sendJson(res, 200, {
          policy: {
            priority: updated.priority,
            label: updated.label,
            firstResponseMinutes: updated.first_response_minutes,
            resolutionMinutes: updated.resolution_minutes,
            escalationAfterMinutes: updated.escalation_after_minutes,
            updatedAt: updated.updated_at
          }
        });
        return;
      }

      // 13. SLA Breach Scan
      if (method === "POST" && pathname === "/api/sla/scan") {
        const actor = requireAuth(req, ["admin", "editor"]);
        const nowIso = new Date().toISOString();
        const overdue = db
          .prepare(`
            SELECT * FROM tickets
            WHERE status IN ('open', 'pending')
              AND resolution_due_at < ?
              AND escalated_at IS NULL
          `)
          .all(nowIso) as unknown as SqlTicketRow[];

        const escalatedTicketIds: string[] = [];
        for (const ticket of overdue) {
          db.prepare(`
            UPDATE tickets SET escalated_at = ?, escalation_count = escalation_count + 1, updated_at = ?
            WHERE id = ?
          `).run(nowIso, nowIso, ticket.id);
          await dispatchOutboundEscalation({
            ticket,
            reason: "Automated SLA resolution breach threshold exceeded",
            triggeredBy: actor.email
          });
          escalatedTicketIds.push(ticket.id);
        }

        writeAudit(actor, "sla.scan_executed", "sla", "scan", {
          escalatedCount: escalatedTicketIds.length,
          escalatedTicketIds
        });
        sendJson(res, 200, {
          scannedAt: nowIso,
          escalatedCount: escalatedTicketIds.length,
          escalatedTicketIds
        });
        return;
      }

      // 14. Inbound HMAC-SHA256 Escalation Webhook
      if (method === "POST" && pathname === "/api/webhooks/escalation") {
        const rawBody = await readRawBody(req);
        const signatureHeader = req.headers["x-gs-signature"] as string | undefined;
        const timestampHeader = req.headers["x-gs-timestamp"] as string | undefined;
        const deliveryIdHeader = (req.headers["x-gs-delivery-id"] as string | undefined) || crypto.randomUUID();

        const verification = verifyWebhookSignature({
          rawBody,
          signatureHeader,
          timestampHeader,
          secret: webhookSecret
        });

        if (!verification.valid) {
          throw new HttpError(401, verification.reason ?? "Invalid HMAC-SHA256 webhook signature", "INVALID_SIGNATURE");
        }

        const parsedBody = parseJsonBody(rawBody);
        const parsed = InboundEscalationWebhookSchema.safeParse(parsedBody);
        if (!parsed.success) {
          throw new HttpError(400, parsed.error.issues[0]?.message ?? "Invalid webhook payload");
        }

        const existingDelivery = db
          .prepare("SELECT id FROM webhook_events WHERE delivery_id = ?")
          .get(deliveryIdHeader) as { id: string } | undefined;
        if (existingDelivery) {
          sendJson(res, 202, {
            accepted: true,
            duplicate: true,
            deliveryId: deliveryIdHeader
          });
          return;
        }

        const ticket = db
          .prepare("SELECT * FROM tickets WHERE id = ? OR ticket_number = ?")
          .get(parsed.data.ticketId, parsed.data.ticketId) as unknown as SqlTicketRow | undefined;
        if (!ticket) {
          throw new HttpError(404, "Target ticket not found", "NOT_FOUND");
        }

        const nowIso = new Date().toISOString();
        const shouldBump = parsed.data.event === "ticket.priority_bump" || parsed.data.bumpPriority === true;
        const nextPriority = shouldBump ? bumpPriorityLevel(ticket.priority) : ticket.priority;

        db.prepare(`
          UPDATE tickets SET
            priority = ?, escalated_at = ?, escalation_count = escalation_count + 1, updated_at = ?
          WHERE id = ?
        `).run(nextPriority, nowIso, nowIso, ticket.id);

        db.prepare(`
          INSERT INTO webhook_events (
            id, delivery_id, direction, event_type, ticket_id, target_url,
            signature, payload_json, status_code, verified, created_at
          ) VALUES (?, ?, 'inbound', ?, ?, '/api/webhooks/escalation', ?, ?, 202, 1, ?)
        `).run(
          crypto.randomUUID(),
          deliveryIdHeader,
          parsed.data.event,
          ticket.id,
          signatureHeader!,
          rawBody,
          nowIso
        );

        writeAudit(null, "webhook.escalation_received", "ticket", ticket.id, {
          deliveryId: deliveryIdHeader,
          event: parsed.data.event,
          nextPriority,
          escalatedBy: parsed.data.escalatedBy ?? "external-webhook"
        });

        const updatedTicket = db.prepare("SELECT * FROM tickets WHERE id = ?").get(ticket.id) as unknown as SqlTicketRow;
        sendJson(res, 202, {
          accepted: true,
          duplicate: false,
          deliveryId: deliveryIdHeader,
          ticket: mapTicketRow(updatedTicket, getUserMap())
        });
        return;
      }

      // 15. Webhook Sign Preview (for authorized Editor/Admin live inspector, never exposes raw secret)
      if (method === "POST" && pathname === "/api/webhooks/sign-preview") {
        requireAuth(req, ["admin", "editor"]);
        const rawBody = await readRawBody(req);
        parseJsonBody(rawBody); // ensure valid JSON
        const signed = signWebhookPayload(rawBody, Math.floor(Date.now() / 1000), webhookSecret);
        sendJson(res, 200, {
          signature: signed.signature,
          timestamp: signed.timestamp,
          deliveryId: crypto.randomUUID()
        });
        return;
      }

      // 16. Webhook Events & Audit Logs
      if (method === "GET" && pathname === "/api/webhooks/events") {
        requireAuth(req, ["admin", "editor"]);
        const rows = db
          .prepare("SELECT * FROM webhook_events ORDER BY created_at DESC LIMIT 50")
          .all() as unknown as SqlWebhookRow[];
        sendJson(res, 200, {
          events: rows.map((w) => ({
            id: w.id,
            deliveryId: w.delivery_id,
            direction: w.direction,
            eventType: w.event_type,
            ticketId: w.ticket_id,
            targetUrl: w.target_url,
            signature: w.signature,
            payloadJson: w.payload_json,
            statusCode: w.status_code,
            verified: Boolean(w.verified),
            errorMessage: w.error_message,
            createdAt: w.created_at
          }))
        });
        return;
      }

      if (method === "GET" && pathname === "/api/audit-logs") {
        requireAuth(req, ["admin", "editor"]);
        const rows = db
          .prepare("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 60")
          .all() as unknown as SqlAuditRow[];
        sendJson(res, 200, {
          logs: rows.map((a) => ({
            id: a.id,
            actorId: a.actor_id,
            actorEmail: a.actor_email,
            actorRole: a.actor_role,
            action: a.action,
            resourceType: a.resource_type,
            resourceId: a.resource_id,
            detailsJson: a.details_json,
            createdAt: a.created_at
          }))
        });
        return;
      }

      sendJson(res, 404, { error: "API route not found" });
    } catch (err) {
      if (err instanceof HttpError) {
        sendJson(res, err.statusCode, { error: err.message, code: err.code });
        return;
      }
      console.error("[gs-support-desk] Unhandled server error:", err);
      sendJson(res, 500, { error: "Internal server error" });
    }
  });

  return {
    server,
    db,
    listen: (port = Number(process.env.PORT || 4109), host = "127.0.0.1") =>
      new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(port, host, () => {
          const addr = server.address();
          const boundPort = typeof addr === "object" && addr ? addr.port : port;
          resolve({ port: boundPort, url: `http://${host}:${boundPort}` });
        });
      }),
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => {
          try {
            db.close();
          } catch {
            // ignore if already closed
          }
          if (err) reject(err);
          else resolve();
        });
      })
  };
}

const isEntryPoint =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isEntryPoint) {
  const port = Number(process.env.PORT || 4109);
  const host = process.env.HOST || "0.0.0.0";
  const app = createAppServer();
  app.listen(port, host).then(({ url }) => {
    console.log(`GS Support Desk & SLA Ticketing server listening at ${url}`);
  });
}
