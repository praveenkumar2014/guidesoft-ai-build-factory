import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import {
  hashPassword,
  verifyPassword,
  signJwt,
  verifyJwt,
  hasRequiredRole,
  signWebhookPayload,
  verifyWebhookSignature,
  resolveSafeStaticPath,
  type JwtPayload,
  type Role
} from "./shared/security.ts";
import {
  registerSchema,
  loginSchema,
  createUserSchema,
  updateRoleSchema,
  createMonitorSchema,
  updateMonitorSchema,
  simulateCheckSchema,
  createIncidentSchema,
  incidentNoteSchema,
  inboundAlertWebhookSchema,
  testWebhookDispatchSchema
} from "./shared/validation.ts";

export interface PulseServerOptions {
  dbPath?: string;
  jwtSecret?: string;
  webhookSecret?: string;
  staticDir?: string;
  corsOrigin?: string;
  seedDemo?: boolean;
}

export interface PulseServerInstance {
  server: http.Server;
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

function initSqliteSchema(db: DatabaseSync): void {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS monitors (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      method TEXT NOT NULL DEFAULT 'GET' CHECK (method IN ('GET', 'POST', 'HEAD')),
      region TEXT NOT NULL DEFAULT 'us-east' CHECK (region IN ('us-east', 'us-west', 'eu-west', 'ap-south')),
      interval_seconds INTEGER NOT NULL DEFAULT 60,
      timeout_ms INTEGER NOT NULL DEFAULT 5000,
      expected_status INTEGER NOT NULL DEFAULT 200,
      status TEXT NOT NULL DEFAULT 'up' CHECK (status IN ('up', 'degraded', 'down')),
      last_latency_ms INTEGER NOT NULL DEFAULT 42,
      uptime_pct REAL NOT NULL DEFAULT 100.0,
      is_public INTEGER NOT NULL DEFAULT 1,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS uptime_checks (
      id TEXT PRIMARY KEY,
      monitor_id TEXT NOT NULL REFERENCES monitors(id) ON DELETE CASCADE,
      status_code INTEGER NOT NULL,
      latency_ms INTEGER NOT NULL,
      ok INTEGER NOT NULL,
      region TEXT NOT NULL,
      error_message TEXT,
      checked_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS incidents (
      id TEXT PRIMARY KEY,
      monitor_id TEXT REFERENCES monitors(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      severity TEXT NOT NULL CHECK (severity IN ('critical', 'high', 'medium', 'low')),
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
      source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'probe', 'webhook')),
      acknowledged_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      acknowledged_at TEXT,
      resolved_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      resolved_at TEXT,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS incident_events (
      id TEXT PRIMARY KEY,
      incident_id TEXT NOT NULL REFERENCES incidents(id) ON DELETE CASCADE,
      actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      actor_email TEXT NOT NULL,
      event_type TEXT NOT NULL,
      message TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id TEXT PRIMARY KEY,
      direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
      event_type TEXT NOT NULL,
      delivery_id TEXT,
      endpoint_url TEXT NOT NULL,
      signature TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('accepted', 'rejected', 'dispatched')),
      http_status INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      verified INTEGER NOT NULL DEFAULT 0,
      error_message TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_monitors_status ON monitors(status);
    CREATE INDEX IF NOT EXISTS idx_monitors_region ON monitors(region);
    CREATE INDEX IF NOT EXISTS idx_uptime_checks_monitor_time ON uptime_checks(monitor_id, checked_at DESC);
    CREATE INDEX IF NOT EXISTS idx_incidents_status_severity ON incidents(status, severity);
    CREATE INDEX IF NOT EXISTS idx_incident_events_incident ON incident_events(incident_id, created_at ASC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_webhook_delivery_unique ON webhook_deliveries(direction, delivery_id) WHERE delivery_id IS NOT NULL AND status = 'accepted';
  `);
}

function computePercentiles(latencies: number[]): { avg: number; p50: number; p95: number } {
  if (latencies.length === 0) {
    return { avg: 0, p50: 0, p95: 0 };
  }
  const sorted = [...latencies].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const p50 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.5))] ?? 0;
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0;
  return {
    avg: Math.round(sum / sorted.length),
    p50,
    p95
  };
}

function serializeMonitor(row: Record<string, unknown>) {
  return {
    id: row.id as string,
    name: row.name as string,
    url: row.url as string,
    method: row.method as string,
    region: row.region as string,
    intervalSeconds: Number(row.interval_seconds),
    timeoutMs: Number(row.timeout_ms),
    expectedStatus: Number(row.expected_status),
    status: row.status as "up" | "degraded" | "down",
    lastLatencyMs: Number(row.last_latency_ms),
    uptimePct: Number(Number(row.uptime_pct).toFixed(2)),
    isPublic: Boolean(row.is_public),
    createdBy: (row.created_by as string | null) ?? null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string
  };
}

function serializeIncident(row: Record<string, unknown>, events: Record<string, unknown>[] = []) {
  return {
    id: row.id as string,
    monitorId: (row.monitor_id as string | null) ?? null,
    monitorName: (row.monitor_name as string | null) ?? null,
    title: row.title as string,
    description: row.description as string,
    severity: row.severity as "critical" | "high" | "medium" | "low",
    status: row.status as "open" | "acknowledged" | "resolved",
    source: row.source as "manual" | "probe" | "webhook",
    acknowledgedBy: (row.acknowledged_by as string | null) ?? null,
    acknowledgedAt: (row.acknowledged_at as string | null) ?? null,
    resolvedBy: (row.resolved_by as string | null) ?? null,
    resolvedAt: (row.resolved_at as string | null) ?? null,
    createdBy: (row.created_by as string | null) ?? null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
    events: events.map((ev) => ({
      id: ev.id as string,
      incidentId: ev.incident_id as string,
      actorEmail: ev.actor_email as string,
      eventType: ev.event_type as string,
      message: ev.message as string,
      createdAt: ev.created_at as string
    }))
  };
}

function seedDemoDataset(db: DatabaseSync, webhookSecret: string): { seeded: boolean } {
  const existingCount = db.prepare("SELECT COUNT(*) as cnt FROM monitors").get() as { cnt: number };
  if (existingCount.cnt > 0) {
    return { seeded: false };
  }

  const now = Date.now();
  const iso = (offsetMs: number) => new Date(now + offsetMs).toISOString();

  // Ensure demo operator accounts exist if database is fresh
  const userCount = db.prepare("SELECT COUNT(*) as cnt FROM users").get() as { cnt: number };
  let adminId: string | null = null;
  if (userCount.cnt === 0) {
    adminId = crypto.randomUUID();
    const editorId = crypto.randomUUID();
    const viewerId = crypto.randomUUID();
    const insertUser = db.prepare(
      "INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)"
    );
    insertUser.run(adminId, "admin@guidesoft.dev", "Avery Vance (SRE Lead)", hashPassword("PulseAdmin!2026"), "admin", iso(-86400_000));
    insertUser.run(editorId, "editor@guidesoft.dev", "Jordan Chen (On-Call)", hashPassword("PulseEditor!2026"), "editor", iso(-86000_000));
    insertUser.run(viewerId, "viewer@guidesoft.dev", "Samira Patel (Stakeholder)", hashPassword("PulseViewer!2026"), "viewer", iso(-85000_000));
  } else {
    const firstUser = db.prepare("SELECT id FROM users ORDER BY created_at ASC LIMIT 1").get() as { id: string } | undefined;
    adminId = firstUser?.id ?? null;
  }

  const demoMonitors = [
    {
      id: "mon_edge_gateway",
      name: "Edge API Gateway",
      url: "https://api.guidesoft.internal/v1/health",
      method: "GET",
      region: "us-east",
      interval: 30,
      timeout: 3000,
      expected: 200,
      status: "up",
      latency: 38,
      uptime: 99.98,
      isPublic: 1
    },
    {
      id: "mon_auth_idp",
      name: "Identity & SSO Token Broker",
      url: "https://auth.guidesoft.internal/.well-known/jwks.json",
      method: "GET",
      region: "eu-west",
      interval: 60,
      timeout: 4000,
      expected: 200,
      status: "up",
      latency: 54,
      uptime: 99.95,
      isPublic: 1
    },
    {
      id: "mon_pg_replica",
      name: "Telemetry Ingest Collector",
      url: "https://ingest.guidesoft.internal/pulse",
      method: "POST",
      region: "us-west",
      interval: 30,
      timeout: 5000,
      expected: 202,
      status: "degraded",
      latency: 312,
      uptime: 98.4,
      isPublic: 1
    },
    {
      id: "mon_billing_hooks",
      name: "Webhook Relay Dispatcher",
      url: "https://hooks.guidesoft.internal/ping",
      method: "HEAD",
      region: "ap-south",
      interval: 60,
      timeout: 4500,
      expected: 200,
      status: "up",
      latency: 89,
      uptime: 99.91,
      isPublic: 1
    },
    {
      id: "mon_cdn_assets",
      name: "Static Artifact CDN Origin",
      url: "https://cdn.guidesoft.internal/manifest.json",
      method: "GET",
      region: "eu-west",
      interval: 120,
      timeout: 3500,
      expected: 200,
      status: "up",
      latency: 27,
      uptime: 100.0,
      isPublic: 1
    }
  ];

  const insertMon = db.prepare(`
    INSERT INTO monitors (id, name, url, method, region, interval_seconds, timeout_ms, expected_status, status, last_latency_ms, uptime_pct, is_public, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertCheck = db.prepare(`
    INSERT INTO uptime_checks (id, monitor_id, status_code, latency_ms, ok, region, error_message, checked_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const m of demoMonitors) {
    insertMon.run(
      m.id,
      m.name,
      m.url,
      m.method,
      m.region,
      m.interval,
      m.timeout,
      m.expected,
      m.status,
      m.latency,
      m.uptime,
      m.isPublic,
      adminId,
      iso(-43200_000),
      iso(-60_000)
    );
    for (let i = 10; i >= 1; i--) {
      const jitter = ((i * 17) % 25) - 8;
      const lat = Math.max(12, m.latency + jitter);
      const isDegradedSpike = m.status === "degraded" && i <= 2;
      insertCheck.run(
        crypto.randomUUID(),
        m.id,
        isDegradedSpike ? 503 : m.expected,
        isDegradedSpike ? 485 : lat,
        isDegradedSpike ? 0 : 1,
        m.region,
        isDegradedSpike ? "Upstream connection pool saturation (503)" : null,
        iso(-i * 180_000)
      );
    }
  }

  const inc1Id = "inc_ingest_latency";
  const inc2Id = "inc_eu_tls_resolved";
  const insertInc = db.prepare(`
    INSERT INTO incidents (id, monitor_id, title, description, severity, status, source, acknowledged_by, acknowledged_at, resolved_by, resolved_at, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insertIncEvent = db.prepare(`
    INSERT INTO incident_events (id, incident_id, actor_id, actor_email, event_type, message, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  insertInc.run(
    inc1Id,
    "mon_pg_replica",
    "Elevated p95 latency on Telemetry Ingest Collector",
    "Probes in us-west observed intermittent 503 responses and >300ms tail latency during batch compaction.",
    "high",
    "acknowledged",
    "probe",
    adminId,
    iso(-900_000),
    null,
    null,
    adminId,
    iso(-1800_000),
    iso(-900_000)
  );
  insertIncEvent.run(
    crypto.randomUUID(),
    inc1Id,
    adminId,
    "probe-engine@guidesoft.dev",
    "created",
    "Incident opened automatically after 2 consecutive degraded probes",
    iso(-1800_000)
  );
  insertIncEvent.run(
    crypto.randomUUID(),
    inc1Id,
    adminId,
    "admin@guidesoft.dev",
    "acknowledged",
    "On-call SRE investigating worker pool autoscale threshold",
    iso(-900_000)
  );

  insertInc.run(
    inc2Id,
    "mon_auth_idp",
    "EU-West JWKS cache rotation delay",
    "Brief 429 burst during key rotation window; mitigated by increasing edge cache TTL.",
    "medium",
    "resolved",
    "webhook",
    adminId,
    iso(-14400_000),
    adminId,
    iso(-12600_000),
    adminId,
    iso(-15000_000),
    iso(-12600_000)
  );
  insertIncEvent.run(
    crypto.randomUUID(),
    inc2Id,
    adminId,
    "webhook@guidesoft.dev",
    "created",
    "Inbound HMAC alert webhook received from edge-waf",
    iso(-15000_000)
  );
  insertIncEvent.run(
    crypto.randomUUID(),
    inc2Id,
    adminId,
    "admin@guidesoft.dev",
    "resolved",
    "Edge JWKS cache warmed across all eu-west PoPs",
    iso(-12600_000)
  );

  const samplePayload = JSON.stringify({
    eventType: "monitor.degraded",
    monitorId: "mon_pg_replica",
    severity: "high",
    title: "Elevated p95 latency on Telemetry Ingest Collector",
    description: "Tail latency exceeded 300ms threshold in us-west"
  });
  const ts = String(Math.floor(now / 1000));
  const sig = signWebhookPayload(webhookSecret, ts, samplePayload);
  db.prepare(`
    INSERT INTO webhook_deliveries (id, direction, event_type, delivery_id, endpoint_url, signature, status, http_status, payload_json, verified, error_message, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    "inbound",
    "monitor.degraded",
    "dlv_seed_001",
    "/api/webhooks/alerts",
    sig,
    "accepted",
    202,
    samplePayload,
    1,
    null,
    iso(-1800_000)
  );

  return { seeded: true };
}

function sendJson(res: http.ServerResponse, status: number, body: unknown, corsOrigin?: string): void {
  const payload = JSON.stringify(body);
  const headers: Record<string, string | number> = {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer"
  };
  if (corsOrigin) {
    headers["Access-Control-Allow-Origin"] = corsOrigin;
    headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization, X-GS-Signature, X-GS-Timestamp, X-GS-Delivery-Id";
    headers["Access-Control-Allow-Methods"] = "GET, POST, PATCH, DELETE, OPTIONS";
  }
  res.writeHead(status, headers);
  res.end(payload);
}

const MAX_BODY_BYTES = 1024 * 1024; // 1MB

async function readRawBody(req: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        reject(new Error("PAYLOAD_TOO_LARGE"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function parseBearerAuth(req: http.IncomingMessage, jwtSecret: string): JwtPayload | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    return null;
  }
  const token = header.slice(7).trim();
  if (!token) {
    return null;
  }
  return verifyJwt(token, jwtSecret);
}

function recalculateMonitorFromChecks(db: DatabaseSync, monitorId: string, overrideStatus?: "up" | "degraded" | "down"): void {
  const rows = db
    .prepare("SELECT status_code, latency_ms, ok FROM uptime_checks WHERE monitor_id = ? ORDER BY checked_at DESC LIMIT 50")
    .all(monitorId) as Array<{ status_code: number; latency_ms: number; ok: number }>;

  if (rows.length === 0) {
    return;
  }
  const okCount = rows.filter((r) => r.ok === 1).length;
  const uptimePct = Number(((okCount / rows.length) * 100).toFixed(2));
  const latest = rows[0]!;
  let status: "up" | "degraded" | "down" = overrideStatus ?? "up";
  if (!overrideStatus) {
    if (latest.ok === 0) {
      status = latest.status_code >= 500 || latest.status_code === 0 ? "down" : "degraded";
    } else if (latest.latency_ms > 400) {
      status = "degraded";
    } else {
      status = "up";
    }
  }

  db.prepare("UPDATE monitors SET status = ?, last_latency_ms = ?, uptime_pct = ?, updated_at = ? WHERE id = ?").run(
    status,
    latest.latency_ms,
    uptimePct,
    new Date().toISOString(),
    monitorId
  );
}

export function createPulseServer(options: PulseServerOptions = {}): PulseServerInstance {
  const dbPath = options.dbPath ?? process.env.SQLITE_PATH ?? path.resolve(process.cwd(), "data/gs_devops_pulse.sqlite");
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  initSqliteSchema(db);

  const jwtSecret =
    options.jwtSecret ??
    process.env.JWT_SECRET ??
    crypto.createHash("sha256").update("gs-devops-pulse-ephemeral-dev-jwt").digest("hex");
  const webhookSecret =
    options.webhookSecret ??
    process.env.WEBHOOK_SIGNING_SECRET ??
    crypto.createHash("sha256").update("gs-devops-pulse-ephemeral-dev-webhook").digest("hex");
  const staticDir = options.staticDir ?? path.resolve(process.cwd(), "dist/frontend");
  const corsOrigin = options.corsOrigin ?? process.env.CORS_ORIGIN ?? "*";

  if (options.seedDemo || process.env.SEED_DEMO === "true") {
    seedDemoDataset(db, webhookSecret);
  }

  const server = http.createServer(async (req, res) => {
    const method = (req.method ?? "GET").toUpperCase();
    const urlObj = new URL(req.url ?? "/", "http://localhost");
    const pathname = urlObj.pathname;

    if (method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": corsOrigin,
        "Access-Control-Allow-Headers": "Content-Type, Authorization, X-GS-Signature, X-GS-Timestamp, X-GS-Delivery-Id",
        "Access-Control-Allow-Methods": "GET, POST, PATCH, DELETE, OPTIONS"
      });
      res.end();
      return;
    }

    try {
      // 1. Health endpoint
      if (method === "GET" && pathname === "/api/health") {
        sendJson(
          res,
          200,
          {
            status: "ok",
            service: "gs-devops-pulse",
            database: "connected",
            timestamp: new Date().toISOString()
          },
          corsOrigin
        );
        return;
      }

      // 2. Public Status Summary (unauthenticated)
      if (method === "GET" && pathname === "/api/status/public") {
        const monitors = db
          .prepare("SELECT * FROM monitors WHERE is_public = 1 ORDER BY name ASC")
          .all() as Record<string, unknown>[];
        const activeIncidents = db
          .prepare(
            `SELECT i.*, m.name as monitor_name
             FROM incidents i
             LEFT JOIN monitors m ON m.id = i.monitor_id
             WHERE i.status != 'resolved'
             ORDER BY i.created_at DESC`
          )
          .all() as Record<string, unknown>[];

        const downCount = monitors.filter((m) => m.status === "down").length;
        const degradedCount = monitors.filter((m) => m.status === "degraded").length;
        const overallStatus =
          downCount > 0 ? "major_outage" : degradedCount > 0 || activeIncidents.length > 0 ? "degraded" : "operational";

        const avgUptime =
          monitors.length > 0
            ? Number((monitors.reduce((acc, m) => acc + Number(m.uptime_pct), 0) / monitors.length).toFixed(2))
            : 100;

        sendJson(
          res,
          200,
          {
            overallStatus,
            avgUptimePct: avgUptime,
            totalPublicMonitors: monitors.length,
            activeIncidentCount: activeIncidents.length,
            monitors: monitors.map(serializeMonitor),
            activeIncidents: activeIncidents.map((inc) => serializeIncident(inc)),
            generatedAt: new Date().toISOString()
          },
          corsOrigin
        );
        return;
      }

      // 3. Inbound HMAC-SHA256 Alert Webhook Ingestion (verifies raw body signature)
      if (method === "POST" && pathname === "/api/webhooks/alerts") {
        const rawBody = await readRawBody(req);
        const signatureHeader = req.headers["x-gs-signature"] as string | undefined;
        const timestampHeader = req.headers["x-gs-timestamp"] as string | undefined;
        const deliveryIdHeader = (req.headers["x-gs-delivery-id"] as string | undefined)?.trim() || null;

        const verification = verifyWebhookSignature(webhookSecret, timestampHeader, signatureHeader, rawBody);
        if (!verification.valid) {
          db.prepare(
            `INSERT INTO webhook_deliveries (id, direction, event_type, delivery_id, endpoint_url, signature, status, http_status, payload_json, verified, error_message, created_at)
             VALUES (?, 'inbound', 'unknown', ?, '/api/webhooks/alerts', ?, 'rejected', 401, ?, 0, ?, ?)`
          ).run(
            crypto.randomUUID(),
            deliveryIdHeader,
            signatureHeader ?? "missing",
            rawBody.slice(0, 4000),
            verification.reason ?? "Unauthorized webhook signature",
            new Date().toISOString()
          );
          sendJson(res, 401, { error: verification.reason ?? "Invalid webhook signature" }, corsOrigin);
          return;
        }

        if (deliveryIdHeader) {
          const existing = db
            .prepare(
              "SELECT id FROM webhook_deliveries WHERE direction = 'inbound' AND delivery_id = ? AND status = 'accepted' LIMIT 1"
            )
            .get(deliveryIdHeader) as { id: string } | undefined;
          if (existing) {
            sendJson(
              res,
              200,
              { accepted: true, deduplicated: true, deliveryId: deliveryIdHeader },
              corsOrigin
            );
            return;
          }
        }

        let parsedJson: unknown;
        try {
          parsedJson = JSON.parse(rawBody);
        } catch {
          sendJson(res, 400, { error: "Invalid JSON payload" }, corsOrigin);
          return;
        }

        const parsed = inboundAlertWebhookSchema.safeParse(parsedJson);
        if (!parsed.success) {
          sendJson(res, 400, { error: "Validation failed", details: parsed.error.flatten() }, corsOrigin);
          return;
        }

        const data = parsed.data;
        const nowIso = new Date().toISOString();
        let resolvedMonitorId: string | null = null;
        if (data.monitorId) {
          const mon = db.prepare("SELECT id FROM monitors WHERE id = ?").get(data.monitorId) as { id: string } | undefined;
          if (mon) {
            resolvedMonitorId = mon.id;
          }
        }

        let incidentId: string | null = null;
        if (data.eventType === "monitor.recovered") {
          if (resolvedMonitorId) {
            db.prepare("UPDATE monitors SET status = 'up', updated_at = ? WHERE id = ?").run(nowIso, resolvedMonitorId);
            const openIncidents = db
              .prepare("SELECT id FROM incidents WHERE monitor_id = ? AND status != 'resolved'")
              .all(resolvedMonitorId) as Array<{ id: string }>;
            for (const openInc of openIncidents) {
              db.prepare("UPDATE incidents SET status = 'resolved', resolved_at = ?, updated_at = ? WHERE id = ?").run(
                nowIso,
                nowIso,
                openInc.id
              );
              db.prepare(
                "INSERT INTO incident_events (id, incident_id, actor_id, actor_email, event_type, message, created_at) VALUES (?, ?, NULL, 'webhook@guidesoft.dev', 'resolved', ?, ?)"
              ).run(crypto.randomUUID(), openInc.id, data.description, nowIso);
              incidentId = openInc.id;
            }
          }
        } else {
          if (resolvedMonitorId) {
            const targetMonStatus = data.eventType === "monitor.degraded" ? "degraded" : "down";
            db.prepare("UPDATE monitors SET status = ?, updated_at = ? WHERE id = ?").run(
              targetMonStatus,
              nowIso,
              resolvedMonitorId
            );
          }
          incidentId = crypto.randomUUID();
          db.prepare(
            `INSERT INTO incidents (id, monitor_id, title, description, severity, status, source, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'open', 'webhook', ?, ?)`
          ).run(incidentId, resolvedMonitorId, data.title, data.description, data.severity, nowIso, nowIso);
          db.prepare(
            "INSERT INTO incident_events (id, incident_id, actor_id, actor_email, event_type, message, created_at) VALUES (?, ?, NULL, 'webhook@guidesoft.dev', 'created', ?, ?)"
          ).run(
            crypto.randomUUID(),
            incidentId,
            `HMAC-SHA256 verified webhook (${data.eventType}): ${data.description}`,
            nowIso
          );
        }

        const effectiveDeliveryId = deliveryIdHeader ?? `dlv_${crypto.randomUUID().slice(0, 12)}`;
        db.prepare(
          `INSERT INTO webhook_deliveries (id, direction, event_type, delivery_id, endpoint_url, signature, status, http_status, payload_json, verified, error_message, created_at)
           VALUES (?, 'inbound', ?, ?, '/api/webhooks/alerts', ?, 'accepted', 202, ?, 1, NULL, ?)`
        ).run(
          crypto.randomUUID(),
          data.eventType,
          effectiveDeliveryId,
          signatureHeader ?? "",
          rawBody.slice(0, 4000),
          nowIso
        );

        sendJson(
          res,
          202,
          {
            accepted: true,
            deduplicated: false,
            deliveryId: effectiveDeliveryId,
            incidentId
          },
          corsOrigin
        );
        return;
      }

      // Parse JSON body for remaining API routes when applicable
      const readJson = async (): Promise<unknown> => {
        const raw = await readRawBody(req);
        if (!raw.trim()) return {};
        return JSON.parse(raw);
      };

      // 4. Auth endpoints
      if (method === "POST" && pathname === "/api/auth/register") {
        let body: unknown;
        try {
          body = await readJson();
        } catch {
          sendJson(res, 400, { error: "Invalid JSON body" }, corsOrigin);
          return;
        }
        const parsed = registerSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { error: "Validation failed", details: parsed.error.flatten() }, corsOrigin);
          return;
        }
        const emailLower = parsed.data.email.toLowerCase();
        const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(emailLower) as { id: string } | undefined;
        if (existing) {
          sendJson(res, 409, { error: "Email already registered" }, corsOrigin);
          return;
        }
        // First account bootstraps as admin; subsequent public signups receive least-privilege viewer role.
        const countRow = db.prepare("SELECT COUNT(*) as cnt FROM users").get() as { cnt: number };
        const assignedRole: Role = countRow.cnt === 0 ? "admin" : "viewer";

        const userId = crypto.randomUUID();
        const nowIso = new Date().toISOString();
        const passwordHash = hashPassword(parsed.data.password);
        db.prepare("INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
          userId,
          emailLower,
          parsed.data.name,
          passwordHash,
          assignedRole,
          nowIso
        );

        const token = signJwt({ sub: userId, email: emailLower, name: parsed.data.name, role: assignedRole }, jwtSecret);
        sendJson(
          res,
          201,
          {
            token,
            user: { id: userId, email: emailLower, name: parsed.data.name, role: assignedRole, createdAt: nowIso }
          },
          corsOrigin
        );
        return;
      }

      if (method === "POST" && pathname === "/api/auth/login") {
        let body: unknown;
        try {
          body = await readJson();
        } catch {
          sendJson(res, 400, { error: "Invalid JSON body" }, corsOrigin);
          return;
        }
        const parsed = loginSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { error: "Validation failed", details: parsed.error.flatten() }, corsOrigin);
          return;
        }
        const emailLower = parsed.data.email.toLowerCase();
        const userRow = db
          .prepare("SELECT id, email, name, password_hash, role, created_at FROM users WHERE email = ?")
          .get(emailLower) as
          | { id: string; email: string; name: string; password_hash: string; role: Role; created_at: string }
          | undefined;

        if (!userRow || !verifyPassword(parsed.data.password, userRow.password_hash)) {
          sendJson(res, 401, { error: "Invalid email or password" }, corsOrigin);
          return;
        }

        const token = signJwt(
          { sub: userRow.id, email: userRow.email, name: userRow.name, role: userRow.role },
          jwtSecret
        );
        sendJson(
          res,
          200,
          {
            token,
            user: {
              id: userRow.id,
              email: userRow.email,
              name: userRow.name,
              role: userRow.role,
              createdAt: userRow.created_at
            }
          },
          corsOrigin
        );
        return;
      }

      // All /api/* routes below require valid JWT auth
      if (pathname.startsWith("/api/")) {
        const authUser = parseBearerAuth(req, jwtSecret);
        if (!authUser) {
          sendJson(res, 401, { error: "Authentication required" }, corsOrigin);
          return;
        }

        if (method === "GET" && pathname === "/api/auth/me") {
          sendJson(
            res,
            200,
            {
              user: {
                id: authUser.sub,
                email: authUser.email,
                name: authUser.name,
                role: authUser.role
              }
            },
            corsOrigin
          );
          return;
        }

        // Admin User Management
        if (method === "GET" && pathname === "/api/auth/users") {
          if (!hasRequiredRole(authUser.role, ["admin"])) {
            sendJson(res, 403, { error: "Admin role required" }, corsOrigin);
            return;
          }
          const users = db
            .prepare("SELECT id, email, name, role, created_at FROM users ORDER BY created_at ASC")
            .all() as Array<{ id: string; email: string; name: string; role: Role; created_at: string }>;
          sendJson(
            res,
            200,
            {
              users: users.map((u) => ({
                id: u.id,
                email: u.email,
                name: u.name,
                role: u.role,
                createdAt: u.created_at
              }))
            },
            corsOrigin
          );
          return;
        }

        if (method === "POST" && pathname === "/api/auth/users") {
          if (!hasRequiredRole(authUser.role, ["admin"])) {
            sendJson(res, 403, { error: "Admin role required" }, corsOrigin);
            return;
          }
          let body: unknown;
          try {
            body = await readJson();
          } catch {
            sendJson(res, 400, { error: "Invalid JSON body" }, corsOrigin);
            return;
          }
          const parsed = createUserSchema.safeParse(body);
          if (!parsed.success) {
            sendJson(res, 400, { error: "Validation failed", details: parsed.error.flatten() }, corsOrigin);
            return;
          }
          const emailLower = parsed.data.email.toLowerCase();
          const exists = db.prepare("SELECT id FROM users WHERE email = ?").get(emailLower);
          if (exists) {
            sendJson(res, 409, { error: "Email already exists" }, corsOrigin);
            return;
          }
          const userId = crypto.randomUUID();
          const nowIso = new Date().toISOString();
          db.prepare("INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)").run(
            userId,
            emailLower,
            parsed.data.name,
            hashPassword(parsed.data.password),
            parsed.data.role,
            nowIso
          );
          sendJson(
            res,
            201,
            {
              user: {
                id: userId,
                email: emailLower,
                name: parsed.data.name,
                role: parsed.data.role,
                createdAt: nowIso
              }
            },
            corsOrigin
          );
          return;
        }

        const roleMatch = pathname.match(/^\/api\/auth\/users\/([^/]+)\/role$/);
        if (method === "PATCH" && roleMatch) {
          if (!hasRequiredRole(authUser.role, ["admin"])) {
            sendJson(res, 403, { error: "Admin role required" }, corsOrigin);
            return;
          }
          const targetId = roleMatch[1]!;
          let body: unknown;
          try {
            body = await readJson();
          } catch {
            sendJson(res, 400, { error: "Invalid JSON body" }, corsOrigin);
            return;
          }
          const parsed = updateRoleSchema.safeParse(body);
          if (!parsed.success) {
            sendJson(res, 400, { error: "Validation failed", details: parsed.error.flatten() }, corsOrigin);
            return;
          }
          const target = db.prepare("SELECT id, email, name, role, created_at FROM users WHERE id = ?").get(targetId) as
            | { id: string; email: string; name: string; role: Role; created_at: string }
            | undefined;
          if (!target) {
            sendJson(res, 404, { error: "User not found" }, corsOrigin);
            return;
          }
          db.prepare("UPDATE users SET role = ? WHERE id = ?").run(parsed.data.role, targetId);
          sendJson(
            res,
            200,
            {
              user: {
                id: target.id,
                email: target.email,
                name: target.name,
                role: parsed.data.role,
                createdAt: target.created_at
              }
            },
            corsOrigin
          );
          return;
        }

        // Demo Seed Trigger (Admin only)
        if (method === "POST" && pathname === "/api/demo/seed") {
          if (!hasRequiredRole(authUser.role, ["admin"])) {
            sendJson(res, 403, { error: "Admin role required" }, corsOrigin);
            return;
          }
          const result = seedDemoDataset(db, webhookSecret);
          sendJson(res, 200, result, corsOrigin);
          return;
        }

        // Monitors CRUD
        if (method === "GET" && pathname === "/api/monitors") {
          const statusFilter = urlObj.searchParams.get("status");
          const regionFilter = urlObj.searchParams.get("region");
          const searchFilter = urlObj.searchParams.get("search")?.trim().toLowerCase();

          const conditions: string[] = [];
          const params: string[] = [];
          if (statusFilter && ["up", "degraded", "down"].includes(statusFilter)) {
            conditions.push("status = ?");
            params.push(statusFilter);
          }
          if (regionFilter && ["us-east", "us-west", "eu-west", "ap-south"].includes(regionFilter)) {
            conditions.push("region = ?");
            params.push(regionFilter);
          }
          if (searchFilter) {
            conditions.push("(LOWER(name) LIKE ? OR LOWER(url) LIKE ?)");
            params.push(`%${searchFilter}%`, `%${searchFilter}%`);
          }

          const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
          const rows = db
            .prepare(`SELECT * FROM monitors ${whereSql} ORDER BY created_at DESC`)
            .all(...params) as Record<string, unknown>[];

          sendJson(res, 200, { monitors: rows.map(serializeMonitor) }, corsOrigin);
          return;
        }

        if (method === "POST" && pathname === "/api/monitors") {
          if (!hasRequiredRole(authUser.role, ["admin", "editor"])) {
            sendJson(res, 403, { error: "Editor or Admin role required" }, corsOrigin);
            return;
          }
          let body: unknown;
          try {
            body = await readJson();
          } catch {
            sendJson(res, 400, { error: "Invalid JSON body" }, corsOrigin);
            return;
          }
          const parsed = createMonitorSchema.safeParse(body);
          if (!parsed.success) {
            sendJson(res, 400, { error: "Validation failed", details: parsed.error.flatten() }, corsOrigin);
            return;
          }

          const id = `mon_${crypto.randomUUID().slice(0, 12)}`;
          const nowIso = new Date().toISOString();
          const d = parsed.data;
          db.prepare(
            `INSERT INTO monitors (id, name, url, method, region, interval_seconds, timeout_ms, expected_status, status, last_latency_ms, uptime_pct, is_public, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'up', 35, 100.0, ?, ?, ?, ?)`
          ).run(
            id,
            d.name,
            d.url,
            d.method,
            d.region,
            d.intervalSeconds,
            d.timeoutMs,
            d.expectedStatus,
            d.isPublic ? 1 : 0,
            authUser.sub,
            nowIso,
            nowIso
          );

          // Record initial baseline probe check
          db.prepare(
            `INSERT INTO uptime_checks (id, monitor_id, status_code, latency_ms, ok, region, error_message, checked_at)
             VALUES (?, ?, ?, 35, 1, ?, NULL, ?)`
          ).run(crypto.randomUUID(), id, d.expectedStatus, d.region, nowIso);

          const row = db.prepare("SELECT * FROM monitors WHERE id = ?").get(id) as Record<string, unknown>;
          sendJson(res, 201, { monitor: serializeMonitor(row) }, corsOrigin);
          return;
        }

        const monitorChecksMatch = pathname.match(/^\/api\/monitors\/([^/]+)\/checks$/);
        if (method === "GET" && monitorChecksMatch) {
          const monitorId = monitorChecksMatch[1]!;
          const mon = db.prepare("SELECT * FROM monitors WHERE id = ?").get(monitorId) as Record<string, unknown> | undefined;
          if (!mon) {
            sendJson(res, 404, { error: "Monitor not found" }, corsOrigin);
            return;
          }
          const checks = db
            .prepare("SELECT * FROM uptime_checks WHERE monitor_id = ? ORDER BY checked_at DESC LIMIT 50")
            .all(monitorId) as Array<Record<string, unknown>>;
          const latencies = checks.map((c) => Number(c.latency_ms));
          const stats = computePercentiles(latencies);
          sendJson(
            res,
            200,
            {
              monitor: serializeMonitor(mon),
              metrics: stats,
              checks: checks.map((c) => ({
                id: c.id as string,
                monitorId: c.monitor_id as string,
                statusCode: Number(c.status_code),
                latencyMs: Number(c.latency_ms),
                ok: Boolean(c.ok),
                region: c.region as string,
                errorMessage: (c.error_message as string | null) ?? null,
                checkedAt: c.checked_at as string
              }))
            },
            corsOrigin
          );
          return;
        }

        const monitorCheckMatch = pathname.match(/^\/api\/monitors\/([^/]+)\/check$/);
        if (method === "POST" && monitorCheckMatch) {
          if (!hasRequiredRole(authUser.role, ["admin", "editor"])) {
            sendJson(res, 403, { error: "Editor or Admin role required" }, corsOrigin);
            return;
          }
          const monitorId = monitorCheckMatch[1]!;
          const mon = db.prepare("SELECT * FROM monitors WHERE id = ?").get(monitorId) as Record<string, unknown> | undefined;
          if (!mon) {
            sendJson(res, 404, { error: "Monitor not found" }, corsOrigin);
            return;
          }
          let body: unknown;
          try {
            body = await readJson();
          } catch {
            sendJson(res, 400, { error: "Invalid JSON body" }, corsOrigin);
            return;
          }
          const parsed = simulateCheckSchema.safeParse(body);
          if (!parsed.success) {
            sendJson(res, 400, { error: "Validation failed", details: parsed.error.flatten() }, corsOrigin);
            return;
          }

          const sim = parsed.data;
          const targetStatus = sim.simulateStatus ?? "up";
          const expectedCode = Number(mon.expected_status);
          const statusCode =
            sim.statusCode ?? (targetStatus === "up" ? expectedCode : targetStatus === "degraded" ? 429 : 503);
          const defaultLatency =
            targetStatus === "up"
              ? 28 + Math.floor(Math.random() * 55)
              : targetStatus === "degraded"
                ? 420 + Math.floor(Math.random() * 250)
                : 1500 + Math.floor(Math.random() * 1200);
          const latencyMs = sim.latencyMs ?? defaultLatency;
          const ok = targetStatus === "up" ? 1 : 0;
          const region = sim.region ?? (mon.region as string);
          const errorMessage =
            sim.errorMessage ??
            (targetStatus === "up"
              ? null
              : targetStatus === "degraded"
                ? `High latency / status ${statusCode} observed in ${region}`
                : `Endpoint unreachable (HTTP ${statusCode}) from ${region}`);
          const nowIso = new Date().toISOString();
          const checkId = crypto.randomUUID();

          db.prepare(
            `INSERT INTO uptime_checks (id, monitor_id, status_code, latency_ms, ok, region, error_message, checked_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(checkId, monitorId, statusCode, latencyMs, ok, region, errorMessage, nowIso);

          recalculateMonitorFromChecks(db, monitorId, targetStatus);

          let autoIncidentId: string | null = null;
          if (targetStatus === "down") {
            const existingOpen = db
              .prepare("SELECT id FROM incidents WHERE monitor_id = ? AND status != 'resolved' LIMIT 1")
              .get(monitorId) as { id: string } | undefined;
            if (!existingOpen) {
              autoIncidentId = crypto.randomUUID();
              const title = `${mon.name as string} probe failure (HTTP ${statusCode})`;
              const desc = errorMessage ?? `Automated probe failed for ${mon.url as string}`;
              db.prepare(
                `INSERT INTO incidents (id, monitor_id, title, description, severity, status, source, created_by, created_at, updated_at)
                 VALUES (?, ?, ?, ?, 'critical', 'open', 'probe', ?, ?, ?)`
              ).run(autoIncidentId, monitorId, title, desc, authUser.sub, nowIso, nowIso);
              db.prepare(
                "INSERT INTO incident_events (id, incident_id, actor_id, actor_email, event_type, message, created_at) VALUES (?, ?, ?, ?, 'created', ?, ?)"
              ).run(crypto.randomUUID(), autoIncidentId, authUser.sub, authUser.email, desc, nowIso);

              // Log outbound alert webhook dispatch
              const outboundPayload = JSON.stringify({
                eventType: "monitor.down",
                monitorId,
                incidentId: autoIncidentId,
                severity: "critical",
                title,
                description: desc
              });
              const ts = String(Math.floor(Date.now() / 1000));
              const sig = signWebhookPayload(webhookSecret, ts, outboundPayload);
              db.prepare(
                `INSERT INTO webhook_deliveries (id, direction, event_type, delivery_id, endpoint_url, signature, status, http_status, payload_json, verified, error_message, created_at)
                 VALUES (?, 'outbound', 'monitor.down', ?, 'internal://alert-relay', ?, 'dispatched', 202, ?, 1, NULL, ?)`
              ).run(crypto.randomUUID(), `out_${crypto.randomUUID().slice(0, 10)}`, sig, outboundPayload, nowIso);
            }
          }

          const updatedMonitor = db.prepare("SELECT * FROM monitors WHERE id = ?").get(monitorId) as Record<string, unknown>;
          sendJson(
            res,
            200,
            {
              check: {
                id: checkId,
                monitorId,
                statusCode,
                latencyMs,
                ok: Boolean(ok),
                region,
                errorMessage,
                checkedAt: nowIso
              },
              monitor: serializeMonitor(updatedMonitor),
              autoIncidentId
            },
            corsOrigin
          );
          return;
        }

        const monitorItemMatch = pathname.match(/^\/api\/monitors\/([^/]+)$/);
        if (method === "PATCH" && monitorItemMatch) {
          if (!hasRequiredRole(authUser.role, ["admin", "editor"])) {
            sendJson(res, 403, { error: "Editor or Admin role required" }, corsOrigin);
            return;
          }
          const monitorId = monitorItemMatch[1]!;
          const existing = db.prepare("SELECT * FROM monitors WHERE id = ?").get(monitorId) as Record<string, unknown> | undefined;
          if (!existing) {
            sendJson(res, 404, { error: "Monitor not found" }, corsOrigin);
            return;
          }
          let body: unknown;
          try {
            body = await readJson();
          } catch {
            sendJson(res, 400, { error: "Invalid JSON body" }, corsOrigin);
            return;
          }
          const parsed = updateMonitorSchema.safeParse(body);
          if (!parsed.success) {
            sendJson(res, 400, { error: "Validation failed", details: parsed.error.flatten() }, corsOrigin);
            return;
          }

          const d = parsed.data;
          const nowIso = new Date().toISOString();
          db.prepare(
            `UPDATE monitors SET
              name = ?,
              url = ?,
              method = ?,
              region = ?,
              interval_seconds = ?,
              timeout_ms = ?,
              expected_status = ?,
              status = ?,
              is_public = ?,
              updated_at = ?
             WHERE id = ?`
          ).run(
            d.name ?? (existing.name as string),
            d.url ?? (existing.url as string),
            d.method ?? (existing.method as string),
            d.region ?? (existing.region as string),
            d.intervalSeconds ?? Number(existing.interval_seconds),
            d.timeoutMs ?? Number(existing.timeout_ms),
            d.expectedStatus ?? Number(existing.expected_status),
            d.status ?? (existing.status as string),
            d.isPublic !== undefined ? (d.isPublic ? 1 : 0) : Number(existing.is_public),
            nowIso,
            monitorId
          );

          const updated = db.prepare("SELECT * FROM monitors WHERE id = ?").get(monitorId) as Record<string, unknown>;
          sendJson(res, 200, { monitor: serializeMonitor(updated) }, corsOrigin);
          return;
        }

        if (method === "DELETE" && monitorItemMatch) {
          if (!hasRequiredRole(authUser.role, ["admin"])) {
            sendJson(res, 403, { error: "Admin role required to delete monitors" }, corsOrigin);
            return;
          }
          const monitorId = monitorItemMatch[1]!;
          const existing = db.prepare("SELECT id FROM monitors WHERE id = ?").get(monitorId);
          if (!existing) {
            sendJson(res, 404, { error: "Monitor not found" }, corsOrigin);
            return;
          }
          db.prepare("DELETE FROM monitors WHERE id = ?").run(monitorId);
          sendJson(res, 200, { deleted: true, id: monitorId }, corsOrigin);
          return;
        }

        // Metrics Summary
        if (method === "GET" && pathname === "/api/metrics/summary") {
          const monitors = db.prepare("SELECT * FROM monitors").all() as Record<string, unknown>[];
          const recentChecks = db
            .prepare(
              `SELECT c.*, m.name as monitor_name
               FROM uptime_checks c
               JOIN monitors m ON m.id = c.monitor_id
               ORDER BY c.checked_at DESC
               LIMIT 100`
            )
            .all() as Array<Record<string, unknown>>;
          const incidents = db.prepare("SELECT status, severity FROM incidents").all() as Array<{
            status: string;
            severity: string;
          }>;

          const latencies = recentChecks.map((c) => Number(c.latency_ms));
          const perf = computePercentiles(latencies);
          const avgUptime =
            monitors.length > 0
              ? Number((monitors.reduce((acc, m) => acc + Number(m.uptime_pct), 0) / monitors.length).toFixed(2))
              : 100;

          sendJson(
            res,
            200,
            {
              totalMonitors: monitors.length,
              upMonitors: monitors.filter((m) => m.status === "up").length,
              degradedMonitors: monitors.filter((m) => m.status === "degraded").length,
              downMonitors: monitors.filter((m) => m.status === "down").length,
              avgUptimePct: avgUptime,
              avgLatencyMs: perf.avg,
              p50LatencyMs: perf.p50,
              p95LatencyMs: perf.p95,
              openIncidents: incidents.filter((i) => i.status === "open").length,
              acknowledgedIncidents: incidents.filter((i) => i.status === "acknowledged").length,
              resolvedIncidents: incidents.filter((i) => i.status === "resolved").length,
              recentChecks: recentChecks.slice(0, 24).reverse().map((c) => ({
                id: c.id as string,
                monitorName: c.monitor_name as string,
                latencyMs: Number(c.latency_ms),
                statusCode: Number(c.status_code),
                ok: Boolean(c.ok),
                checkedAt: c.checked_at as string
              }))
            },
            corsOrigin
          );
          return;
        }

        // Incidents CRUD & Lifecycle
        if (method === "GET" && pathname === "/api/incidents") {
          const statusFilter = urlObj.searchParams.get("status");
          const severityFilter = urlObj.searchParams.get("severity");
          const conditions: string[] = [];
          const params: string[] = [];
          if (statusFilter && ["open", "acknowledged", "resolved"].includes(statusFilter)) {
            conditions.push("i.status = ?");
            params.push(statusFilter);
          }
          if (severityFilter && ["critical", "high", "medium", "low"].includes(severityFilter)) {
            conditions.push("i.severity = ?");
            params.push(severityFilter);
          }
          const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
          const rows = db
            .prepare(
              `SELECT i.*, m.name as monitor_name
               FROM incidents i
               LEFT JOIN monitors m ON m.id = i.monitor_id
               ${whereSql}
               ORDER BY i.created_at DESC`
            )
            .all(...params) as Record<string, unknown>[];

          const allEvents = db
            .prepare("SELECT * FROM incident_events ORDER BY created_at ASC")
            .all() as Record<string, unknown>[];
          const eventsByIncident = new Map<string, Record<string, unknown>[]>();
          for (const ev of allEvents) {
            const incId = ev.incident_id as string;
            const arr = eventsByIncident.get(incId) ?? [];
            arr.push(ev);
            eventsByIncident.set(incId, arr);
          }

          sendJson(
            res,
            200,
            {
              incidents: rows.map((row) => serializeIncident(row, eventsByIncident.get(row.id as string) ?? []))
            },
            corsOrigin
          );
          return;
        }

        if (method === "POST" && pathname === "/api/incidents") {
          if (!hasRequiredRole(authUser.role, ["admin", "editor"])) {
            sendJson(res, 403, { error: "Editor or Admin role required" }, corsOrigin);
            return;
          }
          let body: unknown;
          try {
            body = await readJson();
          } catch {
            sendJson(res, 400, { error: "Invalid JSON body" }, corsOrigin);
            return;
          }
          const parsed = createIncidentSchema.safeParse(body);
          if (!parsed.success) {
            sendJson(res, 400, { error: "Validation failed", details: parsed.error.flatten() }, corsOrigin);
            return;
          }

          const d = parsed.data;
          if (d.monitorId) {
            const mon = db.prepare("SELECT id FROM monitors WHERE id = ?").get(d.monitorId);
            if (!mon) {
              sendJson(res, 404, { error: "Referenced monitor not found" }, corsOrigin);
              return;
            }
          }

          const incidentId = `inc_${crypto.randomUUID().slice(0, 12)}`;
          const nowIso = new Date().toISOString();
          db.prepare(
            `INSERT INTO incidents (id, monitor_id, title, description, severity, status, source, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, 'open', 'manual', ?, ?, ?)`
          ).run(incidentId, d.monitorId ?? null, d.title, d.description, d.severity, authUser.sub, nowIso, nowIso);
          db.prepare(
            "INSERT INTO incident_events (id, incident_id, actor_id, actor_email, event_type, message, created_at) VALUES (?, ?, ?, ?, 'created', ?, ?)"
          ).run(crypto.randomUUID(), incidentId, authUser.sub, authUser.email, d.description, nowIso);

          const row = db
            .prepare(
              `SELECT i.*, m.name as monitor_name FROM incidents i LEFT JOIN monitors m ON m.id = i.monitor_id WHERE i.id = ?`
            )
            .get(incidentId) as Record<string, unknown>;
          const events = db
            .prepare("SELECT * FROM incident_events WHERE incident_id = ? ORDER BY created_at ASC")
            .all(incidentId) as Record<string, unknown>[];

          sendJson(res, 201, { incident: serializeIncident(row, events) }, corsOrigin);
          return;
        }

        const ackMatch = pathname.match(/^\/api\/incidents\/([^/]+)\/acknowledge$/);
        if (method === "POST" && ackMatch) {
          if (!hasRequiredRole(authUser.role, ["admin", "editor"])) {
            sendJson(res, 403, { error: "Editor or Admin role required" }, corsOrigin);
            return;
          }
          const incidentId = ackMatch[1]!;
          const existing = db.prepare("SELECT * FROM incidents WHERE id = ?").get(incidentId) as
            | Record<string, unknown>
            | undefined;
          if (!existing) {
            sendJson(res, 404, { error: "Incident not found" }, corsOrigin);
            return;
          }
          if (existing.status === "resolved") {
            sendJson(res, 400, { error: "Cannot acknowledge an already resolved incident" }, corsOrigin);
            return;
          }
          let body: unknown = {};
          try {
            body = await readJson();
          } catch {
            sendJson(res, 400, { error: "Invalid JSON body" }, corsOrigin);
            return;
          }
          const parsed = incidentNoteSchema.safeParse(body);
          if (!parsed.success) {
            sendJson(res, 400, { error: "Validation failed", details: parsed.error.flatten() }, corsOrigin);
            return;
          }

          const nowIso = new Date().toISOString();
          db.prepare(
            "UPDATE incidents SET status = 'acknowledged', acknowledged_by = ?, acknowledged_at = ?, updated_at = ? WHERE id = ?"
          ).run(authUser.sub, nowIso, nowIso, incidentId);
          db.prepare(
            "INSERT INTO incident_events (id, incident_id, actor_id, actor_email, event_type, message, created_at) VALUES (?, ?, ?, ?, 'acknowledged', ?, ?)"
          ).run(
            crypto.randomUUID(),
            incidentId,
            authUser.sub,
            authUser.email,
            parsed.data.note || "Incident acknowledged by responder",
            nowIso
          );

          const row = db
            .prepare(
              `SELECT i.*, m.name as monitor_name FROM incidents i LEFT JOIN monitors m ON m.id = i.monitor_id WHERE i.id = ?`
            )
            .get(incidentId) as Record<string, unknown>;
          const events = db
            .prepare("SELECT * FROM incident_events WHERE incident_id = ? ORDER BY created_at ASC")
            .all(incidentId) as Record<string, unknown>[];
          sendJson(res, 200, { incident: serializeIncident(row, events) }, corsOrigin);
          return;
        }

        const resolveMatch = pathname.match(/^\/api\/incidents\/([^/]+)\/resolve$/);
        if (method === "POST" && resolveMatch) {
          if (!hasRequiredRole(authUser.role, ["admin", "editor"])) {
            sendJson(res, 403, { error: "Editor or Admin role required" }, corsOrigin);
            return;
          }
          const incidentId = resolveMatch[1]!;
          const existing = db.prepare("SELECT * FROM incidents WHERE id = ?").get(incidentId) as
            | Record<string, unknown>
            | undefined;
          if (!existing) {
            sendJson(res, 404, { error: "Incident not found" }, corsOrigin);
            return;
          }
          let body: unknown = {};
          try {
            body = await readJson();
          } catch {
            sendJson(res, 400, { error: "Invalid JSON body" }, corsOrigin);
            return;
          }
          const parsed = incidentNoteSchema.safeParse(body);
          if (!parsed.success) {
            sendJson(res, 400, { error: "Validation failed", details: parsed.error.flatten() }, corsOrigin);
            return;
          }

          const nowIso = new Date().toISOString();
          db.prepare(
            "UPDATE incidents SET status = 'resolved', resolved_by = ?, resolved_at = ?, updated_at = ? WHERE id = ?"
          ).run(authUser.sub, nowIso, nowIso, incidentId);
          db.prepare(
            "INSERT INTO incident_events (id, incident_id, actor_id, actor_email, event_type, message, created_at) VALUES (?, ?, ?, ?, 'resolved', ?, ?)"
          ).run(
            crypto.randomUUID(),
            incidentId,
            authUser.sub,
            authUser.email,
            parsed.data.note || "Incident resolved and verified healthy",
            nowIso
          );

          if (existing.monitor_id) {
            db.prepare("UPDATE monitors SET status = 'up', updated_at = ? WHERE id = ?").run(
              nowIso,
              existing.monitor_id as string
            );
          }

          const row = db
            .prepare(
              `SELECT i.*, m.name as monitor_name FROM incidents i LEFT JOIN monitors m ON m.id = i.monitor_id WHERE i.id = ?`
            )
            .get(incidentId) as Record<string, unknown>;
          const events = db
            .prepare("SELECT * FROM incident_events WHERE incident_id = ? ORDER BY created_at ASC")
            .all(incidentId) as Record<string, unknown>[];
          sendJson(res, 200, { incident: serializeIncident(row, events) }, corsOrigin);
          return;
        }

        const singleIncidentMatch = pathname.match(/^\/api\/incidents\/([^/]+)$/);
        if (method === "GET" && singleIncidentMatch) {
          const incidentId = singleIncidentMatch[1]!;
          const row = db
            .prepare(
              `SELECT i.*, m.name as monitor_name FROM incidents i LEFT JOIN monitors m ON m.id = i.monitor_id WHERE i.id = ?`
            )
            .get(incidentId) as Record<string, unknown> | undefined;
          if (!row) {
            sendJson(res, 404, { error: "Incident not found" }, corsOrigin);
            return;
          }
          const events = db
            .prepare("SELECT * FROM incident_events WHERE incident_id = ? ORDER BY created_at ASC")
            .all(incidentId) as Record<string, unknown>[];
          sendJson(res, 200, { incident: serializeIncident(row, events) }, corsOrigin);
          return;
        }

        // Webhook audit inspector & signed test dispatch
        if (method === "GET" && pathname === "/api/webhooks/deliveries") {
          const rows = db
            .prepare("SELECT * FROM webhook_deliveries ORDER BY created_at DESC LIMIT 50")
            .all() as Array<Record<string, unknown>>;
          sendJson(
            res,
            200,
            {
              deliveries: rows.map((r) => ({
                id: r.id as string,
                direction: r.direction as "inbound" | "outbound",
                eventType: r.event_type as string,
                deliveryId: (r.delivery_id as string | null) ?? null,
                endpointUrl: r.endpoint_url as string,
                signature: r.signature as string,
                status: r.status as string,
                httpStatus: Number(r.http_status),
                payloadJson: r.payload_json as string,
                verified: Boolean(r.verified),
                errorMessage: (r.error_message as string | null) ?? null,
                createdAt: r.created_at as string
              }))
            },
            corsOrigin
          );
          return;
        }

        if (method === "POST" && pathname === "/api/webhooks/test-dispatch") {
          if (!hasRequiredRole(authUser.role, ["admin", "editor"])) {
            sendJson(res, 403, { error: "Editor or Admin role required" }, corsOrigin);
            return;
          }
          let body: unknown;
          try {
            body = await readJson();
          } catch {
            sendJson(res, 400, { error: "Invalid JSON body" }, corsOrigin);
            return;
          }
          const parsed = testWebhookDispatchSchema.safeParse(body);
          if (!parsed.success) {
            sendJson(res, 400, { error: "Validation failed", details: parsed.error.flatten() }, corsOrigin);
            return;
          }

          const d = parsed.data;
          const nowIso = new Date().toISOString();
          const timestamp = String(Math.floor(Date.now() / 1000));
          const deliveryId = `dlv_sim_${crypto.randomUUID().slice(0, 10)}`;
          const payloadObj = {
            eventType: d.eventType,
            monitorId: d.monitorId,
            severity: d.severity,
            title: d.title,
            description: d.description
          };
          const rawPayload = JSON.stringify(payloadObj);
          const signature = signWebhookPayload(webhookSecret, timestamp, rawPayload);

          // Process through internal incident creation pipeline after verifying HMAC signature
          const verify = verifyWebhookSignature(webhookSecret, timestamp, signature, rawPayload);
          const incidentId = crypto.randomUUID();
          if (verify.valid) {
            db.prepare(
              `INSERT INTO incidents (id, monitor_id, title, description, severity, status, source, created_by, created_at, updated_at)
               VALUES (?, ?, ?, ?, ?, 'open', 'webhook', ?, ?, ?)`
            ).run(incidentId, d.monitorId ?? null, d.title, d.description, d.severity, authUser.sub, nowIso, nowIso);
            db.prepare(
              "INSERT INTO incident_events (id, incident_id, actor_id, actor_email, event_type, message, created_at) VALUES (?, ?, ?, ?, 'created', ?, ?)"
            ).run(
              crypto.randomUUID(),
              incidentId,
              authUser.sub,
              authUser.email,
              `Simulated HMAC-SHA256 alert webhook (${d.eventType})`,
              nowIso
            );
          }

          db.prepare(
            `INSERT INTO webhook_deliveries (id, direction, event_type, delivery_id, endpoint_url, signature, status, http_status, payload_json, verified, error_message, created_at)
             VALUES (?, 'inbound', ?, ?, ?, ?, 'accepted', 202, ?, 1, NULL, ?)`
          ).run(
            crypto.randomUUID(),
            d.eventType,
            deliveryId,
            d.targetUrl ?? "/api/webhooks/alerts",
            signature,
            rawPayload,
            nowIso
          );

          sendJson(
            res,
            202,
            {
              accepted: true,
              deliveryId,
              timestamp,
              signature,
              incidentId
            },
            corsOrigin
          );
          return;
        }

        sendJson(res, 404, { error: "API endpoint not found" }, corsOrigin);
        return;
      }

      // 5. Static frontend serving with path traversal protection
      if (fs.existsSync(staticDir)) {
        const reqPath = pathname === "/" ? "/index.html" : pathname;
        const safePath = resolveSafeStaticPath(staticDir, reqPath);
        if (safePath && fs.existsSync(safePath) && fs.statSync(safePath).isFile()) {
          const ext = path.extname(safePath).toLowerCase();
          res.writeHead(200, {
            "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
            "X-Content-Type-Options": "nosniff"
          });
          fs.createReadStream(safePath).pipe(res);
          return;
        }
        const indexHtml = path.join(staticDir, "index.html");
        if (fs.existsSync(indexHtml)) {
          res.writeHead(200, {
            "Content-Type": "text/html; charset=utf-8",
            "X-Content-Type-Options": "nosniff"
          });
          fs.createReadStream(indexHtml).pipe(res);
          return;
        }
      }

      sendJson(res, 404, { error: "Not found" }, corsOrigin);
    } catch (err) {
      if (err instanceof Error && err.message === "PAYLOAD_TOO_LARGE") {
        sendJson(res, 413, { error: "Request body exceeds 1MB limit" }, corsOrigin);
        return;
      }
      sendJson(res, 500, { error: "Internal server error" }, corsOrigin);
    }
  });

  return {
    server,
    db,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      db.close();
    }
  };
}

// Start server directly when executed as main entrypoint
const isDirectMain = process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
if (isDirectMain) {
  const port = Number(process.env.PORT ?? 4104);
  const instance = createPulseServer({
    seedDemo: process.env.SEED_DEMO === "true"
  });
  instance.server.listen(port, "0.0.0.0", () => {
    console.log(`[gs-devops-pulse] listening on http://localhost:${port}`);
  });
}
