import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { hashPassword } from "./security.ts";
import { calculateTaxAndRouting, computePeriodEnd } from "./billing.ts";

export function openBillingDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ":memory:") {
    const dir = path.dirname(dbPath);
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
      role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);

    CREATE TABLE IF NOT EXISTS plans (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
      currency TEXT NOT NULL CHECK (currency IN ('INR', 'USD', 'EUR', 'GBP', 'SGD', 'AUD')),
      billing_interval TEXT NOT NULL CHECK (billing_interval IN ('monthly', 'quarterly', 'yearly')),
      trial_days INTEGER NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY,
      plan_id TEXT NOT NULL REFERENCES plans(id) ON DELETE RESTRICT,
      customer_name TEXT NOT NULL,
      customer_email TEXT NOT NULL,
      billing_country TEXT NOT NULL,
      billing_state TEXT NOT NULL DEFAULT '',
      tax_id TEXT NOT NULL DEFAULT '',
      tax_exempt INTEGER NOT NULL DEFAULT 0,
      gateway TEXT NOT NULL CHECK (gateway IN ('razorpay', 'paypal')),
      currency TEXT NOT NULL,
      subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
      tax_rate_bps INTEGER NOT NULL DEFAULT 0,
      tax_amount_cents INTEGER NOT NULL DEFAULT 0,
      total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
      tax_type TEXT NOT NULL DEFAULT 'EXPORT_ZERO_RATED',
      status TEXT NOT NULL CHECK (status IN ('trialing', 'active', 'past_due', 'paused', 'canceled')),
      gateway_subscription_ref TEXT NOT NULL DEFAULT '',
      current_period_start TEXT NOT NULL,
      current_period_end TEXT NOT NULL,
      cancel_at_period_end INTEGER NOT NULL DEFAULT 0,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_subscriptions_status ON subscriptions (status);
    CREATE INDEX IF NOT EXISTS idx_subscriptions_gateway ON subscriptions (gateway);

    CREATE TABLE IF NOT EXISTS invoices (
      id TEXT PRIMARY KEY,
      invoice_number TEXT NOT NULL UNIQUE,
      subscription_id TEXT REFERENCES subscriptions(id) ON DELETE SET NULL,
      customer_name TEXT NOT NULL,
      customer_email TEXT NOT NULL,
      billing_country TEXT NOT NULL,
      billing_state TEXT NOT NULL DEFAULT '',
      tax_id TEXT NOT NULL DEFAULT '',
      tax_exempt INTEGER NOT NULL DEFAULT 0,
      gateway TEXT NOT NULL CHECK (gateway IN ('razorpay', 'paypal')),
      gateway_override INTEGER NOT NULL DEFAULT 0,
      currency TEXT NOT NULL,
      subtotal_cents INTEGER NOT NULL CHECK (subtotal_cents >= 0),
      tax_rate_bps INTEGER NOT NULL DEFAULT 0,
      tax_amount_cents INTEGER NOT NULL DEFAULT 0,
      total_cents INTEGER NOT NULL CHECK (total_cents >= 0),
      tax_type TEXT NOT NULL DEFAULT 'EXPORT_ZERO_RATED',
      tax_breakdown_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL CHECK (status IN ('draft', 'pending', 'authorized', 'paid', 'failed', 'refunded', 'void')),
      gateway_order_ref TEXT NOT NULL DEFAULT '',
      gateway_payment_ref TEXT NOT NULL DEFAULT '',
      due_date TEXT NOT NULL,
      paid_at TEXT,
      notes TEXT NOT NULL DEFAULT '',
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_invoices_status ON invoices (status);
    CREATE INDEX IF NOT EXISTS idx_invoices_gateway ON invoices (gateway);
    CREATE INDEX IF NOT EXISTS idx_invoices_subscription ON invoices (subscription_id);

    CREATE TABLE IF NOT EXISTS invoice_items (
      id TEXT PRIMARY KEY,
      invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
      description TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_price_cents INTEGER NOT NULL CHECK (unit_price_cents >= 0),
      amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0),
      sac_hsn_code TEXT NOT NULL DEFAULT '998314'
    );
    CREATE INDEX IF NOT EXISTS idx_invoice_items_invoice ON invoice_items (invoice_id);

    CREATE TABLE IF NOT EXISTS webhook_events (
      id TEXT PRIMARY KEY,
      idempotency_key TEXT NOT NULL UNIQUE,
      event_type TEXT NOT NULL,
      gateway TEXT NOT NULL CHECK (gateway IN ('razorpay', 'paypal')),
      invoice_id TEXT REFERENCES invoices(id) ON DELETE SET NULL,
      subscription_id TEXT REFERENCES subscriptions(id) ON DELETE SET NULL,
      gateway_tx_id TEXT NOT NULL DEFAULT '',
      signature_valid INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK (status IN ('processed', 'ignored', 'rejected')),
      payload_json TEXT NOT NULL,
      response_json TEXT NOT NULL DEFAULT '{}',
      received_at TEXT NOT NULL,
      processed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_webhook_events_idem ON webhook_events (idempotency_key);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      actor_email TEXT NOT NULL DEFAULT 'system',
      actor_role TEXT NOT NULL DEFAULT 'system',
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs (created_at DESC);
  `);

  return db;
}

export function seedDefaultPlans(db: DatabaseSync): void {
  const countRow = db.prepare("SELECT COUNT(*) AS cnt FROM plans").get() as { cnt: number } | undefined;
  if ((countRow?.cnt ?? 0) > 0) return;

  const now = new Date().toISOString();
  const insertPlan = db.prepare(`
    INSERT INTO plans (id, code, name, description, amount_cents, currency, billing_interval, trial_days, active, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?)
  `);

  const plans = [
    ["plan_in_starter", "starter-in-monthly", "India Starter (INR)", "Razorpay UPI & NetBanking plan for Indian startups", 249900, "INR", "monthly", 7],
    ["plan_in_growth", "growth-in-monthly", "India Growth GST (INR)", "Full GST invoicing & automated Razorpay Autopay", 799900, "INR", "monthly", 14],
    ["plan_global_pro", "pro-global-monthly", "Global Pro (USD)", "International SaaS billing routed via PayPal Commerce", 4900, "USD", "monthly", 14],
    ["plan_eu_scale", "scale-eu-yearly", "Europe Enterprise (EUR)", "Annual EU VAT-compliant billing via PayPal", 99000, "EUR", "yearly", 0]
  ] as const;

  for (const [id, code, name, desc, amount, curr, interval, trial] of plans) {
    insertPlan.run(id, code, name, desc, amount, curr, interval, trial, now);
  }
}

export function seedDemoDatabase(db: DatabaseSync): void {
  seedDefaultPlans(db);

  const userCount = (db.prepare("SELECT COUNT(*) AS cnt FROM users").get() as { cnt: number } | undefined)?.cnt ?? 0;
  if (userCount > 0) return;

  const now = new Date().toISOString();
  const demoPassHash = hashPassword("BillingHub#2026");

  const insertUser = db.prepare(`
    INSERT INTO users (id, email, name, password_hash, role, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  insertUser.run("usr_admin_1", "admin@guidesoft.in", "Aarav Sharma (Admin)", demoPassHash, "admin", now, now);
  insertUser.run("usr_editor_1", "editor@guidesoft.in", "Priya Nair (Billing Ops)", demoPassHash, "editor", now, now);
  insertUser.run("usr_viewer_1", "viewer@guidesoft.in", "Liam Carter (Finance Audit)", demoPassHash, "viewer", now, now);

  const insertSub = db.prepare(`
    INSERT INTO subscriptions (
      id, plan_id, customer_name, customer_email, billing_country, billing_state, tax_id,
      tax_exempt, gateway, currency, subtotal_cents, tax_rate_bps, tax_amount_cents, total_cents,
      tax_type, status, gateway_subscription_ref, current_period_start, current_period_end,
      cancel_at_period_end, created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)
  `);

  const sub1Tax = calculateTaxAndRouting({
    subtotalCents: 799900,
    billingCountry: "IN",
    billingState: "KA",
    currency: "INR"
  });
  insertSub.run(
    "sub_demo_in_ka",
    "plan_in_growth",
    "Kaveri Cloud Labs Pvt Ltd",
    "finance@kavericloud.in",
    "IN",
    "KA",
    "29AABCK4829L1Z5",
    0,
    sub1Tax.gateway,
    sub1Tax.currency,
    sub1Tax.subtotalCents,
    sub1Tax.taxRateBps,
    sub1Tax.taxAmountCents,
    sub1Tax.totalCents,
    sub1Tax.taxType,
    "active",
    "rzp_sub_982104KA",
    now,
    computePeriodEnd(now, "monthly", 0),
    "usr_admin_1",
    now,
    now
  );

  const sub2Tax = calculateTaxAndRouting({
    subtotalCents: 4900,
    billingCountry: "US",
    billingState: "CA",
    currency: "USD"
  });
  insertSub.run(
    "sub_demo_us_1",
    "plan_global_pro",
    "Northstar Telemetry Inc.",
    "ap@northstartelemetry.com",
    "US",
    "CA",
    "US-94-3829102",
    0,
    sub2Tax.gateway,
    sub2Tax.currency,
    sub2Tax.subtotalCents,
    sub2Tax.taxRateBps,
    sub2Tax.taxAmountCents,
    sub2Tax.totalCents,
    sub2Tax.taxType,
    "active",
    "I-PP9283741US",
    now,
    computePeriodEnd(now, "monthly", 0),
    "usr_editor_1",
    now,
    now
  );

  const sub3Tax = calculateTaxAndRouting({
    subtotalCents: 99000,
    billingCountry: "DE",
    billingState: "BE",
    currency: "EUR"
  });
  insertSub.run(
    "sub_demo_de_1",
    "plan_eu_scale",
    "Berlin FinTech GmbH",
    "billing@berlinfintech.de",
    "DE",
    "BE",
    "DE298123456",
    0,
    sub3Tax.gateway,
    sub3Tax.currency,
    sub3Tax.subtotalCents,
    sub3Tax.taxRateBps,
    sub3Tax.taxAmountCents,
    sub3Tax.totalCents,
    sub3Tax.taxType,
    "past_due",
    "I-PP5512098DE",
    now,
    computePeriodEnd(now, "yearly", 0),
    "usr_admin_1",
    now,
    now
  );

  const insertInv = db.prepare(`
    INSERT INTO invoices (
      id, invoice_number, subscription_id, customer_name, customer_email, billing_country,
      billing_state, tax_id, tax_exempt, gateway, gateway_override, currency,
      subtotal_cents, tax_rate_bps, tax_amount_cents, total_cents, tax_type, tax_breakdown_json,
      status, gateway_order_ref, gateway_payment_ref, due_date, paid_at, notes,
      created_by, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const insertItem = db.prepare(`
    INSERT INTO invoice_items (id, invoice_id, description, quantity, unit_price_cents, amount_cents, sac_hsn_code)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const due14 = new Date(Date.now() + 14 * 86400_000).toISOString();

  // Invoice 1: Paid India Intra-state GST via Razorpay
  insertInv.run(
    "inv_demo_001",
    "GS-INV-2026-0001",
    "sub_demo_in_ka",
    "Kaveri Cloud Labs Pvt Ltd",
    "finance@kavericloud.in",
    "IN",
    "KA",
    "29AABCK4829L1Z5",
    0,
    sub1Tax.gateway,
    sub1Tax.currency,
    sub1Tax.subtotalCents,
    sub1Tax.taxRateBps,
    sub1Tax.taxAmountCents,
    sub1Tax.totalCents,
    sub1Tax.taxType,
    JSON.stringify(sub1Tax.breakdown),
    "paid",
    "order_rzp_001KA",
    "pay_rzp_settled_001",
    due14,
    now,
    "Monthly India Growth GST subscription settlement",
    "usr_admin_1",
    now,
    now
  );
  insertItem.run("item_demo_1", "inv_demo_001", "India Growth GST (INR) — Monthly Platform Seat", 1, 799900, 799900, "998314");

  // Invoice 2: Pending India Inter-state IGST via Razorpay (Mumbai MH)
  const inv2Tax = calculateTaxAndRouting({
    subtotalCents: 1500000,
    billingCountry: "IN",
    billingState: "MH",
    currency: "INR"
  });
  insertInv.run(
    "inv_demo_002",
    "GS-INV-2026-0002",
    null,
    "Sahyadri Logistics Tech",
    "accounts@sahyadritech.in",
    "IN",
    "MH",
    "27AAACS9912K1Z1",
    0,
    inv2Tax.gateway,
    inv2Tax.currency,
    inv2Tax.subtotalCents,
    inv2Tax.taxRateBps,
    inv2Tax.taxAmountCents,
    inv2Tax.totalCents,
    inv2Tax.taxType,
    JSON.stringify(inv2Tax.breakdown),
    "pending",
    "order_rzp_002MH",
    "",
    due14,
    null,
    "API Gateway Dedicated Cluster Onboarding (Inter-state IGST 18%)",
    "usr_editor_1",
    now,
    now
  );
  insertItem.run("item_demo_2", "inv_demo_002", "Dedicated Billing Cluster Setup", 1, 1500000, 1500000, "998313");

  // Invoice 3: Pending EU VAT via PayPal
  insertInv.run(
    "inv_demo_003",
    "GS-INV-2026-0003",
    "sub_demo_de_1",
    "Berlin FinTech GmbH",
    "billing@berlinfintech.de",
    "DE",
    "BE",
    "DE298123456",
    0,
    sub3Tax.gateway,
    sub3Tax.currency,
    sub3Tax.subtotalCents,
    sub3Tax.taxRateBps,
    sub3Tax.taxAmountCents,
    sub3Tax.totalCents,
    sub3Tax.taxType,
    JSON.stringify(sub3Tax.breakdown),
    "pending",
    "PP-ORD-88371DE",
    "",
    due14,
    null,
    "Annual Europe Enterprise Renewal (EU VAT 20%)",
    "usr_admin_1",
    now,
    now
  );
  insertItem.run("item_demo_3", "inv_demo_003", "Europe Enterprise Annual License", 1, 99000, 99000, "998314");

  // Invoice 4: Paid US Export Zero-Rated via PayPal
  insertInv.run(
    "inv_demo_004",
    "GS-INV-2026-0004",
    "sub_demo_us_1",
    "Northstar Telemetry Inc.",
    "ap@northstartelemetry.com",
    "US",
    "CA",
    "US-94-3829102",
    0,
    sub2Tax.gateway,
    sub2Tax.currency,
    sub2Tax.subtotalCents,
    sub2Tax.taxRateBps,
    sub2Tax.taxAmountCents,
    sub2Tax.totalCents,
    sub2Tax.taxType,
    JSON.stringify(sub2Tax.breakdown),
    "paid",
    "PP-ORD-77120US",
    "PP-CAP-991028US",
    due14,
    now,
    "Global Pro Monthly Subscription",
    "usr_editor_1",
    now,
    now
  );
  insertItem.run("item_demo_4", "inv_demo_004", "Global Pro (USD) — Monthly", 1, 4900, 4900, "998314");

  // Sample Webhook Events
  const insertWebhook = db.prepare(`
    INSERT INTO webhook_events (
      id, idempotency_key, event_type, gateway, invoice_id, subscription_id,
      gateway_tx_id, signature_valid, status, payload_json, response_json, received_at, processed_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'processed', ?, ?, ?, ?)
  `);

  insertWebhook.run(
    `wh_${crypto.randomUUID().slice(0, 8)}`,
    "evt_rzp_demo_001",
    "payment.captured",
    "razorpay",
    "inv_demo_001",
    "sub_demo_in_ka",
    "pay_rzp_settled_001",
    JSON.stringify({ eventId: "evt_rzp_demo_001", eventType: "payment.captured", gateway: "razorpay", invoiceId: "inv_demo_001", gatewayTxId: "pay_rzp_settled_001" }),
    JSON.stringify({ accepted: true, idempotent: false, invoiceStatus: "paid" }),
    now,
    now
  );

  insertWebhook.run(
    `wh_${crypto.randomUUID().slice(0, 8)}`,
    "evt_pp_demo_004",
    "payment.captured",
    "paypal",
    "inv_demo_004",
    "sub_demo_us_1",
    "PP-CAP-991028US",
    JSON.stringify({ eventId: "evt_pp_demo_004", eventType: "payment.captured", gateway: "paypal", invoiceId: "inv_demo_004", gatewayTxId: "PP-CAP-991028US" }),
    JSON.stringify({ accepted: true, idempotent: false, invoiceStatus: "paid" }),
    now,
    now
  );

  const insertAudit = db.prepare(`
    INSERT INTO audit_logs (id, actor_id, actor_email, actor_role, action, entity_type, entity_id, details_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  insertAudit.run(
    `aud_${crypto.randomUUID().slice(0, 8)}`,
    "usr_admin_1",
    "admin@guidesoft.in",
    "admin",
    "invoice.settled_via_webhook",
    "invoice",
    "inv_demo_001",
    JSON.stringify({ gateway: "razorpay", gatewayTxId: "pay_rzp_settled_001", totalCents: sub1Tax.totalCents, currency: "INR" }),
    now
  );
  insertAudit.run(
    `aud_${crypto.randomUUID().slice(0, 8)}`,
    "usr_editor_1",
    "editor@guidesoft.in",
    "editor",
    "invoice.created",
    "invoice",
    "inv_demo_002",
    JSON.stringify({ gateway: "razorpay", taxType: "GST_INTER", totalCents: inv2Tax.totalCents, currency: "INR" }),
    now
  );
}
