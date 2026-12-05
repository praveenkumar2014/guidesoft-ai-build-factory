import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {
  generateWebhookSecret,
  hashPassword,
  signWebhookPayload,
  type Role
} from "./security";

export interface DbOptions {
  dbPath?: string;
  port?: number;
  seed?: boolean;
}

export function initDatabase(options: DbOptions = {}): DatabaseSync {
  const dbPath = options.dbPath ?? process.env.SQLITE_PATH ?? "./data/gs-webhook-relay.db";
  if (dbPath !== ":memory:") {
    const dir = path.dirname(path.resolve(dbPath));
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = ON;");
  if (dbPath !== ":memory:") {
    db.exec("PRAGMA journal_mode = WAL;");
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')) DEFAULT 'viewer',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS webhook_subscriptions (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      target_url TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      event_patterns TEXT NOT NULL DEFAULT '["*"]',
      custom_headers TEXT NOT NULL DEFAULT '{}',
      signing_secret TEXT NOT NULL,
      max_retries INTEGER NOT NULL DEFAULT 3,
      active INTEGER NOT NULL DEFAULT 1,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_subscriptions_active ON webhook_subscriptions(active);

    CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY,
      event_type TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'gs.control-plane',
      idempotency_key TEXT UNIQUE,
      payload TEXT NOT NULL,
      published_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      matched_subscriptions INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_events_type_created ON events(event_type, created_at DESC);

    CREATE TABLE IF NOT EXISTS delivery_attempts (
      id TEXT PRIMARY KEY,
      event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
      subscription_id TEXT NOT NULL REFERENCES webhook_subscriptions(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      target_url TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'delivered', 'failed', 'dead_letter')),
      attempt_count INTEGER NOT NULL DEFAULT 1,
      max_retries INTEGER NOT NULL DEFAULT 3,
      response_status INTEGER,
      response_body TEXT NOT NULL DEFAULT '',
      request_headers TEXT NOT NULL DEFAULT '{}',
      signature_header TEXT NOT NULL DEFAULT '',
      latency_ms INTEGER NOT NULL DEFAULT 0,
      error_message TEXT NOT NULL DEFAULT '',
      next_retry_at TEXT,
      last_attempt_at TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_deliveries_status ON delivery_attempts(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_deliveries_sub ON delivery_attempts(subscription_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_deliveries_event ON delivery_attempts(event_id);

    CREATE TABLE IF NOT EXISTS inbound_webhooks (
      id TEXT PRIMARY KEY,
      source TEXT NOT NULL DEFAULT 'external',
      subscription_id TEXT REFERENCES webhook_subscriptions(id) ON DELETE SET NULL,
      event_type TEXT NOT NULL DEFAULT 'inbound.webhook',
      signature_header TEXT NOT NULL DEFAULT '',
      verified INTEGER NOT NULL DEFAULT 0,
      verification_reason TEXT NOT NULL DEFAULT 'verified',
      payload TEXT NOT NULL,
      headers TEXT NOT NULL DEFAULT '{}',
      received_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_inbound_received ON inbound_webhooks(received_at DESC);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      actor_email TEXT NOT NULL DEFAULT 'system',
      actor_role TEXT NOT NULL DEFAULT 'system',
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT NOT NULL,
      details TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);
  `);

  if (options.seed !== false) {
    seedInitialData(db, options.port ?? Number(process.env.PORT || 4107));
  }

  return db;
}

function seedInitialData(db: DatabaseSync, port: number): void {
  const row = db.prepare("SELECT COUNT(*) AS cnt FROM users").get() as { cnt: number };
  if (row.cnt > 0) return;

  const now = new Date().toISOString();
  const users: Array<{ id: string; email: string; name: string; pass: string; role: Role }> = [
    { id: "usr_admin_01", email: "admin@guidesoft.dev", name: "Platform Admin", pass: "Admin!234", role: "admin" },
    { id: "usr_editor_01", email: "editor@guidesoft.dev", name: "Webhook Operator", pass: "Editor!234", role: "editor" },
    { id: "usr_viewer_01", email: "viewer@guidesoft.dev", name: "Audit Viewer", pass: "Viewer!234", role: "viewer" }
  ];

  const insertUser = db.prepare(
    "INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  );
  for (const u of users) {
    insertUser.run(u.id, u.email, u.name, hashPassword(u.pass), u.role, now);
  }

  const secret1 = generateWebhookSecret();
  const secret2 = generateWebhookSecret();
  const secret3 = generateWebhookSecret();

  const insertSub = db.prepare(`
    INSERT INTO webhook_subscriptions (
      id, name, target_url, description, event_patterns, custom_headers,
      signing_secret, max_retries, active, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const sinkUrl = `http://127.0.0.1:${port}/api/webhooks/sandbox-sink`;

  insertSub.run(
    "sub_orders_sink",
    "Order Fulfillment Sink",
    sinkUrl,
    "Receives order.* and checkout.* domain events via signed HMAC-SHA256 delivery.",
    JSON.stringify(["order.*", "checkout.completed"]),
    JSON.stringify({ "X-Environment": "production" }),
    secret1,
    3,
    1,
    "usr_admin_01",
    now,
    now
  );

  insertSub.run(
    "sub_billing_dlq",
    "Billing Ledger Relay",
    sinkUrl,
    "Processes invoice.* and payment.* webhook notifications with DLQ resilience.",
    JSON.stringify(["invoice.*", "payment.*"]),
    JSON.stringify({ "X-Tenant": "gs-billing" }),
    secret2,
    3,
    1,
    "usr_editor_01",
    now,
    now
  );

  insertSub.run(
    "sub_analytics_paused",
    "Warehouse Stream (Paused)",
    "https://analytics-ingest.example.invalid/webhooks",
    "Paused analytics warehouse collector for backfill maintenance.",
    JSON.stringify(["*"]),
    JSON.stringify({}),
    secret3,
    5,
    0,
    "usr_admin_01",
    now,
    now
  );

  const evt1Id = "evt_seed_order_01";
  const evt1Payload = {
    orderId: "ORD-90421",
    customerId: "CUS-109",
    amountCents: 14900,
    currency: "USD",
    status: "confirmed"
  };

  const evt2Id = "evt_seed_pay_02";
  const evt2Payload = {
    paymentId: "PAY-44109",
    invoiceId: "INV-8812",
    amountCents: 49900,
    currency: "USD",
    failureCode: "upstream_timeout"
  };

  const insertEvt = db.prepare(`
    INSERT INTO events (id, event_type, source, idempotency_key, payload, published_by, matched_subscriptions, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertEvt.run(
    evt1Id,
    "order.created",
    "gs.commerce",
    "idem-order-90421",
    JSON.stringify(evt1Payload),
    "usr_editor_01",
    1,
    now
  );

  insertEvt.run(
    evt2Id,
    "payment.failed",
    "gs.billing",
    "idem-pay-44109",
    JSON.stringify(evt2Payload),
    "usr_editor_01",
    1,
    now
  );

  const signed1 = signWebhookPayload(JSON.stringify(evt1Payload), secret1);
  const signed2 = signWebhookPayload(JSON.stringify(evt2Payload), secret2);

  const insertDelivery = db.prepare(`
    INSERT INTO delivery_attempts (
      id, event_id, subscription_id, event_type, target_url, status,
      attempt_count, max_retries, response_status, response_body,
      request_headers, signature_header, latency_ms, error_message,
      next_retry_at, last_attempt_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertDelivery.run(
    "dlv_seed_ok_01",
    evt1Id,
    "sub_orders_sink",
    "order.created",
    sinkUrl,
    "delivered",
    1,
    3,
    202,
    JSON.stringify({ received: true, sink: "sandbox" }),
    JSON.stringify({ "X-GS-Event-Id": evt1Id, "X-GS-Signature": signed1.header }),
    signed1.header,
    18,
    "",
    null,
    now,
    now
  );

  insertDelivery.run(
    "dlv_seed_dlq_02",
    evt2Id,
    "sub_billing_dlq",
    "payment.failed",
    sinkUrl,
    "dead_letter",
    3,
    3,
    503,
    "Service Unavailable (seeded DLQ event ready for retry)",
    JSON.stringify({ "X-GS-Event-Id": evt2Id, "X-GS-Signature": signed2.header }),
    signed2.header,
    412,
    "HTTP 503 after 3 attempts",
    null,
    now,
    now
  );

  const inboundPayload = { provider: "stripe", event: "charge.succeeded", amount: 14900 };
  const inboundSecret = process.env.INBOUND_WEBHOOK_SECRET || "whsec_gs_inbound_default_signing_secret";
  const signedInbound = signWebhookPayload(JSON.stringify(inboundPayload), inboundSecret);

  db.prepare(`
    INSERT INTO inbound_webhooks (
      id, source, subscription_id, event_type, signature_header,
      verified, verification_reason, payload, headers, received_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    `inb_${crypto.randomUUID().slice(0, 8)}`,
    "stripe-gateway",
    null,
    "charge.succeeded",
    signedInbound.header,
    1,
    "verified",
    JSON.stringify(inboundPayload),
    JSON.stringify({ "x-gs-source": "stripe-gateway" }),
    now
  );

  const insertAudit = db.prepare(`
    INSERT INTO audit_logs (id, actor_id, actor_email, actor_role, action, resource_type, resource_id, details, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertAudit.run(
    "aud_seed_01",
    "usr_admin_01",
    "admin@guidesoft.dev",
    "admin",
    "gateway.initialized",
    "system",
    "gs-webhook-relay",
    JSON.stringify({ subscriptionsSeeded: 3, dlqPending: 1 }),
    now
  );
}
