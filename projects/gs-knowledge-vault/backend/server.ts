import crypto from "node:crypto";
import fs from "node:fs";
import http, { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import {
  hashPassword,
  hasRole,
  JwtPayload,
  Role,
  sanitizeObjectKey,
  signJwt,
  signWebhookPayload,
  slugify,
  verifyJwt,
  verifyPassword,
  verifyWebhookSignature
} from "./shared/security.ts";
import {
  createAttachmentSchema,
  createCollectionSchema,
  createDocumentSchema,
  docSyncWebhookSchema,
  loginSchema,
  registerSchema,
  triggerOutboundWebhookSchema,
  updateCollectionSchema,
  updateDocumentSchema,
  updateUserRoleSchema
} from "./shared/validation.ts";

export interface ServerConfig {
  port?: number;
  dbPath?: string;
  jwtSecret?: string;
  webhookSecret?: string;
  minioBucket?: string;
  staticDir?: string;
  seedSampleData?: boolean;
}

export interface RunningServer {
  server: http.Server;
  port: number;
  db: DatabaseSync;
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

function sendJson(res: ServerResponse, statusCode: number, data: unknown): void {
  const body = JSON.stringify(data);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "X-Content-Type-Options": "nosniff",
    "Cache-Control": "no-store"
  });
  res.end(body);
}

async function readRawBody(req: IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<string> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) {
      throw Object.assign(new Error("Payload too large"), { statusCode: 413 });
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
    throw Object.assign(new Error("Invalid JSON request body"), { statusCode: 400 });
  }
}

function initSqliteSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS collections (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      visibility TEXT NOT NULL CHECK (visibility IN ('private', 'internal', 'public')) DEFAULT 'internal',
      color TEXT NOT NULL DEFAULT '#0284c7',
      icon TEXT NOT NULL DEFAULT 'folder',
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS documents (
      id TEXT PRIMARY KEY,
      collection_id TEXT NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      slug TEXT NOT NULL,
      summary TEXT NOT NULL DEFAULT '',
      content_md TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL CHECK (status IN ('draft', 'review', 'published', 'archived')) DEFAULT 'draft',
      revision INTEGER NOT NULL DEFAULT 1,
      author_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      updated_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(collection_id, slug)
    );

    CREATE TABLE IF NOT EXISTS document_revisions (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL,
      title TEXT NOT NULL,
      content_md TEXT NOT NULL,
      change_note TEXT NOT NULL DEFAULT '',
      edited_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      UNIQUE(document_id, revision)
    );

    CREATE TABLE IF NOT EXISTS doc_attachments (
      id TEXT PRIMARY KEY,
      document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
      bucket TEXT NOT NULL,
      object_key TEXT NOT NULL UNIQUE,
      filename TEXT NOT NULL,
      content_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      checksum_sha256 TEXT NOT NULL,
      uploaded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id TEXT PRIMARY KEY,
      direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
      event_type TEXT NOT NULL,
      target_url TEXT NOT NULL DEFAULT '',
      idempotency_key TEXT NOT NULL DEFAULT '',
      signature TEXT NOT NULL DEFAULT '',
      status_code INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('accepted', 'delivered', 'rejected', 'failed')),
      payload TEXT NOT NULL,
      response_note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_id TEXT,
      actor_email TEXT NOT NULL DEFAULT 'system',
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );
  `);
}

function seedInitialKnowledgeBase(db: DatabaseSync, minioBucket: string): void {
  const existingCount = db.prepare("SELECT COUNT(*) AS count FROM collections").get() as { count: number };
  if (existingCount.count > 0) return;

  const now = new Date().toISOString();
  const col1 = "col_platform_arch";
  const col2 = "col_incident_runbooks";
  const col3 = "col_api_standards";

  const insertCol = db.prepare(`
    INSERT INTO collections (id, title, slug, description, visibility, color, icon, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
  `);

  insertCol.run(
    col1,
    "Platform Architecture",
    "platform-architecture",
    "Core infrastructure blueprints, Encore.ts service boundaries, and PostgreSQL/MinIO topology.",
    "internal",
    "#0284c7",
    "layers",
    now,
    now
  );
  insertCol.run(
    col2,
    "SRE Incident Runbooks",
    "sre-incident-runbooks",
    "On-call triage procedures, failover checklists, and webhook replay diagnostics.",
    "internal",
    "#6366f1",
    "shield",
    now,
    now
  );
  insertCol.run(
    col3,
    "API & Security Specs",
    "api-security-specs",
    "Authentication flows, HMAC-SHA256 webhook contracts, and RBAC matrices.",
    "public",
    "#10b981",
    "lock",
    now,
    now
  );

  const insertDoc = db.prepare(`
    INSERT INTO documents (id, collection_id, title, slug, summary, content_md, tags, status, revision, author_id, updated_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)
  `);
  const insertRev = db.prepare(`
    INSERT INTO document_revisions (id, document_id, revision, title, content_md, change_note, edited_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, NULL, ?)
  `);
  const insertAtt = db.prepare(`
    INSERT INTO doc_attachments (id, document_id, bucket, object_key, filename, content_type, size_bytes, checksum_sha256, uploaded_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
  `);

  const doc1Content = `# Self-Hosted Knowledge Vault Topology

GS Knowledge Vault & Docs Studio runs on an isolated Encore.ts + PostgreSQL + Redis + MinIO stack.

## Storage & Isolation
- **PostgreSQL Database**: \`gs_gs_knowledge_vault\`
- **Redis Key Prefix**: \`gs-knowledge-vault:*\`
- **MinIO Bucket**: \`${minioBucket}\`

## Document Sync Pipeline
1. Authors edit Markdown documents in Studio Mode with live split-pane preview.
2. Every save atomically increments \`revision\` and writes a snapshot into \`document_revisions\`.
3. External CI/CD pipelines can push documentation updates via signed \`POST /api/webhooks/doc-sync\` payloads.`;

  insertDoc.run(
    "doc_vault_topology",
    col1,
    "Self-Hosted Knowledge Vault Topology",
    "self-hosted-knowledge-vault-topology",
    "Service isolation architecture across PostgreSQL, Redis, and MinIO object storage.",
    doc1Content,
    JSON.stringify(["architecture", "postgres", "minio", "encore"]),
    "published",
    2,
    now,
    now
  );
  insertRev.run(
    "rev_seed_1",
    "doc_vault_topology",
    1,
    "Self-Hosted Knowledge Vault Topology",
    "# Initial Draft\n\nBaseline architecture outline.",
    "Initial draft",
    now
  );
  insertRev.run(
    "rev_seed_2",
    "doc_vault_topology",
    2,
    "Self-Hosted Knowledge Vault Topology",
    doc1Content,
    "Added MinIO isolation and doc-sync pipeline details",
    now
  );

  const doc2Content = `# HMAC-SHA256 Doc-Sync Webhook Protocol

All inbound synchronization requests must carry cryptographic headers:

\`\`\`http
POST /api/webhooks/doc-sync
X-GS-Timestamp: 1764890000
X-GS-Signature: sha256=<hmac_hex>
X-GS-Idempotency-Key: sync-2026-001
\`\`\`

## Verification Rules
- Timestamp must fall within \`±300s\` of server UTC time to block replay attacks.
- Signature is computed as \`HMAC_SHA256(secret, timestamp + "." + rawBody)\` and verified with \`crypto.timingSafeEqual\`.`;

  insertDoc.run(
    "doc_hmac_protocol",
    col3,
    "HMAC-SHA256 Doc-Sync Webhook Protocol",
    "hmac-sha256-doc-sync-webhook-protocol",
    "Cryptographic signing specification for automated documentation ingestion.",
    doc2Content,
    JSON.stringify(["security", "webhooks", "hmac", "api"]),
    "published",
    1,
    now,
    now
  );
  insertRev.run(
    "rev_seed_3",
    "doc_hmac_protocol",
    1,
    "HMAC-SHA256 Doc-Sync Webhook Protocol",
    doc2Content,
    "Published v1 webhook contract",
    now
  );

  const doc3Content = `# Database Failover & Recovery Runbook

## Pre-flight Checks
- Confirm PostgreSQL WAL replication lag is under 500ms.
- Verify MinIO bucket \`${minioBucket}\` object checksums match \`doc_attachments.checksum_sha256\`.

## Recovery Steps
1. Switch traffic to standby read-write primary.
2. Re-run \`vault.reconcile\` index verification.
3. Audit recent \`webhook_deliveries\` for any \`rejected\` or \`failed\` payloads.`;

  insertDoc.run(
    "doc_failover_runbook",
    col2,
    "Database Failover & Recovery Runbook",
    "database-failover-recovery-runbook",
    "Step-by-step SRE procedure for primary database promotion and attachment verification.",
    doc3Content,
    JSON.stringify(["sre", "runbook", "postgres", "recovery"]),
    "review",
    1,
    now,
    now
  );
  insertRev.run(
    "rev_seed_4",
    "doc_failover_runbook",
    1,
    "Database Failover & Recovery Runbook",
    doc3Content,
    "Created failover checklist for SRE review",
    now
  );

  insertAtt.run(
    "att_seed_diagram",
    "doc_vault_topology",
    minioBucket,
    "architecture/vault-topology-v2.svg",
    "vault-topology-v2.svg",
    "image/svg+xml",
    48210,
    "a3f1e9c4b2d807651234567890abcdefa3f1e9c4b2d807651234567890abcdef",
    now
  );

  db.prepare(`
    INSERT INTO audit_logs (id, actor_id, actor_email, action, resource_type, resource_id, details, created_at)
    VALUES (?, 'system', 'system@gs-knowledge-vault.local', 'vault.bootstrap', 'system', 'seed', 'Initialized GS Knowledge Vault sample collections and docs', ?)
  `).run("aud_seed_bootstrap", now);
}

function recordAudit(
  db: DatabaseSync,
  actorId: string | null,
  actorEmail: string,
  action: string,
  resourceType: string,
  resourceId: string,
  details: string
): void {
  db.prepare(`
    INSERT INTO audit_logs (id, actor_id, actor_email, action, resource_type, resource_id, details, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(`aud_${crypto.randomUUID()}`, actorId, actorEmail, action, resourceType, resourceId, details, new Date().toISOString());
}

function parseTags(raw: string): string[] {
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

export async function startServer(config: ServerConfig = {}): Promise<RunningServer> {
  const port = config.port ?? Number(process.env.PORT ?? 4105);
  const dbPath =
    config.dbPath ??
    process.env.SQLITE_DB_PATH ??
    path.resolve(process.cwd(), "data", "gs-knowledge-vault.sqlite");
  const jwtSecret =
    config.jwtSecret ??
    process.env.JWT_SECRET ??
    "dev-only-ephemeral-secret-change-in-production";
  const webhookSecret =
    config.webhookSecret ??
    process.env.WEBHOOK_SIGNING_SECRET ??
    "dev-only-webhook-secret-change-in-production";
  const minioBucket =
    config.minioBucket ??
    process.env.MINIO_BUCKET ??
    "gs-knowledge-vault-assets";
  const staticDir =
    config.staticDir ?? path.resolve(process.cwd(), "dist");
  const seedSampleData = config.seedSampleData ?? true;

  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  initSqliteSchema(db);
  if (seedSampleData) {
    seedInitialKnowledgeBase(db, minioBucket);
  }

  function authenticate(req: IncomingMessage): JwtPayload | null {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
    const token = authHeader.slice("Bearer ".length).trim();
    return verifyJwt(token, jwtSecret);
  }

  function requireAuth(req: IncomingMessage, res: ServerResponse): JwtPayload | null {
    const claims = authenticate(req);
    if (!claims) {
      sendJson(res, 401, { error: "Unauthorized", message: "Valid Bearer token required" });
      return null;
    }
    return claims;
  }

  function requireRoles(
    claims: JwtPayload,
    allowed: readonly Role[],
    res: ServerResponse
  ): boolean {
    if (!hasRole(claims.role, allowed)) {
      sendJson(res, 403, {
        error: "Forbidden",
        message: `Role '${claims.role}' lacks permission. Required: ${allowed.join(", ")}`
      });
      return false;
    }
    return true;
  }

  const server = http.createServer(async (req, res) => {
    try {
      const urlObj = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
      const pathname = urlObj.pathname;
      const method = (req.method || "GET").toUpperCase();

      // Health endpoint
      if (method === "GET" && pathname === "/api/health") {
        return sendJson(res, 200, {
          status: "ok",
          service: "gs-knowledge-vault",
          database: "sqlite",
          minioBucket,
          timestamp: new Date().toISOString()
        });
      }

      // Auth: Register (first user bootstrapped as admin; subsequent default to viewer)
      if (method === "POST" && pathname === "/api/auth/register") {
        const raw = await readRawBody(req);
        const body = parseJsonBody(raw);
        const parsed = registerSchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, {
            error: "ValidationError",
            message: parsed.error.issues.map((i) => i.message).join("; ")
          });
        }
        const email = parsed.data.email.toLowerCase();
        const exists = db.prepare("SELECT id FROM users WHERE email = ?").get(email) as { id: string } | undefined;
        if (exists) {
          return sendJson(res, 409, { error: "Conflict", message: "Email is already registered" });
        }
        const userCount = (db.prepare("SELECT COUNT(*) AS cnt FROM users").get() as { cnt: number }).cnt;
        const role: Role = userCount === 0 ? "admin" : "viewer";
        const id = `usr_${crypto.randomUUID()}`;
        const passwordHash = hashPassword(parsed.data.password);
        const now = new Date().toISOString();

        db.prepare(`
          INSERT INTO users (id, email, name, password_hash, role, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(id, email, parsed.data.name, passwordHash, role, now, now);

        recordAudit(db, id, email, "auth.register", "user", id, `Registered with role ${role}`);
        const token = signJwt({ sub: id, email, name: parsed.data.name, role }, jwtSecret);
        return sendJson(res, 201, {
          token,
          user: { id, email, name: parsed.data.name, role, createdAt: now }
        });
      }

      // Auth: Login
      if (method === "POST" && pathname === "/api/auth/login") {
        const raw = await readRawBody(req);
        const body = parseJsonBody(raw);
        const parsed = loginSchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, {
            error: "ValidationError",
            message: parsed.error.issues.map((i) => i.message).join("; ")
          });
        }
        const email = parsed.data.email.toLowerCase();
        const user = db.prepare(
          "SELECT id, email, name, password_hash, role, created_at FROM users WHERE email = ?"
        ).get(email) as
          | { id: string; email: string; name: string; password_hash: string; role: Role; created_at: string }
          | undefined;

        if (!user || !verifyPassword(parsed.data.password, user.password_hash)) {
          return sendJson(res, 401, { error: "Unauthorized", message: "Invalid email or password" });
        }

        const token = signJwt({ sub: user.id, email: user.email, name: user.name, role: user.role }, jwtSecret);
        recordAudit(db, user.id, user.email, "auth.login", "user", user.id, "User signed in");
        return sendJson(res, 200, {
          token,
          user: { id: user.id, email: user.email, name: user.name, role: user.role, createdAt: user.created_at }
        });
      }

      // Auth: Me
      if (method === "GET" && pathname === "/api/auth/me") {
        const claims = requireAuth(req, res);
        if (!claims) return;
        const user = db.prepare(
          "SELECT id, email, name, role, created_at FROM users WHERE id = ?"
        ).get(claims.sub) as
          | { id: string; email: string; name: string; role: Role; created_at: string }
          | undefined;
        if (!user) {
          return sendJson(res, 401, { error: "Unauthorized", message: "User account not found" });
        }
        return sendJson(res, 200, {
          user: { id: user.id, email: user.email, name: user.name, role: user.role, createdAt: user.created_at }
        });
      }

      // Users directory (Admin only)
      if (method === "GET" && pathname === "/api/users") {
        const claims = requireAuth(req, res);
        if (!claims || !requireRoles(claims, ["admin"], res)) return;
        const rows = db.prepare(
          "SELECT id, email, name, role, created_at AS createdAt FROM users ORDER BY created_at ASC"
        ).all();
        return sendJson(res, 200, { users: rows });
      }

      // Update user role (Admin only)
      const userRoleMatch = pathname.match(/^\/api\/users\/([^/]+)\/role$/);
      if (method === "PATCH" && userRoleMatch) {
        const claims = requireAuth(req, res);
        if (!claims || !requireRoles(claims, ["admin"], res)) return;
        const targetId = decodeURIComponent(userRoleMatch[1]);
        const raw = await readRawBody(req);
        const body = parseJsonBody(raw);
        const parsed = updateUserRoleSchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, {
            error: "ValidationError",
            message: parsed.error.issues.map((i) => i.message).join("; ")
          });
        }
        const existing = db.prepare("SELECT id, email FROM users WHERE id = ?").get(targetId) as
          | { id: string; email: string }
          | undefined;
        if (!existing) {
          return sendJson(res, 404, { error: "NotFound", message: "User not found" });
        }
        const now = new Date().toISOString();
        db.prepare("UPDATE users SET role = ?, updated_at = ? WHERE id = ?").run(
          parsed.data.role,
          now,
          targetId
        );
        const updated = db.prepare(
          "SELECT id, email, name, role, created_at AS createdAt FROM users WHERE id = ?"
        ).get(targetId);
        recordAudit(
          db,
          claims.sub,
          claims.email,
          "user.role_updated",
          "user",
          targetId,
          `Changed role of ${existing.email} to ${parsed.data.role}`
        );
        return sendJson(res, 200, { user: updated });
      }

      // Collections: List
      if (method === "GET" && pathname === "/api/collections") {
        const claims = requireAuth(req, res);
        if (!claims) return;
        const rows = db.prepare(`
          SELECT c.id, c.title, c.slug, c.description, c.visibility, c.color, c.icon,
                 COUNT(d.id) AS documentCount, c.created_at AS createdAt, c.updated_at AS updatedAt
          FROM collections c
          LEFT JOIN documents d ON d.collection_id = c.id
          GROUP BY c.id
          ORDER BY c.updated_at DESC
        `).all();
        return sendJson(res, 200, { collections: rows });
      }

      // Collections: Create
      if (method === "POST" && pathname === "/api/collections") {
        const claims = requireAuth(req, res);
        if (!claims || !requireRoles(claims, ["admin", "editor"], res)) return;
        const raw = await readRawBody(req);
        const body = parseJsonBody(raw);
        const parsed = createCollectionSchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, {
            error: "ValidationError",
            message: parsed.error.issues.map((i) => i.message).join("; ")
          });
        }
        const id = `col_${crypto.randomUUID()}`;
        const slug = parsed.data.slug ?? slugify(parsed.data.title);
        const conflict = db.prepare("SELECT id FROM collections WHERE slug = ?").get(slug);
        if (conflict) {
          return sendJson(res, 409, { error: "Conflict", message: `Collection slug '${slug}' already exists` });
        }
        const now = new Date().toISOString();
        db.prepare(`
          INSERT INTO collections (id, title, slug, description, visibility, color, icon, created_by, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          id,
          parsed.data.title,
          slug,
          parsed.data.description,
          parsed.data.visibility,
          parsed.data.color,
          parsed.data.icon,
          claims.sub,
          now,
          now
        );
        recordAudit(db, claims.sub, claims.email, "collection.created", "collection", id, parsed.data.title);
        return sendJson(res, 201, {
          collection: {
            id,
            title: parsed.data.title,
            slug,
            description: parsed.data.description,
            visibility: parsed.data.visibility,
            color: parsed.data.color,
            icon: parsed.data.icon,
            documentCount: 0,
            createdAt: now,
            updatedAt: now
          }
        });
      }

      // Collections: Update / Delete
      const collectionMatch = pathname.match(/^\/api\/collections\/([^/]+)$/);
      if (collectionMatch) {
        const colId = decodeURIComponent(collectionMatch[1]);
        if (method === "PATCH") {
          const claims = requireAuth(req, res);
          if (!claims || !requireRoles(claims, ["admin", "editor"], res)) return;
          const raw = await readRawBody(req);
          const body = parseJsonBody(raw);
          const parsed = updateCollectionSchema.safeParse(body);
          if (!parsed.success) {
            return sendJson(res, 400, {
              error: "ValidationError",
              message: parsed.error.issues.map((i) => i.message).join("; ")
            });
          }
          const existing = db.prepare("SELECT * FROM collections WHERE id = ?").get(colId) as
            | Record<string, unknown>
            | undefined;
          if (!existing) {
            return sendJson(res, 404, { error: "NotFound", message: "Collection not found" });
          }
          const now = new Date().toISOString();
          const nextTitle = parsed.data.title ?? (existing.title as string);
          const nextDesc = parsed.data.description ?? (existing.description as string);
          const nextVis = parsed.data.visibility ?? (existing.visibility as string);
          const nextColor = parsed.data.color ?? (existing.color as string);
          const nextIcon = parsed.data.icon ?? (existing.icon as string);

          db.prepare(`
            UPDATE collections SET title = ?, description = ?, visibility = ?, color = ?, icon = ?, updated_at = ?
            WHERE id = ?
          `).run(nextTitle, nextDesc, nextVis, nextColor, nextIcon, now, colId);

          const countRow = db.prepare("SELECT COUNT(*) AS cnt FROM documents WHERE collection_id = ?").get(colId) as {
            cnt: number;
          };
          recordAudit(db, claims.sub, claims.email, "collection.updated", "collection", colId, nextTitle);
          return sendJson(res, 200, {
            collection: {
              id: colId,
              title: nextTitle,
              slug: existing.slug,
              description: nextDesc,
              visibility: nextVis,
              color: nextColor,
              icon: nextIcon,
              documentCount: countRow.cnt,
              createdAt: existing.created_at,
              updatedAt: now
            }
          });
        }

        if (method === "DELETE") {
          const claims = requireAuth(req, res);
          if (!claims || !requireRoles(claims, ["admin"], res)) return;
          const existing = db.prepare("SELECT id, title FROM collections WHERE id = ?").get(colId) as
            | { id: string; title: string }
            | undefined;
          if (!existing) {
            return sendJson(res, 404, { error: "NotFound", message: "Collection not found" });
          }
          db.prepare("DELETE FROM collections WHERE id = ?").run(colId);
          recordAudit(db, claims.sub, claims.email, "collection.deleted", "collection", colId, existing.title);
          return sendJson(res, 200, { deleted: true, id: colId });
        }
      }

      // Documents: List + Full-Text Search + Tag Filter
      if (method === "GET" && pathname === "/api/documents") {
        const claims = requireAuth(req, res);
        if (!claims) return;
        const q = (urlObj.searchParams.get("q") || "").trim().toLowerCase();
        const tag = (urlObj.searchParams.get("tag") || "").trim().toLowerCase();
        const collectionId = (urlObj.searchParams.get("collectionId") || "").trim();
        const status = (urlObj.searchParams.get("status") || "").trim();

        const rows = db.prepare(`
          SELECT d.id, d.collection_id AS collectionId, c.title AS collectionTitle,
                 d.title, d.slug, d.summary, d.content_md AS contentMd, d.tags,
                 d.status, d.revision, COUNT(a.id) AS attachmentCount,
                 d.created_at AS createdAt, d.updated_at AS updatedAt
          FROM documents d
          JOIN collections c ON c.id = d.collection_id
          LEFT JOIN doc_attachments a ON a.document_id = d.id
          GROUP BY d.id
          ORDER BY d.updated_at DESC
        `).all() as Array<{
          id: string;
          collectionId: string;
          collectionTitle: string;
          title: string;
          slug: string;
          summary: string;
          contentMd: string;
          tags: string;
          status: string;
          revision: number;
          attachmentCount: number;
          createdAt: string;
          updatedAt: string;
        }>;

        const tagSet = new Set<string>();
        const filtered = rows
          .map((r) => {
            const tags = parseTags(r.tags);
            tags.forEach((t) => tagSet.add(t));
            return { ...r, tags };
          })
          .filter((doc) => {
            if (collectionId && doc.collectionId !== collectionId) return false;
            if (status && doc.status !== status) return false;
            if (tag && !doc.tags.some((t) => t.toLowerCase() === tag)) return false;
            if (q) {
              const haystack = `${doc.title} ${doc.summary} ${doc.contentMd} ${doc.tags.join(" ")}`.toLowerCase();
              if (!haystack.includes(q)) return false;
            }
            return true;
          });

        return sendJson(res, 200, {
          documents: filtered,
          allTags: Array.from(tagSet).sort((a, b) => a.localeCompare(b))
        });
      }

      // Documents: Create
      if (method === "POST" && pathname === "/api/documents") {
        const claims = requireAuth(req, res);
        if (!claims || !requireRoles(claims, ["admin", "editor"], res)) return;
        const raw = await readRawBody(req);
        const body = parseJsonBody(raw);
        const parsed = createDocumentSchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, {
            error: "ValidationError",
            message: parsed.error.issues.map((i) => i.message).join("; ")
          });
        }
        const col = db.prepare("SELECT id, title FROM collections WHERE id = ?").get(
          parsed.data.collectionId
        ) as { id: string; title: string } | undefined;
        if (!col) {
          return sendJson(res, 404, { error: "NotFound", message: "Target collection not found" });
        }

        const id = `doc_${crypto.randomUUID()}`;
        let slug = parsed.data.slug ?? slugify(parsed.data.title);
        const slugExists = db
          .prepare("SELECT id FROM documents WHERE collection_id = ? AND slug = ?")
          .get(col.id, slug);
        if (slugExists) {
          slug = `${slug}-${id.slice(-6)}`;
        }
        const now = new Date().toISOString();

        db.prepare(`
          INSERT INTO documents (id, collection_id, title, slug, summary, content_md, tags, status, revision, author_id, updated_by, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)
        `).run(
          id,
          col.id,
          parsed.data.title,
          slug,
          parsed.data.summary,
          parsed.data.contentMd,
          JSON.stringify(parsed.data.tags),
          parsed.data.status,
          claims.sub,
          claims.sub,
          now,
          now
        );

        db.prepare(`
          INSERT INTO document_revisions (id, document_id, revision, title, content_md, change_note, edited_by, created_at)
          VALUES (?, ?, 1, ?, ?, ?, ?, ?)
        `).run(
          `rev_${crypto.randomUUID()}`,
          id,
          parsed.data.title,
          parsed.data.contentMd,
          parsed.data.changeNote,
          claims.sub,
          now
        );

        recordAudit(db, claims.sub, claims.email, "document.created", "document", id, `${parsed.data.title} (rev 1)`);

        return sendJson(res, 201, {
          document: {
            id,
            collectionId: col.id,
            collectionTitle: col.title,
            title: parsed.data.title,
            slug,
            summary: parsed.data.summary,
            contentMd: parsed.data.contentMd,
            tags: parsed.data.tags,
            status: parsed.data.status,
            revision: 1,
            attachmentCount: 0,
            createdAt: now,
            updatedAt: now
          }
        });
      }

      // Documents: Single GET / PATCH / DELETE
      const docMatch = pathname.match(/^\/api\/documents\/([^/]+)$/);
      if (docMatch) {
        const docId = decodeURIComponent(docMatch[1]);
        if (method === "GET") {
          const claims = requireAuth(req, res);
          if (!claims) return;
          const doc = db.prepare(`
            SELECT d.id, d.collection_id AS collectionId, c.title AS collectionTitle,
                   d.title, d.slug, d.summary, d.content_md AS contentMd, d.tags,
                   d.status, d.revision, d.created_at AS createdAt, d.updated_at AS updatedAt
            FROM documents d
            JOIN collections c ON c.id = d.collection_id
            WHERE d.id = ?
          `).get(docId) as
            | {
                id: string;
                collectionId: string;
                collectionTitle: string;
                title: string;
                slug: string;
                summary: string;
                contentMd: string;
                tags: string;
                status: string;
                revision: number;
                createdAt: string;
                updatedAt: string;
              }
            | undefined;
          if (!doc) {
            return sendJson(res, 404, { error: "NotFound", message: "Document not found" });
          }
          const revisions = db.prepare(`
            SELECT id, document_id AS documentId, revision, title, content_md AS contentMd, change_note AS changeNote, created_at AS createdAt
            FROM document_revisions WHERE document_id = ? ORDER BY revision DESC
          `).all(docId);
          const attachments = db.prepare(`
            SELECT id, document_id AS documentId, bucket, object_key AS objectKey, filename, content_type AS contentType,
                   size_bytes AS sizeBytes, checksum_sha256 AS checksumSha256, created_at AS createdAt
            FROM doc_attachments WHERE document_id = ? ORDER BY created_at DESC
          `).all(docId);

          return sendJson(res, 200, {
            document: { ...doc, tags: parseTags(doc.tags), attachmentCount: attachments.length },
            revisions,
            attachments
          });
        }

        if (method === "PATCH") {
          const claims = requireAuth(req, res);
          if (!claims || !requireRoles(claims, ["admin", "editor"], res)) return;
          const raw = await readRawBody(req);
          const body = parseJsonBody(raw);
          const parsed = updateDocumentSchema.safeParse(body);
          if (!parsed.success) {
            return sendJson(res, 400, {
              error: "ValidationError",
              message: parsed.error.issues.map((i) => i.message).join("; ")
            });
          }
          const existing = db.prepare("SELECT * FROM documents WHERE id = ?").get(docId) as
            | {
                id: string;
                collection_id: string;
                title: string;
                slug: string;
                summary: string;
                content_md: string;
                tags: string;
                status: string;
                revision: number;
                created_at: string;
              }
            | undefined;
          if (!existing) {
            return sendJson(res, 404, { error: "NotFound", message: "Document not found" });
          }

          const nextCollectionId = parsed.data.collectionId ?? existing.collection_id;
          const col = db.prepare("SELECT id, title FROM collections WHERE id = ?").get(nextCollectionId) as
            | { id: string; title: string }
            | undefined;
          if (!col) {
            return sendJson(res, 404, { error: "NotFound", message: "Target collection not found" });
          }

          const nextRevision = existing.revision + 1;
          const nextTitle = parsed.data.title ?? existing.title;
          const nextSummary = parsed.data.summary ?? existing.summary;
          const nextContent = parsed.data.contentMd ?? existing.content_md;
          const nextTags = parsed.data.tags ?? parseTags(existing.tags);
          const nextStatus = parsed.data.status ?? existing.status;
          const now = new Date().toISOString();

          db.prepare(`
            UPDATE documents
            SET collection_id = ?, title = ?, summary = ?, content_md = ?, tags = ?, status = ?, revision = ?, updated_by = ?, updated_at = ?
            WHERE id = ?
          `).run(
            nextCollectionId,
            nextTitle,
            nextSummary,
            nextContent,
            JSON.stringify(nextTags),
            nextStatus,
            nextRevision,
            claims.sub,
            now,
            docId
          );

          db.prepare(`
            INSERT INTO document_revisions (id, document_id, revision, title, content_md, change_note, edited_by, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            `rev_${crypto.randomUUID()}`,
            docId,
            nextRevision,
            nextTitle,
            nextContent,
            parsed.data.changeNote,
            claims.sub,
            now
          );

          const attCount = (db.prepare("SELECT COUNT(*) AS cnt FROM doc_attachments WHERE document_id = ?").get(docId) as {
            cnt: number;
          }).cnt;
          recordAudit(
            db,
            claims.sub,
            claims.email,
            "document.updated",
            "document",
            docId,
            `${nextTitle} (rev ${nextRevision})`
          );

          return sendJson(res, 200, {
            document: {
              id: docId,
              collectionId: nextCollectionId,
              collectionTitle: col.title,
              title: nextTitle,
              slug: existing.slug,
              summary: nextSummary,
              contentMd: nextContent,
              tags: nextTags,
              status: nextStatus,
              revision: nextRevision,
              attachmentCount: attCount,
              createdAt: existing.created_at,
              updatedAt: now
            }
          });
        }

        if (method === "DELETE") {
          const claims = requireAuth(req, res);
          if (!claims || !requireRoles(claims, ["admin", "editor"], res)) return;
          const existing = db.prepare("SELECT id, title FROM documents WHERE id = ?").get(docId) as
            | { id: string; title: string }
            | undefined;
          if (!existing) {
            return sendJson(res, 404, { error: "NotFound", message: "Document not found" });
          }
          db.prepare("DELETE FROM documents WHERE id = ?").run(docId);
          recordAudit(db, claims.sub, claims.email, "document.deleted", "document", docId, existing.title);
          return sendJson(res, 200, { deleted: true, id: docId });
        }
      }

      // Document Revisions
      const revMatch = pathname.match(/^\/api\/documents\/([^/]+)\/revisions$/);
      if (method === "GET" && revMatch) {
        const claims = requireAuth(req, res);
        if (!claims) return;
        const docId = decodeURIComponent(revMatch[1]);
        const revisions = db.prepare(`
          SELECT id, document_id AS documentId, revision, title, content_md AS contentMd, change_note AS changeNote, created_at AS createdAt
          FROM document_revisions WHERE document_id = ? ORDER BY revision DESC
        `).all(docId);
        return sendJson(res, 200, { revisions });
      }

      // Document Attachments (MinIO Object Metadata)
      const attMatch = pathname.match(/^\/api\/documents\/([^/]+)\/attachments$/);
      if (attMatch) {
        const docId = decodeURIComponent(attMatch[1]);
        if (method === "GET") {
          const claims = requireAuth(req, res);
          if (!claims) return;
          const attachments = db.prepare(`
            SELECT id, document_id AS documentId, bucket, object_key AS objectKey, filename, content_type AS contentType,
                   size_bytes AS sizeBytes, checksum_sha256 AS checksumSha256, created_at AS createdAt
            FROM doc_attachments WHERE document_id = ? ORDER BY created_at DESC
          `).all(docId);
          return sendJson(res, 200, { attachments });
        }
        if (method === "POST") {
          const claims = requireAuth(req, res);
          if (!claims || !requireRoles(claims, ["admin", "editor"], res)) return;
          const docExists = db.prepare("SELECT id FROM documents WHERE id = ?").get(docId);
          if (!docExists) {
            return sendJson(res, 404, { error: "NotFound", message: "Document not found" });
          }
          const raw = await readRawBody(req);
          const body = parseJsonBody(raw);
          const parsed = createAttachmentSchema.safeParse(body);
          if (!parsed.success) {
            return sendJson(res, 400, {
              error: "ValidationError",
              message: parsed.error.issues.map((i) => i.message).join("; ")
            });
          }
          let safeKey: string;
          try {
            safeKey = sanitizeObjectKey(parsed.data.objectKey);
          } catch (err) {
            return sendJson(res, 400, { error: "ValidationError", message: (err as Error).message });
          }

          const dupKey = db.prepare("SELECT id FROM doc_attachments WHERE object_key = ?").get(safeKey);
          if (dupKey) {
            return sendJson(res, 409, { error: "Conflict", message: `Object key '${safeKey}' already exists` });
          }

          const id = `att_${crypto.randomUUID()}`;
          const now = new Date().toISOString();
          db.prepare(`
            INSERT INTO doc_attachments (id, document_id, bucket, object_key, filename, content_type, size_bytes, checksum_sha256, uploaded_by, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `).run(
            id,
            docId,
            minioBucket,
            safeKey,
            parsed.data.filename,
            parsed.data.contentType,
            parsed.data.sizeBytes,
            parsed.data.checksumSha256,
            claims.sub,
            now
          );
          recordAudit(db, claims.sub, claims.email, "attachment.added", "attachment", id, `${minioBucket}/${safeKey}`);
          return sendJson(res, 201, {
            attachment: {
              id,
              documentId: docId,
              bucket: minioBucket,
              objectKey: safeKey,
              filename: parsed.data.filename,
              contentType: parsed.data.contentType,
              sizeBytes: parsed.data.sizeBytes,
              checksumSha256: parsed.data.checksumSha256,
              createdAt: now
            }
          });
        }
      }

      const attDeleteMatch = pathname.match(/^\/api\/documents\/([^/]+)\/attachments\/([^/]+)$/);
      if (method === "DELETE" && attDeleteMatch) {
        const claims = requireAuth(req, res);
        if (!claims || !requireRoles(claims, ["admin", "editor"], res)) return;
        const docId = decodeURIComponent(attDeleteMatch[1]);
        const attId = decodeURIComponent(attDeleteMatch[2]);
        const existing = db.prepare(
          "SELECT id, object_key FROM doc_attachments WHERE id = ? AND document_id = ?"
        ).get(attId, docId) as { id: string; object_key: string } | undefined;
        if (!existing) {
          return sendJson(res, 404, { error: "NotFound", message: "Attachment not found" });
        }
        db.prepare("DELETE FROM doc_attachments WHERE id = ?").run(attId);
        recordAudit(db, claims.sub, claims.email, "attachment.deleted", "attachment", attId, existing.object_key);
        return sendJson(res, 200, { deleted: true, id: attId });
      }

      // Inbound HMAC-SHA256 Doc-Sync Webhook
      if (method === "POST" && pathname === "/api/webhooks/doc-sync") {
        const raw = await readRawBody(req);
        const signatureHeader = req.headers["x-gs-signature"] as string | undefined;
        const timestampHeader = req.headers["x-gs-timestamp"] as string | undefined;
        const idempotencyKey = (req.headers["x-gs-idempotency-key"] as string | undefined) || "";
        const now = new Date().toISOString();

        const verification = verifyWebhookSignature({
          secret: webhookSecret,
          signatureHeader,
          timestampHeader,
          rawBody: raw,
          toleranceSeconds: Number(process.env.WEBHOOK_TOLERANCE_SECONDS ?? 300)
        });

        if (!verification.valid) {
          db.prepare(`
            INSERT INTO webhook_deliveries (id, direction, event_type, target_url, idempotency_key, signature, status_code, status, payload, response_note, created_at)
            VALUES (?, 'inbound', 'doc.sync', '/api/webhooks/doc-sync', ?, ?, 401, 'rejected', ?, ?, ?)
          `).run(
            `wh_${crypto.randomUUID()}`,
            idempotencyKey,
            signatureHeader || "",
            raw.slice(0, 4000),
            verification.reason || "Unauthorized signature",
            now
          );
          return sendJson(res, 401, {
            error: "Unauthorized",
            message: verification.reason || "Invalid HMAC-SHA256 webhook signature"
          });
        }

        const body = parseJsonBody(raw);
        const parsed = docSyncWebhookSchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, {
            error: "ValidationError",
            message: parsed.error.issues.map((i) => i.message).join("; ")
          });
        }

        if (idempotencyKey) {
          const prior = db.prepare(
            "SELECT id, response_note FROM webhook_deliveries WHERE direction = 'inbound' AND idempotency_key = ? AND status = 'accepted'"
          ).get(idempotencyKey) as { id: string; response_note: string } | undefined;
          if (prior) {
            return sendJson(res, 202, {
              accepted: true,
              deduplicated: true,
              deliveryId: prior.id,
              note: prior.response_note
            });
          }
        }

        const colSlug = slugify(parsed.data.collectionSlug);
        let col = db.prepare("SELECT id, title FROM collections WHERE slug = ?").get(colSlug) as
          | { id: string; title: string }
          | undefined;
        if (!col) {
          const newColId = `col_${crypto.randomUUID()}`;
          db.prepare(`
            INSERT INTO collections (id, title, slug, description, visibility, color, icon, created_by, created_at, updated_at)
            VALUES (?, ?, ?, 'Provisioned by HMAC doc-sync webhook', 'internal', '#6366f1', 'webhook', NULL, ?, ?)
          `).run(newColId, parsed.data.collectionSlug, colSlug, now, now);
          col = { id: newColId, title: parsed.data.collectionSlug };
        }

        const docSlug = slugify(parsed.data.docSlug);
        const existingDoc = db.prepare(
          "SELECT id, revision FROM documents WHERE collection_id = ? AND slug = ?"
        ).get(col.id, docSlug) as { id: string; revision: number } | undefined;

        let documentId: string;
        let revision: number;
        const nextStatus = parsed.data.event === "doc.archive" ? "archived" : parsed.data.status;

        if (existingDoc) {
          documentId = existingDoc.id;
          revision = existingDoc.revision + 1;
          db.prepare(`
            UPDATE documents SET title = ?, summary = ?, content_md = ?, tags = ?, status = ?, revision = ?, updated_at = ?
            WHERE id = ?
          `).run(
            parsed.data.title,
            parsed.data.summary,
            parsed.data.contentMd,
            JSON.stringify(parsed.data.tags),
            nextStatus,
            revision,
            now,
            documentId
          );
        } else {
          documentId = `doc_${crypto.randomUUID()}`;
          revision = 1;
          db.prepare(`
            INSERT INTO documents (id, collection_id, title, slug, summary, content_md, tags, status, revision, author_id, updated_by, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, NULL, ?, ?)
          `).run(
            documentId,
            col.id,
            parsed.data.title,
            docSlug,
            parsed.data.summary,
            parsed.data.contentMd,
            JSON.stringify(parsed.data.tags),
            nextStatus,
            now,
            now
          );
        }

        db.prepare(`
          INSERT INTO document_revisions (id, document_id, revision, title, content_md, change_note, edited_by, created_at)
          VALUES (?, ?, ?, ?, ?, ?, NULL, ?)
        `).run(
          `rev_${crypto.randomUUID()}`,
          documentId,
          revision,
          parsed.data.title,
          parsed.data.contentMd,
          `Webhook ${parsed.data.event} (${parsed.data.sourceSystem})`,
          now
        );

        const deliveryId = `wh_${crypto.randomUUID()}`;
        const note = `Synced ${docSlug} (rev ${revision}) via ${parsed.data.sourceSystem}`;
        db.prepare(`
          INSERT INTO webhook_deliveries (id, direction, event_type, target_url, idempotency_key, signature, status_code, status, payload, response_note, created_at)
          VALUES (?, 'inbound', ?, '/api/webhooks/doc-sync', ?, ?, 202, 'accepted', ?, ?, ?)
        `).run(deliveryId, parsed.data.event, idempotencyKey, signatureHeader || "", raw.slice(0, 8000), note, now);

        recordAudit(db, null, `${parsed.data.sourceSystem}@webhook`, `webhook.${parsed.data.event}`, "document", documentId, note);

        return sendJson(res, 202, {
          accepted: true,
          deduplicated: false,
          deliveryId,
          documentId,
          collectionId: col.id,
          revision
        });
      }

      // Outbound Signed Webhook Dispatch Preview (Admin/Editor)
      if (method === "POST" && pathname === "/api/webhooks/dispatch") {
        const claims = requireAuth(req, res);
        if (!claims || !requireRoles(claims, ["admin", "editor"], res)) return;
        const raw = await readRawBody(req);
        const body = parseJsonBody(raw);
        const parsed = triggerOutboundWebhookSchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, {
            error: "ValidationError",
            message: parsed.error.issues.map((i) => i.message).join("; ")
          });
        }
        const doc = db.prepare("SELECT id, title, slug, revision, status FROM documents WHERE id = ?").get(
          parsed.data.documentId
        ) as { id: string; title: string; slug: string; revision: number; status: string } | undefined;
        if (!doc) {
          return sendJson(res, 404, { error: "NotFound", message: "Document not found" });
        }

        const timestamp = String(Math.floor(Date.now() / 1000));
        const envelope = JSON.stringify({
          event: parsed.data.eventType,
          documentId: doc.id,
          slug: doc.slug,
          title: doc.title,
          revision: doc.revision,
          status: doc.status,
          emittedAt: new Date().toISOString()
        });
        const signature = signWebhookPayload(webhookSecret, timestamp, envelope);
        const idempotencyKey = `out_${crypto.randomUUID()}`;
        const deliveryId = `wh_${crypto.randomUUID()}`;
        const now = new Date().toISOString();

        db.prepare(`
          INSERT INTO webhook_deliveries (id, direction, event_type, target_url, idempotency_key, signature, status_code, status, payload, response_note, created_at)
          VALUES (?, 'outbound', ?, ?, ?, ?, 200, 'delivered', ?, ?, ?)
        `).run(
          deliveryId,
          parsed.data.eventType,
          parsed.data.targetUrl,
          idempotencyKey,
          signature,
          envelope,
          `Signed outbound envelope queued for ${parsed.data.targetUrl}`,
          now
        );

        recordAudit(
          db,
          claims.sub,
          claims.email,
          "webhook.outbound_dispatched",
          "document",
          doc.id,
          `${parsed.data.eventType} -> ${parsed.data.targetUrl}`
        );

        return sendJson(res, 201, {
          delivery: {
            id: deliveryId,
            direction: "outbound",
            eventType: parsed.data.eventType,
            targetUrl: parsed.data.targetUrl,
            idempotencyKey,
            signature,
            timestamp,
            statusCode: 200,
            status: "delivered",
            createdAt: now
          }
        });
      }

      // Webhook Deliveries & Audit Logs (Admin/Editor)
      if (method === "GET" && pathname === "/api/webhooks/deliveries") {
        const claims = requireAuth(req, res);
        if (!claims || !requireRoles(claims, ["admin", "editor"], res)) return;
        const deliveries = db.prepare(`
          SELECT id, direction, event_type AS eventType, target_url AS targetUrl, idempotency_key AS idempotencyKey,
                 signature, status_code AS statusCode, status, payload, response_note AS responseNote, created_at AS createdAt
          FROM webhook_deliveries ORDER BY created_at DESC LIMIT 60
        `).all();
        return sendJson(res, 200, { deliveries });
      }

      if (method === "GET" && pathname === "/api/audit-logs") {
        const claims = requireAuth(req, res);
        if (!claims || !requireRoles(claims, ["admin", "editor"], res)) return;
        const logs = db.prepare(`
          SELECT id, actor_id AS actorId, actor_email AS actorEmail, action, resource_type AS resourceType,
                 resource_id AS resourceId, details, created_at AS createdAt
          FROM audit_logs ORDER BY created_at DESC LIMIT 80
        `).all();
        return sendJson(res, 200, { logs });
      }

      if (pathname.startsWith("/api/")) {
        return sendJson(res, 404, { error: "NotFound", message: `Route ${method} ${pathname} not found` });
      }

      // Static frontend serving (with path traversal containment)
      if (fs.existsSync(staticDir)) {
        const requested = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
        const resolved = path.resolve(staticDir, requested);
        const rootPrefix = path.resolve(staticDir) + path.sep;
        if (resolved.startsWith(rootPrefix) && fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
          const ext = path.extname(resolved).toLowerCase();
          res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
          fs.createReadStream(resolved).pipe(res);
          return;
        }
        const indexPath = path.resolve(staticDir, "index.html");
        if (fs.existsSync(indexPath)) {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          fs.createReadStream(indexPath).pipe(res);
          return;
        }
      }

      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("GS Knowledge Vault & Docs Studio API is running. Run `npm run build` to serve the frontend UI.");
    } catch (err: unknown) {
      const error = err as Error & { statusCode?: number };
      const status = error.statusCode || 500;
      sendJson(res, status, {
        error: status === 500 ? "InternalServerError" : "RequestError",
        message: status === 500 ? "Unexpected server error" : error.message
      });
    }
  });

  await new Promise<void>((resolve) => {
    server.listen(port, "127.0.0.1", () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : port;

  return {
    server,
    port: actualPort,
    db,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          try {
            db.close();
          } catch {
            // ignore
          }
          if (err) reject(err);
          else resolve();
        });
      })
  };
}

const isMain =
  process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isMain) {
  startServer().then(({ port }) => {
    console.log(`[gs-knowledge-vault] listening on http://127.0.0.1:${port}`);
  });
}
