import crypto from "node:crypto";
import fs from "node:fs";
import http, { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import {
  CreateActivitySchema,
  CreateDealSchema,
  InboundLeadWebhookSchema,
  LoginSchema,
  PIPELINE_STAGES,
  PipelineStage,
  RegisterSchema,
  STAGE_DEFAULT_PROBABILITY,
  UpdateDealSchema,
  UpdateUserRoleSchema
} from "./shared/schemas.js";
import {
  hasRole,
  hashPassword,
  JwtClaims,
  Role,
  signJwt,
  signWebhookPayload,
  verifyJwt,
  verifyPassword,
  verifyWebhookSignature
} from "./shared/security.js";

export interface AppServerOptions {
  dbPath?: string;
  jwtSecret?: string;
  webhookSecret?: string;
  seed?: boolean;
  staticDir?: string;
}

export interface DealRecord {
  id: string;
  title: string;
  company: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  stage: PipelineStage;
  valueCents: number;
  currency: string;
  probability: number;
  source: string;
  notes: string;
  expectedCloseDate: string;
  ownerId: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ActivityRecord {
  id: string;
  dealId: string;
  userId: string | null;
  authorName: string;
  activityType: "note" | "call" | "email" | "meeting" | "stage_change";
  content: string;
  metadata: Record<string, unknown>;
  createdAt: string;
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

function initializeSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')) DEFAULT 'viewer',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS deals (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      company TEXT NOT NULL,
      contact_name TEXT NOT NULL,
      contact_email TEXT NOT NULL,
      contact_phone TEXT NOT NULL DEFAULT '',
      stage TEXT NOT NULL CHECK (stage IN ('new', 'qualified', 'proposal', 'won', 'lost')) DEFAULT 'new',
      value_cents INTEGER NOT NULL CHECK (value_cents >= 0) DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'USD',
      probability INTEGER NOT NULL CHECK (probability >= 0 AND probability <= 100) DEFAULT 15,
      source TEXT NOT NULL DEFAULT 'manual',
      notes TEXT NOT NULL DEFAULT '',
      expected_close_date TEXT NOT NULL DEFAULT '',
      owner_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS deal_activities (
      id TEXT PRIMARY KEY,
      deal_id TEXT NOT NULL REFERENCES deals(id) ON DELETE CASCADE,
      user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      author_name TEXT NOT NULL DEFAULT 'System',
      activity_type TEXT NOT NULL CHECK (activity_type IN ('note', 'call', 'email', 'meeting', 'stage_change')) DEFAULT 'note',
      content TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS webhook_events (
      id TEXT PRIMARY KEY,
      direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')) DEFAULT 'inbound',
      event_type TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'external',
      signature_valid INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK (status IN ('accepted', 'rejected', 'delivered', 'failed')) DEFAULT 'accepted',
      http_status INTEGER NOT NULL DEFAULT 202,
      payload_json TEXT NOT NULL,
      error_message TEXT NOT NULL DEFAULT '',
      deal_id TEXT REFERENCES deals(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      actor_email TEXT NOT NULL DEFAULT 'system',
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL DEFAULT '',
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_deals_stage ON deals(stage);
    CREATE INDEX IF NOT EXISTS idx_deals_updated ON deals(updated_at DESC);
    CREATE INDEX IF NOT EXISTS idx_activities_deal ON deal_activities(deal_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_webhooks_created ON webhook_events(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);
  `);
}

function seedDemoData(db: DatabaseSync): void {
  const userCount = db.prepare("SELECT COUNT(*) as cnt FROM users").get() as { cnt: number };
  if (userCount.cnt > 0) return;

  const now = new Date().toISOString();
  const adminId = crypto.randomUUID();
  const editorId = crypto.randomUUID();
  const viewerId = crypto.randomUUID();

  const insertUser = db.prepare(`
    INSERT INTO users (id, email, full_name, password_hash, role, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  insertUser.run(adminId, "admin@gscrm.local", "Avery Vance (Admin)", hashPassword("Password123!"), "admin", now, now);
  insertUser.run(editorId, "editor@gscrm.local", "Jordan Lee (AE)", hashPassword("Password123!"), "editor", now, now);
  insertUser.run(viewerId, "viewer@gscrm.local", "Morgan Patel (Analyst)", hashPassword("Password123!"), "viewer", now, now);

  const sampleDeals: Array<{
    title: string;
    company: string;
    contactName: string;
    contactEmail: string;
    contactPhone: string;
    stage: PipelineStage;
    valueCents: number;
    probability: number;
    source: string;
    notes: string;
    expectedCloseDate: string;
    ownerId: string;
  }> = [
    {
      title: "Enterprise Analytics Platform Rollout",
      company: "Northstar Logistics",
      contactName: "Elena Rostova",
      contactEmail: "elena@northstar.io",
      contactPhone: "+1-415-555-0142",
      stage: "proposal",
      valueCents: 14500000,
      probability: 75,
      source: "outbound",
      notes: "Security review passed. Legal reviewing MSA redlines.",
      expectedCloseDate: "2026-12-22",
      ownerId: editorId
    },
    {
      title: "Multi-Region CRM Sync License",
      company: "Kestrel FinTech",
      contactName: "Marcus Thorne",
      contactEmail: "m.thorne@kestrelfin.com",
      contactPhone: "+1-212-555-0198",
      stage: "qualified",
      valueCents: 6800000,
      probability: 45,
      source: "inbound-webhook",
      notes: "Technical discovery scheduled with VP of Revenue Ops.",
      expectedCloseDate: "2027-01-15",
      ownerId: editorId
    },
    {
      title: "Global Support Desk Automation",
      company: "Solstice Health Systems",
      contactName: "Dr. Priya Nair",
      contactEmail: "pnair@solsticehealth.org",
      contactPhone: "+1-617-555-0174",
      stage: "new",
      valueCents: 4200000,
      probability: 15,
      source: "website-form",
      notes: "Requested HIPAA compliance documentation and sandbox access.",
      expectedCloseDate: "2027-02-01",
      ownerId: adminId
    },
    {
      title: "Annual Pipeline Intelligence Seat Expansion",
      company: "Vanguard Cloud",
      contactName: "Lucas Chen",
      contactEmail: "lchen@vanguardcloud.dev",
      contactPhone: "+1-206-555-0115",
      stage: "won",
      valueCents: 9200000,
      probability: 100,
      source: "referral",
      notes: "Signed 24-month agreement. Onboarding kicked off.",
      expectedCloseDate: "2026-11-30",
      ownerId: editorId
    },
    {
      title: "EMEA Field Sales Enablement",
      company: "Borealis Retail Group",
      contactName: "Sofia Lindqvist",
      contactEmail: "sofia@borealisretail.eu",
      contactPhone: "+46-8-555-0133",
      stage: "new",
      valueCents: 3150000,
      probability: 20,
      source: "inbound-webhook",
      notes: "Lead captured via partner landing page webhook.",
      expectedCloseDate: "2027-01-28",
      ownerId: adminId
    },
    {
      title: "Legacy Warehouse Connector Migration",
      company: "Ironclad Manufacturing",
      contactName: "Derek Hollis",
      contactEmail: "dhollis@ironcladmfg.com",
      contactPhone: "+1-312-555-0166",
      stage: "lost",
      valueCents: 2800000,
      probability: 0,
      source: "outbound",
      notes: "Deferred until Q3 ERP upgrade completes.",
      expectedCloseDate: "2026-11-18",
      ownerId: editorId
    }
  ];

  const insertDeal = db.prepare(`
    INSERT INTO deals (
      id, title, company, contact_name, contact_email, contact_phone,
      stage, value_cents, currency, probability, source, notes,
      expected_close_date, owner_id, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'USD', ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertActivity = db.prepare(`
    INSERT INTO deal_activities (id, deal_id, user_id, author_name, activity_type, content, metadata_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const deal of sampleDeals) {
    const dealId = crypto.randomUUID();
    insertDeal.run(
      dealId,
      deal.title,
      deal.company,
      deal.contactName,
      deal.contactEmail,
      deal.contactPhone,
      deal.stage,
      deal.valueCents,
      deal.probability,
      deal.source,
      deal.notes,
      deal.expectedCloseDate,
      deal.ownerId,
      adminId,
      now,
      now
    );
    insertActivity.run(
      crypto.randomUUID(),
      dealId,
      adminId,
      "Avery Vance (Admin)",
      "note",
      `Pipeline record initialized in "${deal.stage}" stage (${deal.source}).`,
      "{}",
      now
    );
  }

  db.prepare(`
    INSERT INTO webhook_events (id, direction, event_type, source, signature_valid, status, http_status, payload_json, error_message, created_at)
    VALUES (?, 'inbound', 'lead.capture', 'website-form', 1, 'accepted', 202, ?, '', ?)
  `).run(
    crypto.randomUUID(),
    JSON.stringify({
      company: "Borealis Retail Group",
      contactName: "Sofia Lindqvist",
      contactEmail: "sofia@borealisretail.eu",
      estimatedValueCents: 3150000
    }),
    now
  );

  db.prepare(`
    INSERT INTO audit_logs (id, actor_id, actor_email, action, entity_type, entity_id, details_json, created_at)
    VALUES (?, ?, ?, 'system.seed', 'workspace', 'gs-crm-pipeline', ?, ?)
  `).run(crypto.randomUUID(), adminId, "admin@gscrm.local", JSON.stringify({ seededDeals: sampleDeals.length }), now);
}

function mapDeal(row: Record<string, unknown>): DealRecord {
  return {
    id: String(row.id),
    title: String(row.title),
    company: String(row.company),
    contactName: String(row.contact_name),
    contactEmail: String(row.contact_email),
    contactPhone: String(row.contact_phone ?? ""),
    stage: row.stage as PipelineStage,
    valueCents: Number(row.value_cents),
    currency: String(row.currency ?? "USD"),
    probability: Number(row.probability),
    source: String(row.source ?? "manual"),
    notes: String(row.notes ?? ""),
    expectedCloseDate: String(row.expected_close_date ?? ""),
    ownerId: row.owner_id ? String(row.owner_id) : null,
    createdBy: row.created_by ? String(row.created_by) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

function mapActivity(row: Record<string, unknown>): ActivityRecord {
  let metadata: Record<string, unknown> = {};
  try {
    metadata = JSON.parse(String(row.metadata_json || "{}"));
  } catch {
    metadata = {};
  }
  return {
    id: String(row.id),
    dealId: String(row.deal_id),
    userId: row.user_id ? String(row.user_id) : null,
    authorName: String(row.author_name),
    activityType: row.activity_type as ActivityRecord["activityType"],
    content: String(row.content),
    metadata,
    createdAt: String(row.created_at)
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Cache-Control": "no-store"
  });
  res.end(payload);
}

async function readRawBody(req: IncomingMessage, maxBytes = 1_048_576): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw new Error("PAYLOAD_TOO_LARGE");
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseJsonBody(raw: string): Record<string, unknown> {
  if (!raw.trim()) return {};
  const parsed = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("INVALID_JSON_OBJECT");
  }
  return parsed as Record<string, unknown>;
}

export function createAppServer(options: AppServerOptions = {}) {
  const dbPath = options.dbPath ?? process.env.SQLITE_DB_PATH ?? "./data/gs-crm-pipeline.db";
  const jwtSecret =
    options.jwtSecret ?? process.env.JWT_SECRET ?? "dev-gs-crm-pipeline-jwt-secret-change-me";
  const webhookSecret =
    options.webhookSecret ??
    process.env.WEBHOOK_HMAC_SECRET ??
    "dev-gs-crm-pipeline-webhook-secret-change-me";
  const staticDir = options.staticDir ?? path.resolve(process.cwd(), "dist");

  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  initializeSchema(db);
  if (options.seed) {
    seedDemoData(db);
  }

  function writeAudit(
    actor: { id: string | null; email: string },
    action: string,
    entityType: string,
    entityId: string,
    details: Record<string, unknown>
  ): void {
    db.prepare(`
      INSERT INTO audit_logs (id, actor_id, actor_email, action, entity_type, entity_id, details_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      actor.id,
      actor.email,
      action,
      entityType,
      entityId,
      JSON.stringify(details),
      new Date().toISOString()
    );
  }

  function authenticate(req: IncomingMessage, res: ServerResponse, allowedRoles?: Role[]): JwtClaims | null {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      sendJson(res, 401, { error: "Authentication required" });
      return null;
    }
    const token = authHeader.slice("Bearer ".length).trim();
    const claims = verifyJwt(token, jwtSecret);
    if (!claims) {
      sendJson(res, 401, { error: "Invalid or expired token" });
      return null;
    }
    if (allowedRoles && !hasRole(claims.role, allowedRoles)) {
      sendJson(res, 403, { error: `Forbidden: requires role ${allowedRoles.join(" or ")}` });
      return null;
    }
    return claims;
  }

  function processInboundWebhook(
    rawBody: string,
    signatureHeader: string | undefined,
    timestampHeader: string | undefined
  ): { status: number; body: Record<string, unknown> } {
    const now = new Date().toISOString();
    const validSig = verifyWebhookSignature(rawBody, signatureHeader, webhookSecret, timestampHeader);

    if (!validSig) {
      db.prepare(`
        INSERT INTO webhook_events (id, direction, event_type, source, signature_valid, status, http_status, payload_json, error_message, created_at)
        VALUES (?, 'inbound', 'lead.capture', 'external', 0, 'rejected', 401, ?, 'Invalid or missing HMAC-SHA256 signature', ?)
      `).run(crypto.randomUUID(), rawBody || "{}", now);
      return {
        status: 401,
        body: { error: "Invalid or missing HMAC-SHA256 webhook signature" }
      };
    }

    let json: unknown;
    try {
      json = JSON.parse(rawBody);
    } catch {
      return { status: 400, body: { error: "Malformed JSON payload" } };
    }

    const parsed = InboundLeadWebhookSchema.safeParse(json);
    if (!parsed.success) {
      db.prepare(`
        INSERT INTO webhook_events (id, direction, event_type, source, signature_valid, status, http_status, payload_json, error_message, created_at)
        VALUES (?, 'inbound', 'lead.capture', 'external', 1, 'failed', 400, ?, ?, ?)
      `).run(crypto.randomUUID(), rawBody, parsed.error.issues[0]?.message || "Validation error", now);
      return {
        status: 400,
        body: { error: parsed.error.issues[0]?.message || "Validation error", issues: parsed.error.issues }
      };
    }

    const lead = parsed.data;
    const dealId = crypto.randomUUID();
    const webhookEventId = crypto.randomUUID();
    const title = lead.title || `${lead.company} — Inbound Lead`;

    db.prepare(`
      INSERT INTO deals (
        id, title, company, contact_name, contact_email, contact_phone,
        stage, value_cents, currency, probability, source, notes,
        expected_close_date, owner_id, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'new', ?, 'USD', 15, ?, ?, '', NULL, NULL, ?, ?)
    `).run(
      dealId,
      title,
      lead.company,
      lead.contactName,
      lead.contactEmail,
      lead.contactPhone,
      lead.estimatedValueCents,
      lead.source,
      lead.notes,
      now,
      now
    );

    db.prepare(`
      INSERT INTO deal_activities (id, deal_id, user_id, author_name, activity_type, content, metadata_json, created_at)
      VALUES (?, ?, NULL, 'Webhook Capture', 'note', ?, ?, ?)
    `).run(
      crypto.randomUUID(),
      dealId,
      `Inbound lead captured via verified HMAC webhook (${lead.source}).`,
      JSON.stringify({ webhookEventId }),
      now
    );

    db.prepare(`
      INSERT INTO webhook_events (id, direction, event_type, source, signature_valid, status, http_status, payload_json, error_message, deal_id, created_at)
      VALUES (?, 'inbound', 'lead.capture', ?, 1, 'accepted', 202, ?, '', ?, ?)
    `).run(webhookEventId, lead.source, rawBody, dealId, now);

    writeAudit({ id: null, email: `webhook:${lead.source}` }, "webhook.lead_captured", "deal", dealId, {
      webhookEventId,
      company: lead.company
    });

    const createdDeal = db.prepare("SELECT * FROM deals WHERE id = ?").get(dealId) as Record<string, unknown>;
    return {
      status: 202,
      body: {
        status: "accepted",
        webhookEventId,
        deal: mapDeal(createdDeal)
      }
    };
  }

  const server = http.createServer(async (req, res) => {
    // CORS headers for local dev & integrations
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PATCH, PUT, DELETE, OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, X-Webhook-Signature, X-Webhook-Timestamp"
    );

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
    const pathname = url.pathname;
    const method = (req.method || "GET").toUpperCase();

    try {
      // Health Check
      if (method === "GET" && pathname === "/api/health") {
        const row = db.prepare("SELECT 1 as ok").get() as { ok: number };
        const address = server.address();
        const activePort = typeof address === "object" && address ? address.port : null;
        return sendJson(res, 200, {
          status: "ok",
          service: "gs-crm-pipeline",
          db: row?.ok === 1 ? "sqlite" : "error",
          port: activePort,
          timestamp: new Date().toISOString()
        });
      }

      // Auth: Register
      if (method === "POST" && pathname === "/api/auth/register") {
        const raw = await readRawBody(req);
        const body = parseJsonBody(raw);
        const parsed = RegisterSchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, {
            error: parsed.error.issues[0]?.message || "Invalid registration input",
            issues: parsed.error.issues
          });
        }

        const email = parsed.data.email.toLowerCase();
        const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
        if (existing) {
          return sendJson(res, 409, { error: "An account with this email already exists" });
        }

        // First registered user becomes workspace bootstrap admin; subsequent signups default to viewer
        const countRow = db.prepare("SELECT COUNT(*) as cnt FROM users").get() as { cnt: number };
        const role: Role = countRow.cnt === 0 ? "admin" : "viewer";
        const userId = crypto.randomUUID();
        const now = new Date().toISOString();

        db.prepare(`
          INSERT INTO users (id, email, full_name, password_hash, role, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(userId, email, parsed.data.fullName, hashPassword(parsed.data.password), role, now, now);

        writeAudit({ id: userId, email }, "auth.register", "user", userId, { role });
        const token = signJwt(
          { sub: userId, email, fullName: parsed.data.fullName, role },
          jwtSecret
        );
        return sendJson(res, 201, {
          token,
          user: { id: userId, email, fullName: parsed.data.fullName, role }
        });
      }

      // Auth: Login
      if (method === "POST" && pathname === "/api/auth/login") {
        const raw = await readRawBody(req);
        const body = parseJsonBody(raw);
        const parsed = LoginSchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, {
            error: parsed.error.issues[0]?.message || "Invalid login input",
            issues: parsed.error.issues
          });
        }

        const email = parsed.data.email.toLowerCase();
        const user = db
          .prepare("SELECT id, email, full_name, password_hash, role FROM users WHERE email = ?")
          .get(email) as
          | { id: string; email: string; full_name: string; password_hash: string; role: Role }
          | undefined;

        if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
          return sendJson(res, 401, { error: "Invalid email or password" });
        }

        writeAudit({ id: user.id, email: user.email }, "auth.login", "user", user.id, { role: user.role });
        const token = signJwt(
          { sub: user.id, email: user.email, fullName: user.full_name, role: user.role },
          jwtSecret
        );
        return sendJson(res, 200, {
          token,
          user: { id: user.id, email: user.email, fullName: user.full_name, role: user.role }
        });
      }

      // Auth: Me
      if (method === "GET" && pathname === "/api/auth/me") {
        const claims = authenticate(req, res);
        if (!claims) return;
        const dbUser = db
          .prepare("SELECT id, email, full_name, role, created_at FROM users WHERE id = ?")
          .get(claims.sub) as
          | { id: string; email: string; full_name: string; role: Role; created_at: string }
          | undefined;

        if (!dbUser) {
          return sendJson(res, 401, { error: "User account no longer exists" });
        }
        return sendJson(res, 200, {
          user: {
            id: dbUser.id,
            email: dbUser.email,
            fullName: dbUser.full_name,
            role: dbUser.role,
            createdAt: dbUser.created_at
          }
        });
      }

      // Users Management (Admin only)
      if (method === "GET" && pathname === "/api/users") {
        const claims = authenticate(req, res, ["admin"]);
        if (!claims) return;
        const rows = db
          .prepare("SELECT id, email, full_name, role, created_at FROM users ORDER BY created_at ASC")
          .all() as Array<{
          id: string;
          email: string;
          full_name: string;
          role: Role;
          created_at: string;
        }>;
        return sendJson(res, 200, {
          users: rows.map((u) => ({
            id: u.id,
            email: u.email,
            fullName: u.full_name,
            role: u.role,
            createdAt: u.created_at
          }))
        });
      }

      const userRoleMatch = pathname.match(/^\/api\/users\/([^/]+)\/role$/);
      if (method === "PATCH" && userRoleMatch) {
        const claims = authenticate(req, res, ["admin"]);
        if (!claims) return;
        const targetId = decodeURIComponent(userRoleMatch[1]!);
        const raw = await readRawBody(req);
        const body = parseJsonBody(raw);
        const parsed = UpdateUserRoleSchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, { error: parsed.error.issues[0]?.message || "Invalid role" });
        }

        const targetUser = db
          .prepare("SELECT id, email, full_name, role FROM users WHERE id = ?")
          .get(targetId) as { id: string; email: string; full_name: string; role: Role } | undefined;

        if (!targetUser) {
          return sendJson(res, 404, { error: "User not found" });
        }

        const now = new Date().toISOString();
        db.prepare("UPDATE users SET role = ?, updated_at = ? WHERE id = ?").run(
          parsed.data.role,
          now,
          targetId
        );
        writeAudit({ id: claims.sub, email: claims.email }, "user.role_updated", "user", targetId, {
          fromRole: targetUser.role,
          toRole: parsed.data.role
        });
        return sendJson(res, 200, {
          user: {
            id: targetUser.id,
            email: targetUser.email,
            fullName: targetUser.full_name,
            role: parsed.data.role
          }
        });
      }

      // Deals List & Summary
      if (method === "GET" && pathname === "/api/deals") {
        const claims = authenticate(req, res, ["admin", "editor", "viewer"]);
        if (!claims) return;

        const stageFilter = url.searchParams.get("stage")?.trim() || "";
        const searchFilter = url.searchParams.get("search")?.trim().toLowerCase() || "";
        const ownerFilter = url.searchParams.get("ownerId")?.trim() || "";
        const minValueParam = url.searchParams.get("minValue");
        const maxValueParam = url.searchParams.get("maxValue");

        const rows = db
          .prepare("SELECT * FROM deals ORDER BY updated_at DESC")
          .all() as Array<Record<string, unknown>>;
        let deals = rows.map(mapDeal);

        if (stageFilter && PIPELINE_STAGES.includes(stageFilter as PipelineStage)) {
          deals = deals.filter((d) => d.stage === stageFilter);
        }
        if (ownerFilter) {
          deals = deals.filter((d) => d.ownerId === ownerFilter);
        }
        if (minValueParam !== null && minValueParam !== "" && !Number.isNaN(Number(minValueParam))) {
          const minV = Number(minValueParam);
          deals = deals.filter((d) => d.valueCents >= minV);
        }
        if (maxValueParam !== null && maxValueParam !== "" && !Number.isNaN(Number(maxValueParam))) {
          const maxV = Number(maxValueParam);
          deals = deals.filter((d) => d.valueCents <= maxV);
        }
        if (searchFilter) {
          deals = deals.filter(
            (d) =>
              d.title.toLowerCase().includes(searchFilter) ||
              d.company.toLowerCase().includes(searchFilter) ||
              d.contactName.toLowerCase().includes(searchFilter) ||
              d.contactEmail.toLowerCase().includes(searchFilter) ||
              d.source.toLowerCase().includes(searchFilter)
          );
        }

        const byStage: Record<PipelineStage, { count: number; valueCents: number }> = {
          new: { count: 0, valueCents: 0 },
          qualified: { count: 0, valueCents: 0 },
          proposal: { count: 0, valueCents: 0 },
          won: { count: 0, valueCents: 0 },
          lost: { count: 0, valueCents: 0 }
        };

        let totalValueCents = 0;
        let weightedValueCents = 0;
        for (const d of deals) {
          byStage[d.stage].count += 1;
          byStage[d.stage].valueCents += d.valueCents;
          if (d.stage !== "lost") {
            totalValueCents += d.valueCents;
            weightedValueCents += Math.round((d.valueCents * d.probability) / 100);
          }
        }

        const closedCount = byStage.won.count + byStage.lost.count;
        const winRatePercent = closedCount > 0 ? Math.round((byStage.won.count / closedCount) * 100) : 0;

        return sendJson(res, 200, {
          deals,
          summary: {
            totalDeals: deals.length,
            totalValueCents,
            weightedValueCents,
            winRatePercent,
            byStage
          }
        });
      }

      // Create Deal
      if (method === "POST" && pathname === "/api/deals") {
        const claims = authenticate(req, res, ["admin", "editor"]);
        if (!claims) return;

        const raw = await readRawBody(req);
        const body = parseJsonBody(raw);
        const parsed = CreateDealSchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, {
            error: parsed.error.issues[0]?.message || "Invalid deal data",
            issues: parsed.error.issues
          });
        }

        const data = parsed.data;
        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        const probability = data.probability ?? STAGE_DEFAULT_PROBABILITY[data.stage];

        db.prepare(`
          INSERT INTO deals (
            id, title, company, contact_name, contact_email, contact_phone,
            stage, value_cents, currency, probability, source, notes,
            expected_close_date, owner_id, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          id,
          data.title,
          data.company,
          data.contactName,
          data.contactEmail,
          data.contactPhone,
          data.stage,
          data.valueCents,
          data.currency.toUpperCase(),
          probability,
          data.source,
          data.notes,
          data.expectedCloseDate,
          data.ownerId ?? claims.sub,
          claims.sub,
          now,
          now
        );

        db.prepare(`
          INSERT INTO deal_activities (id, deal_id, user_id, author_name, activity_type, content, metadata_json, created_at)
          VALUES (?, ?, ?, ?, 'note', ?, '{}', ?)
        `).run(
          crypto.randomUUID(),
          id,
          claims.sub,
          claims.fullName,
          `Deal created in stage "${data.stage}" ($${(data.valueCents / 100).toLocaleString()}).`,
          now
        );

        writeAudit({ id: claims.sub, email: claims.email }, "deal.created", "deal", id, {
          title: data.title,
          stage: data.stage,
          valueCents: data.valueCents
        });

        const row = db.prepare("SELECT * FROM deals WHERE id = ?").get(id) as Record<string, unknown>;
        return sendJson(res, 201, { deal: mapDeal(row) });
      }

      // Deal Detail / Update / Delete
      const dealIdMatch = pathname.match(/^\/api\/deals\/([^/]+)$/);
      if (dealIdMatch) {
        const dealId = decodeURIComponent(dealIdMatch[1]!);

        if (method === "GET") {
          const claims = authenticate(req, res, ["admin", "editor", "viewer"]);
          if (!claims) return;

          const row = db.prepare("SELECT * FROM deals WHERE id = ?").get(dealId) as
            | Record<string, unknown>
            | undefined;
          if (!row) return sendJson(res, 404, { error: "Deal not found" });

          const activityRows = db
            .prepare("SELECT * FROM deal_activities WHERE deal_id = ? ORDER BY created_at DESC")
            .all(dealId) as Array<Record<string, unknown>>;

          return sendJson(res, 200, {
            deal: mapDeal(row),
            activities: activityRows.map(mapActivity)
          });
        }

        if (method === "PATCH") {
          const claims = authenticate(req, res, ["admin", "editor"]);
          if (!claims) return;

          const existingRow = db.prepare("SELECT * FROM deals WHERE id = ?").get(dealId) as
            | Record<string, unknown>
            | undefined;
          if (!existingRow) return sendJson(res, 404, { error: "Deal not found" });

          const raw = await readRawBody(req);
          const body = parseJsonBody(raw);
          const parsed = UpdateDealSchema.safeParse(body);
          if (!parsed.success) {
            return sendJson(res, 400, {
              error: parsed.error.issues[0]?.message || "Invalid update payload",
              issues: parsed.error.issues
            });
          }

          const current = mapDeal(existingRow);
          const patch = parsed.data;
          const nextStage = patch.stage ?? current.stage;
          const stageChanged = nextStage !== current.stage;
          const nextProb =
            patch.probability ??
            (stageChanged ? STAGE_DEFAULT_PROBABILITY[nextStage] : current.probability);
          const now = new Date().toISOString();

          db.prepare(`
            UPDATE deals SET
              title = ?, company = ?, contact_name = ?, contact_email = ?, contact_phone = ?,
              stage = ?, value_cents = ?, currency = ?, probability = ?, source = ?,
              notes = ?, expected_close_date = ?, owner_id = ?, updated_at = ?
            WHERE id = ?
          `).run(
            patch.title ?? current.title,
            patch.company ?? current.company,
            patch.contactName ?? current.contactName,
            patch.contactEmail ?? current.contactEmail,
            patch.contactPhone ?? current.contactPhone,
            nextStage,
            patch.valueCents ?? current.valueCents,
            (patch.currency ?? current.currency).toUpperCase(),
            nextProb,
            patch.source ?? current.source,
            patch.notes ?? current.notes,
            patch.expectedCloseDate ?? current.expectedCloseDate,
            patch.ownerId === undefined ? current.ownerId : patch.ownerId,
            now,
            dealId
          );

          if (stageChanged) {
            db.prepare(`
              INSERT INTO deal_activities (id, deal_id, user_id, author_name, activity_type, content, metadata_json, created_at)
              VALUES (?, ?, ?, ?, 'stage_change', ?, ?, ?)
            `).run(
              crypto.randomUUID(),
              dealId,
              claims.sub,
              claims.fullName,
              `Stage moved from "${current.stage}" to "${nextStage}"`,
              JSON.stringify({ fromStage: current.stage, toStage: nextStage }),
              now
            );
          }

          writeAudit(
            { id: claims.sub, email: claims.email },
            stageChanged ? "deal.stage_changed" : "deal.updated",
            "deal",
            dealId,
            stageChanged ? { fromStage: current.stage, toStage: nextStage } : { fields: Object.keys(patch) }
          );

          const updatedRow = db.prepare("SELECT * FROM deals WHERE id = ?").get(dealId) as Record<
            string,
            unknown
          >;
          return sendJson(res, 200, { deal: mapDeal(updatedRow) });
        }

        if (method === "DELETE") {
          const claims = authenticate(req, res, ["admin"]);
          if (!claims) return;

          const existingRow = db.prepare("SELECT id, title FROM deals WHERE id = ?").get(dealId) as
            | { id: string; title: string }
            | undefined;
          if (!existingRow) return sendJson(res, 404, { error: "Deal not found" });

          db.prepare("DELETE FROM deals WHERE id = ?").run(dealId);
          writeAudit({ id: claims.sub, email: claims.email }, "deal.deleted", "deal", dealId, {
            title: existingRow.title
          });
          return sendJson(res, 200, { deleted: true, id: dealId });
        }
      }

      // Deal Activities
      const dealActivitiesMatch = pathname.match(/^\/api\/deals\/([^/]+)\/activities$/);
      if (dealActivitiesMatch) {
        const dealId = decodeURIComponent(dealActivitiesMatch[1]!);

        if (method === "GET") {
          const claims = authenticate(req, res, ["admin", "editor", "viewer"]);
          if (!claims) return;
          const exists = db.prepare("SELECT id FROM deals WHERE id = ?").get(dealId);
          if (!exists) return sendJson(res, 404, { error: "Deal not found" });

          const rows = db
            .prepare("SELECT * FROM deal_activities WHERE deal_id = ? ORDER BY created_at DESC")
            .all(dealId) as Array<Record<string, unknown>>;
          return sendJson(res, 200, { activities: rows.map(mapActivity) });
        }

        if (method === "POST") {
          const claims = authenticate(req, res, ["admin", "editor"]);
          if (!claims) return;
          const exists = db.prepare("SELECT id FROM deals WHERE id = ?").get(dealId);
          if (!exists) return sendJson(res, 404, { error: "Deal not found" });

          const raw = await readRawBody(req);
          const body = parseJsonBody(raw);
          const parsed = CreateActivitySchema.safeParse(body);
          if (!parsed.success) {
            return sendJson(res, 400, {
              error: parsed.error.issues[0]?.message || "Invalid activity payload",
              issues: parsed.error.issues
            });
          }

          const activityId = crypto.randomUUID();
          const now = new Date().toISOString();
          db.prepare(`
            INSERT INTO deal_activities (id, deal_id, user_id, author_name, activity_type, content, metadata_json, created_at)
            VALUES (?, ?, ?, ?, ?, ?, '{}', ?)
          `).run(
            activityId,
            dealId,
            claims.sub,
            claims.fullName,
            parsed.data.activityType,
            parsed.data.content,
            now
          );
          db.prepare("UPDATE deals SET updated_at = ? WHERE id = ?").run(now, dealId);

          writeAudit({ id: claims.sub, email: claims.email }, "deal.activity_added", "deal", dealId, {
            activityType: parsed.data.activityType
          });

          const created = db.prepare("SELECT * FROM deal_activities WHERE id = ?").get(activityId) as Record<
            string,
            unknown
          >;
          return sendJson(res, 201, { activity: mapActivity(created) });
        }
      }

      // Inbound Lead Capture Webhook (HMAC-SHA256 verified)
      if (method === "POST" && pathname === "/api/webhooks/inbound-lead") {
        const rawBody = await readRawBody(req);
        const sigHeader = req.headers["x-webhook-signature"];
        const tsHeader = req.headers["x-webhook-timestamp"];
        const signature = Array.isArray(sigHeader) ? sigHeader[0] : sigHeader;
        const timestamp = Array.isArray(tsHeader) ? tsHeader[0] : tsHeader;
        const result = processInboundWebhook(rawBody, signature, timestamp);
        return sendJson(res, result.status, result.body);
      }

      // Interactive Webhook Test Dispatch (for UI Webhook Inspector)
      if (method === "POST" && pathname === "/api/webhooks/test-dispatch") {
        const claims = authenticate(req, res, ["admin", "editor"]);
        if (!claims) return;

        const raw = await readRawBody(req);
        const body = parseJsonBody(raw);
        const simulateInvalid = body.simulateInvalidSignature === true;
        const payloadObj = {
          company: typeof body.company === "string" ? body.company : "Acme Robotics",
          contactName: typeof body.contactName === "string" ? body.contactName : "Taylor Brooks",
          contactEmail: typeof body.contactEmail === "string" ? body.contactEmail : "taylor@acmerobotics.io",
          estimatedValueCents:
            typeof body.estimatedValueCents === "number" ? body.estimatedValueCents : 2500000,
          source: typeof body.source === "string" ? body.source : "webhook-simulator",
          notes: typeof body.notes === "string" ? body.notes : "Simulated inbound lead dispatch"
        };

        const rawPayload = JSON.stringify(payloadObj);
        const signed = signWebhookPayload(rawPayload, webhookSecret);
        const signatureToUse = simulateInvalid ? "sha256=" + "0".repeat(64) : signed.signature;

        const result = processInboundWebhook(rawPayload, signatureToUse, signed.timestamp);
        return sendJson(res, result.status, {
          ...result.body,
          debug: {
            signatureUsed: signatureToUse,
            timestamp: signed.timestamp,
            simulatedInvalid: simulateInvalid
          }
        });
      }

      // Webhook Events Inspector
      if (method === "GET" && pathname === "/api/webhooks/events") {
        const claims = authenticate(req, res, ["admin", "editor", "viewer"]);
        if (!claims) return;
        const rows = db
          .prepare("SELECT * FROM webhook_events ORDER BY created_at DESC LIMIT 50")
          .all() as Array<Record<string, unknown>>;

        return sendJson(res, 200, {
          events: rows.map((r) => ({
            id: String(r.id),
            direction: String(r.direction),
            eventType: String(r.event_type),
            source: String(r.source),
            signatureValid: Number(r.signature_valid) === 1,
            status: String(r.status),
            httpStatus: Number(r.http_status),
            payload: r.payload_json ? String(r.payload_json) : "{}",
            errorMessage: String(r.error_message ?? ""),
            dealId: r.deal_id ? String(r.deal_id) : null,
            createdAt: String(r.created_at)
          }))
        });
      }

      // Audit Logs
      if (method === "GET" && pathname === "/api/audit-logs") {
        const claims = authenticate(req, res, ["admin", "editor", "viewer"]);
        if (!claims) return;
        const rows = db
          .prepare("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 100")
          .all() as Array<Record<string, unknown>>;
        return sendJson(res, 200, {
          logs: rows.map((r) => ({
            id: String(r.id),
            actorId: r.actor_id ? String(r.actor_id) : null,
            actorEmail: String(r.actor_email),
            action: String(r.action),
            entityType: String(r.entity_type),
            entityId: String(r.entity_id ?? ""),
            details: String(r.details_json ?? "{}"),
            createdAt: String(r.created_at)
          }))
        });
      }

      // Unknown /api/* route -> 404 JSON
      if (pathname.startsWith("/api/")) {
        return sendJson(res, 404, { error: "API route not found" });
      }

      // Static Frontend Serving (SPA fallback)
      if (fs.existsSync(staticDir)) {
        const safeRel = path.normalize(pathname === "/" ? "/index.html" : pathname).replace(/^(\.\.(\/|\\|$))+/, "");
        let targetFile = path.join(staticDir, safeRel);
        if (!fs.existsSync(targetFile) || fs.statSync(targetFile).isDirectory()) {
          targetFile = path.join(staticDir, "index.html");
        }
        if (fs.existsSync(targetFile)) {
          const ext = path.extname(targetFile).toLowerCase();
          const mime = MIME_TYPES[ext] || "application/octet-stream";
          res.writeHead(200, {
            "Content-Type": mime,
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY"
          });
          fs.createReadStream(targetFile).pipe(res);
          return;
        }
      }

      sendJson(res, 200, {
        service: "gs-crm-pipeline",
        message: "API running. Build frontend with `npm run build` to serve SPA assets."
      });
    } catch (err) {
      if (err instanceof Error && err.message === "PAYLOAD_TOO_LARGE") {
        return sendJson(res, 413, { error: "Request body exceeds 1MB limit" });
      }
      if (
        err instanceof SyntaxError ||
        (err instanceof Error && err.message === "INVALID_JSON_OBJECT")
      ) {
        return sendJson(res, 400, { error: "Malformed JSON request body" });
      }
      console.error("[gs-crm-pipeline] Unhandled error:", err);
      return sendJson(res, 500, { error: "Internal server error" });
    }
  });

  return {
    server,
    db,
    start(port = Number(process.env.PORT || 4101), host = process.env.HOST || "0.0.0.0") {
      return new Promise<{ port: number; host: string }>((resolve) => {
        server.listen(port, host, () => {
          const addr = server.address();
          const actualPort = typeof addr === "object" && addr ? addr.port : port;
          resolve({ port: actualPort, host });
        });
      });
    },
    stop() {
      return new Promise<void>((resolve, reject) => {
        server.close((err) => {
          try {
            db.close();
          } catch {
            // ignore close if already closed
          }
          if (err) reject(err);
          else resolve();
        });
      });
    }
  };
}

// CLI Entrypoint when run directly
const isMain =
  typeof process !== "undefined" &&
  Array.isArray(process.argv) &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  const seedEnabled = process.env.SEED_DEMO_DATA !== "false";
  const app = createAppServer({ seed: seedEnabled });
  const port = Number(process.env.PORT || 4101);
  app.start(port).then(({ port: boundPort }) => {
    console.log(`[gs-crm-pipeline] Server listening on http://0.0.0.0:${boundPort}`);
  });
}
