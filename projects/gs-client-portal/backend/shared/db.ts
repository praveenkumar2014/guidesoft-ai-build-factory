import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

export function openSqliteDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ":memory:") {
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA journal_mode = WAL;");
  initSchema(db);
  return db;
}

export function initSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL,
      company TEXT NOT NULL DEFAULT 'GS IT Solutions',
      role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS engagements (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      client_name TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('discovery', 'active', 'on_hold', 'completed')),
      total_budget_cents INTEGER NOT NULL CHECK (total_budget_cents >= 0),
      spent_budget_cents INTEGER NOT NULL DEFAULT 0 CHECK (spent_budget_cents >= 0),
      currency TEXT NOT NULL DEFAULT 'USD',
      account_lead_email TEXT NOT NULL,
      start_date TEXT NOT NULL,
      target_end_date TEXT NOT NULL,
      created_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS milestones (
      id TEXT PRIMARY KEY,
      engagement_id TEXT NOT NULL REFERENCES engagements(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      deliverable_url TEXT NOT NULL DEFAULT '',
      due_date TEXT NOT NULL,
      budget_allocation_cents INTEGER NOT NULL DEFAULT 0 CHECK (budget_allocation_cents >= 0),
      status TEXT NOT NULL CHECK (status IN ('draft', 'in_review', 'approved', 'revision_requested')),
      reviewer_notes TEXT NOT NULL DEFAULT '',
      signed_off_by TEXT REFERENCES users(id),
      signed_off_at TEXT,
      created_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS deliverables (
      id TEXT PRIMARY KEY,
      milestone_id TEXT NOT NULL REFERENCES milestones(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      artifact_type TEXT NOT NULL CHECK (artifact_type IN ('architecture_doc', 'release_build', 'security_report', 'design_spec', 'runbook')),
      storage_key TEXT NOT NULL,
      checksum_sha256 TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      submitted_by TEXT NOT NULL REFERENCES users(id),
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS budget_entries (
      id TEXT PRIMARY KEY,
      engagement_id TEXT NOT NULL REFERENCES engagements(id) ON DELETE CASCADE,
      milestone_id TEXT REFERENCES milestones(id) ON DELETE SET NULL,
      category TEXT NOT NULL CHECK (category IN ('engineering', 'cloud_infra', 'design', 'qa_security', 'retainer')),
      description TEXT NOT NULL,
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      recorded_by TEXT NOT NULL REFERENCES users(id),
      recorded_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS webhook_events (
      id TEXT PRIMARY KEY,
      direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
      event_type TEXT NOT NULL,
      idempotency_key TEXT UNIQUE,
      signature TEXT NOT NULL,
      verified INTEGER NOT NULL DEFAULT 0,
      http_status INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_id TEXT REFERENCES users(id),
      actor_email TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_engagements_status ON engagements(status);
    CREATE INDEX IF NOT EXISTS idx_milestones_engagement ON milestones(engagement_id);
    CREATE INDEX IF NOT EXISTS idx_milestones_status ON milestones(status);
    CREATE INDEX IF NOT EXISTS idx_deliverables_milestone ON deliverables(milestone_id);
    CREATE INDEX IF NOT EXISTS idx_budget_entries_engagement ON budget_entries(engagement_id);
    CREATE INDEX IF NOT EXISTS idx_webhook_events_created ON webhook_events(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_entity ON audit_logs(entity_type, entity_id);
  `);
}
