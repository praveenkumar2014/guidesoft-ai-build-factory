import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { initDatabase } from "./shared/db";
import {
  generateWebhookSecret,
  hashPassword,
  hasRole,
  maskWebhookSecret,
  matchEventPattern,
  signJwt,
  signWebhookPayload,
  verifyJwt,
  verifyPassword,
  verifyWebhookSignature,
  type JwtPayload,
  type Role
} from "./shared/security";
import {
  createSubscriptionSchema,
  deliveryFilterSchema,
  loginSchema,
  publishEventSchema,
  registerSchema,
  updateSubscriptionSchema,
  updateUserRoleSchema
} from "./shared/validation";

export interface ServerConfig {
  port?: number;
  host?: string;
  dbPath?: string;
  jwtSecret?: string;
  inboundSecret?: string;
  webhookTimeoutMs?: number;
  replayWindowSec?: number;
  seed?: boolean;
  staticDir?: string;
}

export interface AppServerHandle {
  server: http.Server;
  db: DatabaseSync;
  port: number;
  baseUrl: string;
  close: () => Promise<void>;
}

interface SubRow {
  id: string;
  name: string;
  target_url: string;
  description: string;
  event_patterns: string;
  custom_headers: string;
  signing_secret: string;
  max_retries: number;
  active: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

interface DeliveryRow {
  id: string;
  event_id: string;
  subscription_id: string;
  event_type: string;
  target_url: string;
  status: "pending" | "delivered" | "failed" | "dead_letter";
  attempt_count: number;
  max_retries: number;
  response_status: number | null;
  response_body: string;
  request_headers: string;
  signature_header: string;
  latency_ms: number;
  error_message: string;
  next_retry_at: string | null;
  last_attempt_at: string;
  created_at: string;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon"
};

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY"
  });
  res.end(payload);
}

async function readRawBody(req: http.IncomingMessage, maxBytes = 2 * 1024 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error("Payload too large"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", (err) => reject(err));
  });
}

function parseJsonSafe<T = Record<string, unknown>>(raw: string): T | null {
  if (!raw.trim()) return {} as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function mapSubscription(row: SubRow) {
  return {
    id: row.id,
    name: row.name,
    targetUrl: row.target_url,
    description: row.description,
    eventPatterns: JSON.parse(row.event_patterns) as string[],
    customHeaders: JSON.parse(row.custom_headers) as Record<string, string>,
    maskedSecret: maskWebhookSecret(row.signing_secret),
    maxRetries: row.max_retries,
    active: Boolean(row.active),
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapDelivery(row: DeliveryRow) {
  return {
    id: row.id,
    eventId: row.event_id,
    subscriptionId: row.subscription_id,
    eventType: row.event_type,
    targetUrl: row.target_url,
    status: row.status,
    attemptCount: row.attempt_count,
    maxRetries: row.max_retries,
    responseStatus: row.response_status,
    responseBody: row.response_body,
    requestHeaders: JSON.parse(row.request_headers) as Record<string, string>,
    signatureHeader: row.signature_header,
    latencyMs: row.latency_ms,
    errorMessage: row.error_message,
    nextRetryAt: row.next_retry_at,
    lastAttemptAt: row.last_attempt_at,
    createdAt: row.created_at
  };
}

export async function createAppServer(config: ServerConfig = {}): Promise<AppServerHandle> {
  const desiredPort = config.port ?? Number(process.env.PORT || 4107);
  const host = config.host ?? "127.0.0.1";
  const jwtSecret = config.jwtSecret ?? process.env.JWT_SECRET ?? "gs-webhook-relay-dev-jwt-secret-change-me";
  const inboundSecret =
    config.inboundSecret ?? process.env.INBOUND_WEBHOOK_SECRET ?? "whsec_gs_inbound_default_signing_secret";
  const webhookTimeoutMs = config.webhookTimeoutMs ?? Number(process.env.WEBHOOK_TIMEOUT_MS || 4000);
  const replayWindowSec = config.replayWindowSec ?? Number(process.env.WEBHOOK_REPLAY_WINDOW_SEC || 300);
  const staticDir =
    config.staticDir ?? path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../dist/client");

  const db = initDatabase({
    dbPath: config.dbPath,
    port: desiredPort === 0 ? 4107 : desiredPort,
    seed: config.seed
  });

  function writeAudit(
    actor: Pick<JwtPayload, "sub" | "email" | "role"> | null,
    action: string,
    resourceType: string,
    resourceId: string,
    details: Record<string, unknown> = {}
  ): void {
    db.prepare(`
      INSERT INTO audit_logs (id, actor_id, actor_email, actor_role, action, resource_type, resource_id, details, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      `aud_${crypto.randomUUID().slice(0, 12)}`,
      actor?.sub ?? null,
      actor?.email ?? "system",
      actor?.role ?? "system",
      action,
      resourceType,
      resourceId,
      JSON.stringify(details),
      new Date().toISOString()
    );
  }

  function requireAuth(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    minRole: Role = "viewer"
  ): JwtPayload | null {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      sendJson(res, 401, { error: "Authentication required" });
      return null;
    }
    const token = authHeader.slice(7).trim();
    const payload = verifyJwt(token, jwtSecret);
    if (!payload) {
      sendJson(res, 401, { error: "Invalid or expired token" });
      return null;
    }
    if (!hasRole(payload.role, minRole)) {
      sendJson(res, 403, { error: `Forbidden: requires '${minRole}' role or higher` });
      return null;
    }
    return payload;
  }

  async function executeDeliveryAttempt(params: {
    deliveryId: string;
    eventId: string;
    eventType: string;
    envelopeJson: string;
    sub: SubRow;
    attemptCount: number;
  }) {
    const { deliveryId, eventId, eventType, envelopeJson, sub, attemptCount } = params;
    const signed = signWebhookPayload(envelopeJson, sub.signing_secret);
    const customHeaders = JSON.parse(sub.custom_headers) as Record<string, string>;
    const requestHeaders: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": "GS-Webhook-Relay/1.0",
      "X-GS-Event-Id": eventId,
      "X-GS-Event-Type": eventType,
      "X-GS-Subscription-Id": sub.id,
      "X-GS-Timestamp": String(signed.timestamp),
      "X-GS-Signature": signed.header,
      ...customHeaders
    };

    const startedAt = Date.now();
    let status: "delivered" | "failed" | "dead_letter" = "dead_letter";
    let responseStatus: number | null = null;
    let responseBody = "";
    let errorMessage = "";

    try {
      const response = await fetch(sub.target_url, {
        method: "POST",
        headers: requestHeaders,
        body: envelopeJson,
        signal: AbortSignal.timeout(webhookTimeoutMs)
      });
      responseStatus = response.status;
      responseBody = (await response.text()).slice(0, 1024);
      if (response.ok) {
        status = "delivered";
      } else {
        status = attemptCount >= sub.max_retries ? "dead_letter" : "failed";
        errorMessage = `HTTP ${response.status} from target`;
      }
    } catch (err) {
      status = attemptCount >= sub.max_retries ? "dead_letter" : "failed";
      errorMessage = err instanceof Error ? err.message : "Delivery request failed";
    }

    const latencyMs = Date.now() - startedAt;
    const now = new Date().toISOString();

    const existing = db.prepare("SELECT id FROM delivery_attempts WHERE id = ?").get(deliveryId) as
      | { id: string }
      | undefined;

    if (existing) {
      db.prepare(`
        UPDATE delivery_attempts
        SET target_url = ?, status = ?, attempt_count = ?, response_status = ?,
            response_body = ?, request_headers = ?, signature_header = ?,
            latency_ms = ?, error_message = ?, last_attempt_at = ?
        WHERE id = ?
      `).run(
        sub.target_url,
        status,
        attemptCount,
        responseStatus,
        responseBody,
        JSON.stringify(requestHeaders),
        signed.header,
        latencyMs,
        errorMessage,
        now,
        deliveryId
      );
    } else {
      db.prepare(`
        INSERT INTO delivery_attempts (
          id, event_id, subscription_id, event_type, target_url, status,
          attempt_count, max_retries, response_status, response_body,
          request_headers, signature_header, latency_ms, error_message,
          next_retry_at, last_attempt_at, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        deliveryId,
        eventId,
        sub.id,
        eventType,
        sub.target_url,
        status,
        attemptCount,
        sub.max_retries,
        responseStatus,
        responseBody,
        JSON.stringify(requestHeaders),
        signed.header,
        latencyMs,
        errorMessage,
        null,
        now,
        now
      );
    }

    const updated = db.prepare("SELECT * FROM delivery_attempts WHERE id = ?").get(deliveryId) as unknown as DeliveryRow;
    return mapDelivery(updated);
  }

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "127.0.0.1"}`);
    const pathname = reqUrl.pathname;
    const method = (req.method || "GET").toUpperCase();

    // CORS headers for local Vite dev
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type,Authorization,X-GS-Signature,X-GS-Event-Type,X-GS-Source,X-GS-Subscription-Id,X-Simulate-Failure"
    );
    if (method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    try {
      // 1. Health Check
      if (method === "GET" && pathname === "/api/health") {
        const subCount = (db.prepare("SELECT COUNT(*) AS cnt FROM webhook_subscriptions").get() as { cnt: number }).cnt;
        return sendJson(res, 200, {
          status: "ok",
          service: "gs-webhook-relay",
          database: "gs_gs_webhook_relay",
          subscriptions: subCount,
          timestamp: new Date().toISOString()
        });
      }

      // 2. Auth: Register
      if (method === "POST" && pathname === "/api/auth/register") {
        const raw = await readRawBody(req);
        const body = parseJsonSafe(raw);
        if (!body) return sendJson(res, 400, { error: "Malformed JSON body" });
        const parsed = registerSchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, { error: parsed.error.issues[0]?.message || "Validation error" });
        }

        const email = parsed.data.email.toLowerCase();
        const exists = db.prepare("SELECT id FROM users WHERE email = ?").get(email) as { id: string } | undefined;
        if (exists) return sendJson(res, 409, { error: "Email already registered" });

        const totalUsers = (db.prepare("SELECT COUNT(*) AS cnt FROM users").get() as { cnt: number }).cnt;
        const role: Role = totalUsers === 0 ? "admin" : "viewer";
        const id = `usr_${crypto.randomUUID().slice(0, 12)}`;
        const now = new Date().toISOString();

        db.prepare(
          "INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)"
        ).run(id, email, parsed.data.name, hashPassword(parsed.data.password), role, now);

        const user = { id, email, name: parsed.data.name, role, createdAt: now };
        const token = signJwt({ sub: id, email, name: parsed.data.name, role }, jwtSecret);
        writeAudit({ sub: id, email, role }, "user.registered", "user", id, { role });
        return sendJson(res, 201, { user, token });
      }

      // 3. Auth: Login
      if (method === "POST" && pathname === "/api/auth/login") {
        const raw = await readRawBody(req);
        const body = parseJsonSafe(raw);
        if (!body) return sendJson(res, 400, { error: "Malformed JSON body" });
        const parsed = loginSchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, { error: parsed.error.issues[0]?.message || "Validation error" });
        }

        const email = parsed.data.email.toLowerCase();
        const row = db.prepare("SELECT * FROM users WHERE email = ?").get(email) as
          | { id: string; email: string; name: string; password_hash: string; role: Role; created_at: string }
          | undefined;

        if (!row || !verifyPassword(parsed.data.password, row.password_hash)) {
          return sendJson(res, 401, { error: "Invalid email or password" });
        }

        const token = signJwt({ sub: row.id, email: row.email, name: row.name, role: row.role }, jwtSecret);
        return sendJson(res, 200, {
          user: { id: row.id, email: row.email, name: row.name, role: row.role, createdAt: row.created_at },
          token
        });
      }

      // 4. Auth: Me
      if (method === "GET" && pathname === "/api/auth/me") {
        const actor = requireAuth(req, res, "viewer");
        if (!actor) return;
        const row = db
          .prepare("SELECT id, email, name, role, created_at FROM users WHERE id = ?")
          .get(actor.sub) as { id: string; email: string; name: string; role: Role; created_at: string } | undefined;
        if (!row) return sendJson(res, 401, { error: "User not found" });
        return sendJson(res, 200, {
          user: { id: row.id, email: row.email, name: row.name, role: row.role, createdAt: row.created_at }
        });
      }

      // 5. Admin: List Users
      if (method === "GET" && pathname === "/api/users") {
        const actor = requireAuth(req, res, "admin");
        if (!actor) return;
        const rows = db
          .prepare("SELECT id, email, name, role, created_at FROM users ORDER BY created_at ASC")
          .all() as Array<{ id: string; email: string; name: string; role: Role; created_at: string }>;
        return sendJson(res, 200, {
          users: rows.map((r) => ({ id: r.id, email: r.email, name: r.name, role: r.role, createdAt: r.created_at }))
        });
      }

      // 6. Admin: Update User Role
      const userRoleMatch = pathname.match(/^\/api\/users\/([^/]+)\/role$/);
      if (method === "PATCH" && userRoleMatch) {
        const actor = requireAuth(req, res, "admin");
        if (!actor) return;
        const targetId = decodeURIComponent(userRoleMatch[1]);
        const raw = await readRawBody(req);
        const body = parseJsonSafe(raw);
        if (!body) return sendJson(res, 400, { error: "Malformed JSON body" });
        const parsed = updateUserRoleSchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, { error: parsed.error.issues[0]?.message || "Invalid role" });
        }

        const existing = db.prepare("SELECT id FROM users WHERE id = ?").get(targetId) as { id: string } | undefined;
        if (!existing) return sendJson(res, 404, { error: "User not found" });

        db.prepare("UPDATE users SET role = ? WHERE id = ?").run(parsed.data.role, targetId);
        const updated = db
          .prepare("SELECT id, email, name, role, created_at FROM users WHERE id = ?")
          .get(targetId) as { id: string; email: string; name: string; role: Role; created_at: string };
        writeAudit(actor, "user.role_updated", "user", targetId, { role: parsed.data.role });
        return sendJson(res, 200, {
          user: {
            id: updated.id,
            email: updated.email,
            name: updated.name,
            role: updated.role,
            createdAt: updated.created_at
          }
        });
      }

      // 7. Metrics Summary
      if (method === "GET" && pathname === "/api/metrics") {
        const actor = requireAuth(req, res, "viewer");
        if (!actor) return;

        const totalSubs = (db.prepare("SELECT COUNT(*) AS cnt FROM webhook_subscriptions").get() as { cnt: number }).cnt;
        const activeSubs = (
          db.prepare("SELECT COUNT(*) AS cnt FROM webhook_subscriptions WHERE active = 1").get() as { cnt: number }
        ).cnt;
        const totalEvents = (db.prepare("SELECT COUNT(*) AS cnt FROM events").get() as { cnt: number }).cnt;
        const totalDeliveries = (db.prepare("SELECT COUNT(*) AS cnt FROM delivery_attempts").get() as { cnt: number })
          .cnt;
        const deliveredCount = (
          db.prepare("SELECT COUNT(*) AS cnt FROM delivery_attempts WHERE status = 'delivered'").get() as {
            cnt: number;
          }
        ).cnt;
        const dlqCount = (
          db
            .prepare("SELECT COUNT(*) AS cnt FROM delivery_attempts WHERE status IN ('dead_letter', 'failed')")
            .get() as { cnt: number }
        ).cnt;
        const avgLatencyRow = db
          .prepare("SELECT COALESCE(AVG(latency_ms), 0) AS avg_ms FROM delivery_attempts")
          .get() as { avg_ms: number };
        const inboundVerified = (
          db.prepare("SELECT COUNT(*) AS cnt FROM inbound_webhooks WHERE verified = 1").get() as { cnt: number }
        ).cnt;

        const successRate = totalDeliveries > 0 ? Math.round((deliveredCount / totalDeliveries) * 1000) / 10 : 100;

        return sendJson(res, 200, {
          totalSubscriptions: totalSubs,
          activeSubscriptions: activeSubs,
          totalEvents,
          totalDeliveries,
          deliveredCount,
          dlqCount,
          successRate,
          avgLatencyMs: Math.round(avgLatencyRow.avg_ms),
          inboundVerified
        });
      }

      // 8. Subscriptions: List
      if (method === "GET" && pathname === "/api/subscriptions") {
        const actor = requireAuth(req, res, "viewer");
        if (!actor) return;
        const rows = db
          .prepare("SELECT * FROM webhook_subscriptions ORDER BY created_at DESC")
          .all() as unknown as SubRow[];
        return sendJson(res, 200, { subscriptions: rows.map(mapSubscription) });
      }

      // 9. Subscriptions: Create
      if (method === "POST" && pathname === "/api/subscriptions") {
        const actor = requireAuth(req, res, "editor");
        if (!actor) return;
        const raw = await readRawBody(req);
        const body = parseJsonSafe(raw);
        if (!body) return sendJson(res, 400, { error: "Malformed JSON body" });
        const parsed = createSubscriptionSchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, { error: parsed.error.issues[0]?.message || "Validation error" });
        }

        const id = `sub_${crypto.randomUUID().slice(0, 12)}`;
        const signingSecret = generateWebhookSecret();
        const now = new Date().toISOString();
        const d = parsed.data;

        db.prepare(`
          INSERT INTO webhook_subscriptions (
            id, name, target_url, description, event_patterns, custom_headers,
            signing_secret, max_retries, active, created_by, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          id,
          d.name,
          d.targetUrl,
          d.description,
          JSON.stringify(d.eventPatterns),
          JSON.stringify(d.customHeaders),
          signingSecret,
          d.maxRetries,
          d.active ? 1 : 0,
          actor.sub,
          now,
          now
        );

        const created = db.prepare("SELECT * FROM webhook_subscriptions WHERE id = ?").get(id) as unknown as SubRow;
        writeAudit(actor, "subscription.created", "webhook_subscription", id, {
          name: d.name,
          targetUrl: d.targetUrl
        });
        return sendJson(res, 201, {
          subscription: mapSubscription(created),
          signingSecret
        });
      }

      // 10. Subscriptions: Update
      const subIdMatch = pathname.match(/^\/api\/subscriptions\/([^/]+)$/);
      if (method === "PATCH" && subIdMatch) {
        const actor = requireAuth(req, res, "editor");
        if (!actor) return;
        const subId = decodeURIComponent(subIdMatch[1]);
        const existing = db
          .prepare("SELECT * FROM webhook_subscriptions WHERE id = ?")
          .get(subId) as unknown as SubRow | undefined;
        if (!existing) return sendJson(res, 404, { error: "Subscription not found" });

        const raw = await readRawBody(req);
        const body = parseJsonSafe(raw);
        if (!body) return sendJson(res, 400, { error: "Malformed JSON body" });
        const parsed = updateSubscriptionSchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, { error: parsed.error.issues[0]?.message || "Validation error" });
        }

        const d = parsed.data;
        const now = new Date().toISOString();
        db.prepare(`
          UPDATE webhook_subscriptions
          SET name = ?, target_url = ?, description = ?, event_patterns = ?,
              custom_headers = ?, max_retries = ?, active = ?, updated_at = ?
          WHERE id = ?
        `).run(
          d.name ?? existing.name,
          d.targetUrl ?? existing.target_url,
          d.description ?? existing.description,
          d.eventPatterns ? JSON.stringify(d.eventPatterns) : existing.event_patterns,
          d.customHeaders ? JSON.stringify(d.customHeaders) : existing.custom_headers,
          d.maxRetries ?? existing.max_retries,
          d.active !== undefined ? (d.active ? 1 : 0) : existing.active,
          now,
          subId
        );

        const updated = db.prepare("SELECT * FROM webhook_subscriptions WHERE id = ?").get(subId) as unknown as SubRow;
        writeAudit(actor, "subscription.updated", "webhook_subscription", subId, {
          active: Boolean(updated.active),
          targetUrl: updated.target_url
        });
        return sendJson(res, 200, { subscription: mapSubscription(updated) });
      }

      // 11. Subscriptions: Rotate Signing Secret
      const subRotateMatch = pathname.match(/^\/api\/subscriptions\/([^/]+)\/rotate-secret$/);
      if (method === "POST" && subRotateMatch) {
        const actor = requireAuth(req, res, "editor");
        if (!actor) return;
        const subId = decodeURIComponent(subRotateMatch[1]);
        const existing = db
          .prepare("SELECT * FROM webhook_subscriptions WHERE id = ?")
          .get(subId) as unknown as SubRow | undefined;
        if (!existing) return sendJson(res, 404, { error: "Subscription not found" });

        const newSecret = generateWebhookSecret();
        const now = new Date().toISOString();
        db.prepare("UPDATE webhook_subscriptions SET signing_secret = ?, updated_at = ? WHERE id = ?").run(
          newSecret,
          now,
          subId
        );

        const updated = db.prepare("SELECT * FROM webhook_subscriptions WHERE id = ?").get(subId) as unknown as SubRow;
        writeAudit(actor, "subscription.secret_rotated", "webhook_subscription", subId);
        return sendJson(res, 200, {
          subscription: mapSubscription(updated),
          signingSecret: newSecret
        });
      }

      // 12. Subscriptions: Delete (Admin only)
      if (method === "DELETE" && subIdMatch) {
        const actor = requireAuth(req, res, "admin");
        if (!actor) return;
        const subId = decodeURIComponent(subIdMatch[1]);
        const existing = db.prepare("SELECT id, name FROM webhook_subscriptions WHERE id = ?").get(subId) as
          | { id: string; name: string }
          | undefined;
        if (!existing) return sendJson(res, 404, { error: "Subscription not found" });

        db.prepare("DELETE FROM webhook_subscriptions WHERE id = ?").run(subId);
        writeAudit(actor, "subscription.deleted", "webhook_subscription", subId, { name: existing.name });
        return sendJson(res, 200, { deleted: true, id: subId });
      }

      // 13. Events: List
      if (method === "GET" && pathname === "/api/events") {
        const actor = requireAuth(req, res, "viewer");
        if (!actor) return;
        const rows = db.prepare("SELECT * FROM events ORDER BY created_at DESC LIMIT 100").all() as Array<{
          id: string;
          event_type: string;
          source: string;
          idempotency_key: string | null;
          payload: string;
          published_by: string | null;
          matched_subscriptions: number;
          created_at: string;
        }>;
        return sendJson(res, 200, {
          events: rows.map((r) => ({
            id: r.id,
            eventType: r.event_type,
            source: r.source,
            idempotencyKey: r.idempotency_key,
            payload: JSON.parse(r.payload),
            publishedBy: r.published_by,
            matchedSubscriptions: r.matched_subscriptions,
            createdAt: r.created_at
          }))
        });
      }

      // 14. Events: Publish + Fan-out HMAC-signed Webhook Deliveries
      if (method === "POST" && pathname === "/api/events/publish") {
        const actor = requireAuth(req, res, "editor");
        if (!actor) return;
        const raw = await readRawBody(req);
        const body = parseJsonSafe(raw);
        if (!body) return sendJson(res, 400, { error: "Malformed JSON body" });
        const parsed = publishEventSchema.safeParse(body);
        if (!parsed.success) {
          return sendJson(res, 400, { error: parsed.error.issues[0]?.message || "Validation error" });
        }

        const d = parsed.data;
        if (d.idempotencyKey) {
          const dup = db
            .prepare("SELECT * FROM events WHERE idempotency_key = ?")
            .get(d.idempotencyKey) as { id: string; event_type: string; matched_subscriptions: number } | undefined;
          if (dup) {
            return sendJson(res, 200, {
              eventId: dup.id,
              eventType: dup.event_type,
              matchedSubscriptions: dup.matched_subscriptions,
              deduplicated: true,
              deliveries: []
            });
          }
        }

        const activeSubs = db
          .prepare("SELECT * FROM webhook_subscriptions WHERE active = 1")
          .all() as unknown as SubRow[];
        const matchedSubs = activeSubs.filter((sub) => {
          const patterns = JSON.parse(sub.event_patterns) as string[];
          return patterns.some((p) => matchEventPattern(p, d.eventType));
        });

        const eventId = `evt_${crypto.randomUUID().slice(0, 12)}`;
        const now = new Date().toISOString();

        db.prepare(`
          INSERT INTO events (id, event_type, source, idempotency_key, payload, published_by, matched_subscriptions, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          eventId,
          d.eventType,
          d.source,
          d.idempotencyKey ?? null,
          JSON.stringify(d.payload),
          actor.sub,
          matchedSubs.length,
          now
        );

        const envelopeJson = JSON.stringify({
          id: eventId,
          type: d.eventType,
          source: d.source,
          createdAt: now,
          data: d.payload
        });

        const deliveries = await Promise.all(
          matchedSubs.map((sub) =>
            executeDeliveryAttempt({
              deliveryId: `dlv_${crypto.randomUUID().slice(0, 12)}`,
              eventId,
              eventType: d.eventType,
              envelopeJson,
              sub,
              attemptCount: 1
            })
          )
        );

        writeAudit(actor, "event.published", "event", eventId, {
          eventType: d.eventType,
          matchedSubscriptions: matchedSubs.length
        });

        return sendJson(res, 201, {
          eventId,
          eventType: d.eventType,
          matchedSubscriptions: matchedSubs.length,
          deduplicated: false,
          deliveries
        });
      }

      // 15. Deliveries Ledger
      if (method === "GET" && pathname === "/api/deliveries") {
        const actor = requireAuth(req, res, "viewer");
        if (!actor) return;
        const parsed = deliveryFilterSchema.safeParse({
          status: reqUrl.searchParams.get("status") ?? undefined,
          subscriptionId: reqUrl.searchParams.get("subscriptionId") ?? undefined,
          eventType: reqUrl.searchParams.get("eventType") ?? undefined,
          limit: reqUrl.searchParams.get("limit") ?? undefined
        });
        if (!parsed.success) {
          return sendJson(res, 400, { error: "Invalid delivery query parameters" });
        }

        const filters = parsed.data;
        const conditions: string[] = [];
        const args: Array<string | number> = [];

        if (filters.status !== "all") {
          conditions.push("status = ?");
          args.push(filters.status);
        }
        if (filters.subscriptionId) {
          conditions.push("subscription_id = ?");
          args.push(filters.subscriptionId);
        }
        if (filters.eventType) {
          conditions.push("event_type LIKE ?");
          args.push(`%${filters.eventType}%`);
        }

        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
        args.push(filters.limit);

        const rows = db
          .prepare(`SELECT * FROM delivery_attempts ${whereClause} ORDER BY last_attempt_at DESC LIMIT ?`)
          .all(...args) as unknown as DeliveryRow[];

        return sendJson(res, 200, { deliveries: rows.map(mapDelivery) });
      }

      // 16. DLQ Listing
      if (method === "GET" && pathname === "/api/dlq") {
        const actor = requireAuth(req, res, "viewer");
        if (!actor) return;
        const rows = db
          .prepare(
            "SELECT * FROM delivery_attempts WHERE status IN ('dead_letter', 'failed') ORDER BY last_attempt_at DESC LIMIT 100"
          )
          .all() as unknown as DeliveryRow[];
        return sendJson(res, 200, { deliveries: rows.map(mapDelivery) });
      }

      // 17. Retry Single Delivery (DLQ Retry)
      const retryMatch = pathname.match(/^\/api\/deliveries\/([^/]+)\/retry$/);
      if (method === "POST" && retryMatch) {
        const actor = requireAuth(req, res, "editor");
        if (!actor) return;
        const deliveryId = decodeURIComponent(retryMatch[1]);
        const delivery = db
          .prepare("SELECT * FROM delivery_attempts WHERE id = ?")
          .get(deliveryId) as unknown as DeliveryRow | undefined;
        if (!delivery) return sendJson(res, 404, { error: "Delivery attempt not found" });

        const sub = db
          .prepare("SELECT * FROM webhook_subscriptions WHERE id = ?")
          .get(delivery.subscription_id) as unknown as SubRow | undefined;
        const evt = db.prepare("SELECT * FROM events WHERE id = ?").get(delivery.event_id) as
          | { id: string; event_type: string; source: string; payload: string; created_at: string }
          | undefined;

        if (!sub || !evt) {
          return sendJson(res, 404, { error: "Parent subscription or event no longer exists" });
        }

        const envelopeJson = JSON.stringify({
          id: evt.id,
          type: evt.event_type,
          source: evt.source,
          retriedAt: new Date().toISOString(),
          data: JSON.parse(evt.payload)
        });

        const updated = await executeDeliveryAttempt({
          deliveryId: delivery.id,
          eventId: evt.id,
          eventType: evt.event_type,
          envelopeJson,
          sub,
          attemptCount: delivery.attempt_count + 1
        });

        writeAudit(actor, "delivery.retried", "delivery_attempt", delivery.id, {
          status: updated.status,
          attemptCount: updated.attemptCount
        });

        return sendJson(res, 200, { delivery: updated });
      }

      // 18. Retry All DLQ Deliveries
      if (method === "POST" && pathname === "/api/dlq/retry-all") {
        const actor = requireAuth(req, res, "editor");
        if (!actor) return;

        const dlqRows = db
          .prepare("SELECT * FROM delivery_attempts WHERE status IN ('dead_letter', 'failed')")
          .all() as unknown as DeliveryRow[];

        const results = [];
        for (const row of dlqRows) {
          const sub = db
            .prepare("SELECT * FROM webhook_subscriptions WHERE id = ?")
            .get(row.subscription_id) as unknown as SubRow | undefined;
          const evt = db.prepare("SELECT * FROM events WHERE id = ?").get(row.event_id) as
            | { id: string; event_type: string; source: string; payload: string }
            | undefined;
          if (!sub || !evt) continue;

          const envelopeJson = JSON.stringify({
            id: evt.id,
            type: evt.event_type,
            source: evt.source,
            retriedAt: new Date().toISOString(),
            data: JSON.parse(evt.payload)
          });

          results.push(
            await executeDeliveryAttempt({
              deliveryId: row.id,
              eventId: evt.id,
              eventType: evt.event_type,
              envelopeJson,
              sub,
              attemptCount: row.attempt_count + 1
            })
          );
        }

        writeAudit(actor, "dlq.retry_all", "delivery_attempt", "batch", { count: results.length });
        return sendJson(res, 200, { retriedCount: results.length, deliveries: results });
      }

      // 19. Inbound Webhook Verification Endpoint (Public, HMAC-SHA256 authenticated)
      if (method === "POST" && pathname === "/api/webhooks/inbound") {
        const rawBody = await readRawBody(req);
        const signatureHeader =
          (req.headers["x-gs-signature"] as string | undefined) ||
          (req.headers["x-hub-signature-256"] as string | undefined);
        const subscriptionId = req.headers["x-gs-subscription-id"] as string | undefined;
        const eventTypeHeader = (req.headers["x-gs-event-type"] as string | undefined) || "inbound.webhook";
        const sourceHeader = (req.headers["x-gs-source"] as string | undefined) || "external";

        let secretToUse = inboundSecret;
        let matchedSubId: string | null = null;
        if (subscriptionId) {
          const sub = db
            .prepare("SELECT id, signing_secret FROM webhook_subscriptions WHERE id = ?")
            .get(subscriptionId) as { id: string; signing_secret: string } | undefined;
          if (sub) {
            secretToUse = sub.signing_secret;
            matchedSubId = sub.id;
          }
        }

        const verifyResult = verifyWebhookSignature(rawBody, signatureHeader, secretToUse, replayWindowSec);
        const inboundId = `inb_${crypto.randomUUID().slice(0, 12)}`;
        const now = new Date().toISOString();
        const parsedBody = parseJsonSafe(rawBody) ?? { raw: rawBody };

        db.prepare(`
          INSERT INTO inbound_webhooks (
            id, source, subscription_id, event_type, signature_header,
            verified, verification_reason, payload, headers, received_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          inboundId,
          sourceHeader,
          matchedSubId,
          eventTypeHeader,
          signatureHeader || "",
          verifyResult.valid ? 1 : 0,
          verifyResult.reason || "verified",
          JSON.stringify(parsedBody),
          JSON.stringify({
            "x-gs-event-type": eventTypeHeader,
            "x-gs-source": sourceHeader,
            "x-gs-subscription-id": subscriptionId || null
          }),
          now
        );

        if (!verifyResult.valid) {
          return sendJson(res, 401, {
            accepted: false,
            verified: false,
            inboundId,
            error: verifyResult.reason || "Invalid HMAC signature"
          });
        }

        return sendJson(res, 202, {
          accepted: true,
          verified: true,
          inboundId,
          eventType: eventTypeHeader,
          timestamp: verifyResult.timestamp ?? null,
          receivedAt: now
        });
      }

      // 20. Inbound Webhook Simulator Helper (Editor+ only, signs on server to demonstrate 202 vs 401 without exposing secret)
      if (method === "POST" && pathname === "/api/webhooks/inbound/simulate") {
        const actor = requireAuth(req, res, "editor");
        if (!actor) return;
        const raw = await readRawBody(req);
        const body = parseJsonSafe<{
          eventType?: string;
          source?: string;
          payload?: Record<string, unknown>;
          tamperSignature?: boolean;
        }>(raw);
        if (!body) return sendJson(res, 400, { error: "Malformed JSON body" });

        const eventType = body.eventType || "stripe.invoice.paid";
        const source = body.source || "simulator";
        const payloadObj = body.payload || { invoiceId: "INV-2026-01", amount: 9900, currency: "USD" };
        const rawPayload = JSON.stringify(payloadObj);
        const signed = signWebhookPayload(rawPayload, inboundSecret);
        const headerToSend = body.tamperSignature
          ? `t=${signed.timestamp},v1=${"0".repeat(64)}`
          : signed.header;

        const verifyResult = verifyWebhookSignature(rawPayload, headerToSend, inboundSecret, replayWindowSec);
        const inboundId = `inb_${crypto.randomUUID().slice(0, 12)}`;
        const now = new Date().toISOString();

        db.prepare(`
          INSERT INTO inbound_webhooks (
            id, source, subscription_id, event_type, signature_header,
            verified, verification_reason, payload, headers, received_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(
          inboundId,
          source,
          null,
          eventType,
          headerToSend,
          verifyResult.valid ? 1 : 0,
          verifyResult.reason || "verified",
          rawPayload,
          JSON.stringify({ simulatedBy: actor.email }),
          now
        );

        writeAudit(actor, "inbound.simulated", "inbound_webhook", inboundId, {
          verified: verifyResult.valid,
          tamperSignature: Boolean(body.tamperSignature)
        });

        return sendJson(res, verifyResult.valid ? 202 : 401, {
          accepted: verifyResult.valid,
          verified: verifyResult.valid,
          inboundId,
          signatureHeader: headerToSend,
          reason: verifyResult.reason || "verified"
        });
      }

      // 21. Inbound Webhook Receipts List
      if (method === "GET" && pathname === "/api/webhooks/inbound") {
        const actor = requireAuth(req, res, "viewer");
        if (!actor) return;
        const rows = db
          .prepare("SELECT * FROM inbound_webhooks ORDER BY received_at DESC LIMIT 50")
          .all() as Array<{
          id: string;
          source: string;
          subscription_id: string | null;
          event_type: string;
          signature_header: string;
          verified: number;
          verification_reason: string;
          payload: string;
          headers: string;
          received_at: string;
        }>;

        return sendJson(res, 200, {
          inbound: rows.map((r) => ({
            id: r.id,
            source: r.source,
            subscriptionId: r.subscription_id,
            eventType: r.event_type,
            signatureHeader: r.signature_header,
            verified: Boolean(r.verified),
            verificationReason: r.verification_reason,
            payload: JSON.parse(r.payload),
            headers: JSON.parse(r.headers),
            receivedAt: r.received_at
          }))
        });
      }

      // 22. Internal Sandbox Sink (for real loopback HTTP delivery & failure simulation)
      if (method === "POST" && pathname === "/api/webhooks/sandbox-sink") {
        const failParam = reqUrl.searchParams.get("fail");
        const failHeader = req.headers["x-simulate-failure"];
        if (failParam === "true" || failHeader === "true") {
          return sendJson(res, 500, { error: "Simulated downstream target 500 failure" });
        }
        const rawBody = await readRawBody(req);
        const eventId = req.headers["x-gs-event-id"] || "unknown";
        const eventType = req.headers["x-gs-event-type"] || "unknown";
        return sendJson(res, 202, {
          received: true,
          sink: "sandbox",
          eventId,
          eventType,
          bytes: rawBody.length
        });
      }

      // 23. Audit Logs
      if (method === "GET" && pathname === "/api/audit-logs") {
        const actor = requireAuth(req, res, "viewer");
        if (!actor) return;
        const rows = db.prepare("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 100").all() as Array<{
          id: string;
          actor_id: string | null;
          actor_email: string;
          actor_role: string;
          action: string;
          resource_type: string;
          resource_id: string;
          details: string;
          created_at: string;
        }>;
        return sendJson(res, 200, {
          auditLogs: rows.map((r) => ({
            id: r.id,
            actorId: r.actor_id,
            actorEmail: r.actor_email,
            actorRole: r.actor_role,
            action: r.action,
            resourceType: r.resource_type,
            resourceId: r.resource_id,
            details: JSON.parse(r.details),
            createdAt: r.created_at
          }))
        });
      }

      // API 404 fallback
      if (pathname.startsWith("/api/")) {
        return sendJson(res, 404, { error: `Route not found: ${method} ${pathname}` });
      }

      // Static frontend serving (production build)
      if (fs.existsSync(staticDir)) {
        const relPath = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
        const candidate = path.resolve(staticDir, relPath);
        if (candidate.startsWith(staticDir) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          const ext = path.extname(candidate);
          res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
          fs.createReadStream(candidate).pipe(res);
          return;
        }
        const indexHtml = path.join(staticDir, "index.html");
        if (fs.existsSync(indexHtml)) {
          res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
          fs.createReadStream(indexHtml).pipe(res);
          return;
        }
      }

      return sendJson(res, 200, {
        name: "GS Event Bus & Webhook Gateway",
        status: "running",
        hint: "Build frontend with `npm run build` or run Vite dev server on :5173"
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Internal Server Error";
      return sendJson(res, 500, { error: msg });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(desiredPort, host, () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : desiredPort;

  // If seeded on ephemeral port 0, update seeded sandbox URLs to match actual bound port
  if (desiredPort === 0 && config.seed !== false) {
    const actualSink = `http://${host}:${actualPort}/api/webhooks/sandbox-sink`;
    db.prepare("UPDATE webhook_subscriptions SET target_url = ? WHERE target_url LIKE '%/api/webhooks/sandbox-sink'").run(
      actualSink
    );
    db.prepare("UPDATE delivery_attempts SET target_url = ? WHERE target_url LIKE '%/api/webhooks/sandbox-sink'").run(
      actualSink
    );
  }

  return {
    server,
    db,
    port: actualPort,
    baseUrl: `http://${host}:${actualPort}`,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      db.close();
    }
  };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  createAppServer({
    port: Number(process.env.PORT || 4107),
    host: "0.0.0.0"
  })
    .then((handle) => {
      console.log(`[gs-webhook-relay] listening on http://127.0.0.1:${handle.port}`);
    })
    .catch((err) => {
      console.error("[gs-webhook-relay] failed to start:", err);
      process.exit(1);
    });
}
