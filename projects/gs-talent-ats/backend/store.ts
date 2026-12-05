import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { hashPassword, type Role } from "./shared/security.ts";

export function initializeSqliteDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
  }
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA journal_mode = WAL;");

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
      department TEXT NOT NULL DEFAULT 'Talent Acquisition',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS requisitions (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      department TEXT NOT NULL,
      location TEXT NOT NULL,
      employment_type TEXT NOT NULL CHECK (employment_type IN ('full_time', 'part_time', 'contract', 'internship')),
      work_mode TEXT NOT NULL CHECK (work_mode IN ('remote', 'hybrid', 'onsite')),
      status TEXT NOT NULL CHECK (status IN ('draft', 'open', 'paused', 'closed')),
      headcount INTEGER NOT NULL DEFAULT 1 CHECK (headcount >= 1),
      salary_min INTEGER NOT NULL DEFAULT 0,
      salary_max INTEGER NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'USD',
      description TEXT NOT NULL,
      requirements_json TEXT NOT NULL DEFAULT '[]',
      hiring_manager_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_requisitions_status ON requisitions(status);
    CREATE INDEX IF NOT EXISTS idx_requisitions_department ON requisitions(department);

    CREATE TABLE IF NOT EXISTS applications (
      id TEXT PRIMARY KEY,
      requisition_id TEXT NOT NULL REFERENCES requisitions(id) ON DELETE CASCADE,
      candidate_name TEXT NOT NULL,
      candidate_email TEXT NOT NULL,
      candidate_phone TEXT NOT NULL DEFAULT '',
      location TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL CHECK (source IN ('career_portal', 'linkedin', 'referral', 'indeed', 'webhook', 'direct')),
      current_stage TEXT NOT NULL CHECK (current_stage IN ('applied', 'screening', 'interview', 'offer', 'hired')),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'rejected', 'withdrawn')),
      resume_url TEXT NOT NULL DEFAULT '',
      linkedin_url TEXT NOT NULL DEFAULT '',
      skills_json TEXT NOT NULL DEFAULT '[]',
      notes TEXT NOT NULL DEFAULT '',
      rating_avg REAL NOT NULL DEFAULT 0,
      scorecard_count INTEGER NOT NULL DEFAULT 0,
      external_id TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (requisition_id, candidate_email)
    );

    CREATE INDEX IF NOT EXISTS idx_applications_req_id ON applications(requisition_id);
    CREATE INDEX IF NOT EXISTS idx_applications_stage ON applications(current_stage);
    CREATE INDEX IF NOT EXISTS idx_applications_email ON applications(candidate_email);

    CREATE TABLE IF NOT EXISTS scorecards (
      id TEXT PRIMARY KEY,
      application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
      interviewer_id TEXT REFERENCES users(id) ON DELETE SET NULL,
      interviewer_name TEXT NOT NULL,
      interview_round TEXT NOT NULL,
      technical_depth INTEGER NOT NULL CHECK (technical_depth BETWEEN 1 AND 5),
      problem_solving INTEGER NOT NULL CHECK (problem_solving BETWEEN 1 AND 5),
      communication INTEGER NOT NULL CHECK (communication BETWEEN 1 AND 5),
      culture_add INTEGER NOT NULL CHECK (culture_add BETWEEN 1 AND 5),
      role_alignment INTEGER NOT NULL CHECK (role_alignment BETWEEN 1 AND 5),
      overall_score REAL NOT NULL,
      recommendation TEXT NOT NULL CHECK (recommendation IN ('strong_hire', 'hire', 'no_hire', 'strong_no_hire')),
      strengths TEXT NOT NULL DEFAULT '',
      concerns TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_scorecards_app_id ON scorecards(application_id);

    CREATE TABLE IF NOT EXISTS stage_transitions (
      id TEXT PRIMARY KEY,
      application_id TEXT NOT NULL REFERENCES applications(id) ON DELETE CASCADE,
      from_stage TEXT NOT NULL,
      to_stage TEXT NOT NULL,
      changed_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      changed_by_name TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_stage_transitions_app_id ON stage_transitions(application_id);

    CREATE TABLE IF NOT EXISTS webhook_events (
      id TEXT PRIMARY KEY,
      direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
      provider TEXT NOT NULL,
      event_type TEXT NOT NULL,
      idempotency_key TEXT NOT NULL DEFAULT '',
      signature_valid INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL CHECK (status IN ('processed', 'rejected', 'delivered', 'failed')),
      payload_json TEXT NOT NULL,
      response_json TEXT NOT NULL DEFAULT '{}',
      error_message TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_webhook_events_created_at ON webhook_events(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_webhook_events_idempotency ON webhook_events(idempotency_key);

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL,
      actor_email TEXT NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT NOT NULL,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_audit_logs_created_at ON audit_logs(created_at DESC);
  `);

  return db;
}

export function seedDemoData(db: DatabaseSync): void {
  const existingCount = db.prepare("SELECT COUNT(*) AS cnt FROM users").get() as { cnt: number };
  if (existingCount.cnt > 0) {
    return;
  }

  const now = new Date().toISOString();
  const demoUsers: Array<{ id: string; email: string; name: string; role: Role; department: string; password: string }> = [
    {
      id: "usr-admin-01",
      email: process.env.DEMO_ADMIN_EMAIL || "admin@gstalent.local",
      name: "Aria Vance",
      role: "admin",
      department: "People & Talent Ops",
      password: process.env.DEMO_ADMIN_PASSWORD || "TalentAdmin!2026",
    },
    {
      id: "usr-editor-01",
      email: "recruiter@gstalent.local",
      name: "Marcus Chen",
      role: "editor",
      department: "Technical Recruiting",
      password: process.env.DEMO_EDITOR_PASSWORD || "Recruiter!2026",
    },
    {
      id: "usr-viewer-01",
      email: "viewer@gstalent.local",
      name: "Elena Rostova",
      role: "viewer",
      department: "Engineering Leadership",
      password: process.env.DEMO_VIEWER_PASSWORD || "ViewerPass!2026",
    },
  ];

  const insertUser = db.prepare(`
    INSERT INTO users (id, email, name, password_hash, role, department, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const u of demoUsers) {
    insertUser.run(u.id, u.email, u.name, hashPassword(u.password), u.role, u.department, now, now);
  }

  const requisitions = [
    {
      id: "req-staff-plat-01",
      code: "REQ-1001",
      title: "Staff Platform Engineer (Distributed Systems)",
      department: "Platform Engineering",
      location: "San Francisco, CA / Remote",
      employment_type: "full_time",
      work_mode: "hybrid",
      status: "open",
      headcount: 2,
      salary_min: 195000,
      salary_max: 245000,
      currency: "USD",
      description:
        "Lead the multi-region control plane architecture, event streaming reliability, and PostgreSQL/Encore service scalability across GUIDESOFT core products.",
      requirements: [
        "7+ years distributed systems in TypeScript, Go, or Rust",
        "Deep PostgreSQL query tuning & event-driven architecture",
        "Production Kubernetes / Terraform observability experience",
      ],
    },
    {
      id: "req-prod-des-02",
      code: "REQ-1002",
      title: "Senior Product Designer — Design Systems",
      department: "Product Design",
      location: "New York, NY",
      employment_type: "full_time",
      work_mode: "hybrid",
      status: "open",
      headcount: 1,
      salary_min: 155000,
      salary_max: 190000,
      currency: "USD",
      description:
        "Own our dual-theme token architecture, accessible enterprise workflow primitives, and high-density data visualization patterns.",
      requirements: [
        "5+ years designing B2B SaaS workflows & design systems",
        "Fluency in WCAG AA contrast, Figma tokens, and React handoff",
        "Portfolio demonstrating complex pipeline or analytics UI",
      ],
    },
    {
      id: "req-ml-eng-03",
      code: "REQ-1003",
      title: "Applied AI Engineer — Evaluation & Guardrails",
      department: "AI Research",
      location: "Remote (US/EU)",
      employment_type: "full_time",
      work_mode: "remote",
      status: "open",
      headcount: 2,
      salary_min: 180000,
      salary_max: 230000,
      currency: "USD",
      description:
        "Build deterministic evaluation harnesses, rubric-calibrated scoring pipelines, and structured extraction workflows.",
      requirements: [
        "4+ years shipping LLM evaluation & retrieval pipelines",
        "Strong TypeScript & Python engineering rigor",
        "Experience with latency/cost telemetry and safety guardrails",
      ],
    },
    {
      id: "req-sec-lead-04",
      code: "REQ-1004",
      title: "Security & Compliance Engineer",
      department: "Security",
      location: "Austin, TX",
      employment_type: "full_time",
      work_mode: "onsite",
      status: "paused",
      headcount: 1,
      salary_min: 165000,
      salary_max: 205000,
      currency: "USD",
      description:
        "Harden cryptographic authentication, HMAC webhook verification, SOC 2 Type II automation, and zero-trust CI/CD pipelines.",
      requirements: [
        "Applied cryptography, OAuth2/JWT, and RBAC hardening",
        "Cloud security posture across AWS & GCP",
      ],
    },
  ];

  const insertReq = db.prepare(`
    INSERT INTO requisitions (
      id, code, title, department, location, employment_type, work_mode, status,
      headcount, salary_min, salary_max, currency, description, requirements_json,
      hiring_manager_id, created_by, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const r of requisitions) {
    insertReq.run(
      r.id,
      r.code,
      r.title,
      r.department,
      r.location,
      r.employment_type,
      r.work_mode,
      r.status,
      r.headcount,
      r.salary_min,
      r.salary_max,
      r.currency,
      r.description,
      JSON.stringify(r.requirements),
      "usr-viewer-01",
      "usr-admin-01",
      now,
      now
    );
  }

  const applications = [
    {
      id: "app-01",
      requisition_id: "req-staff-plat-01",
      candidate_name: "Nadia Kowalski",
      candidate_email: "nadia.kowalski@example.dev",
      candidate_phone: "+1-415-555-0142",
      location: "Seattle, WA",
      source: "linkedin",
      current_stage: "offer",
      skills: ["TypeScript", "PostgreSQL", "Kafka", "Kubernetes"],
      notes: "Strong systems architecture round; compensation alignment in progress.",
      rating_avg: 4.8,
      scorecard_count: 1,
    },
    {
      id: "app-02",
      requisition_id: "req-staff-plat-01",
      candidate_name: "Devon Brooks",
      candidate_email: "devon.brooks@example.dev",
      candidate_phone: "+1-650-555-0199",
      location: "San Francisco, CA",
      source: "referral",
      current_stage: "interview",
      skills: ["Go", "TypeScript", "Distributed SQL", "Terraform"],
      notes: "Referred by principal infra lead. Final panel scheduled.",
      rating_avg: 4.4,
      scorecard_count: 1,
    },
    {
      id: "app-03",
      requisition_id: "req-prod-des-02",
      candidate_name: "Sora Takahashi",
      candidate_email: "sora.takahashi@example.design",
      candidate_phone: "+1-212-555-0181",
      location: "Brooklyn, NY",
      source: "career_portal",
      current_stage: "hired",
      skills: ["Design Systems", "Figma Tokens", "React", "Accessibility"],
      notes: "Accepted offer; start date confirmed for next month.",
      rating_avg: 4.9,
      scorecard_count: 1,
    },
    {
      id: "app-04",
      requisition_id: "req-ml-eng-03",
      candidate_name: "Mateo Silva",
      candidate_email: "mateo.silva@example.ai",
      candidate_phone: "+1-512-555-0164",
      location: "Austin, TX",
      source: "webhook",
      current_stage: "screening",
      skills: ["Python", "TypeScript", "Evals", "RAG"],
      notes: "Ingested via LinkedIn Jobs webhook. Recruiter screen booked.",
      rating_avg: 0,
      scorecard_count: 0,
    },
    {
      id: "app-05",
      requisition_id: "req-ml-eng-03",
      candidate_name: "Priya Nair",
      candidate_email: "priya.nair@example.ai",
      candidate_phone: "+1-408-555-0115",
      location: "San Jose, CA",
      source: "indeed",
      current_stage: "applied",
      skills: ["LLM Guardrails", "PyTorch", "PostgreSQL"],
      notes: "New inbound application awaiting triage.",
      rating_avg: 0,
      scorecard_count: 0,
    },
    {
      id: "app-06",
      requisition_id: "req-prod-des-02",
      candidate_name: "Liam O'Connor",
      candidate_email: "liam.oconnor@example.design",
      candidate_phone: "+1-646-555-0133",
      location: "Boston, MA",
      source: "direct",
      current_stage: "interview",
      skills: ["Design Tokens", "Prototyping", "Tailwind CSS"],
      notes: "Portfolio walkthrough passed with strong visual polish.",
      rating_avg: 4.0,
      scorecard_count: 1,
    },
  ];

  const insertApp = db.prepare(`
    INSERT INTO applications (
      id, requisition_id, candidate_name, candidate_email, candidate_phone, location,
      source, current_stage, status, resume_url, linkedin_url, skills_json, notes,
      rating_avg, scorecard_count, external_id, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, '', ?, ?)
  `);
  for (const a of applications) {
    insertApp.run(
      a.id,
      a.requisition_id,
      a.candidate_name,
      a.candidate_email,
      a.candidate_phone,
      a.location,
      a.source,
      a.current_stage,
      `https://assets.gstalent.local/resumes/${a.id}.pdf`,
      `https://linkedin.com/in/${a.id}`,
      JSON.stringify(a.skills),
      a.notes,
      a.rating_avg,
      a.scorecard_count,
      now,
      now
    );
  }

  const insertScorecard = db.prepare(`
    INSERT INTO scorecards (
      id, application_id, interviewer_id, interviewer_name, interview_round,
      technical_depth, problem_solving, communication, culture_add, role_alignment,
      overall_score, recommendation, strengths, concerns, summary, created_at, updated_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertScorecard.run(
    "sc-01",
    "app-01",
    "usr-editor-01",
    "Marcus Chen",
    "Architecture Deep Dive",
    5,
    5,
    5,
    4,
    5,
    4.8,
    "strong_hire",
    "Designed clean idempotent outbox relay and partitioned PG indexes under pressure.",
    "Minimal exposure to Encore.ts specifically, though TypeScript fundamentals are stellar.",
    "Clear strong hire for Staff Platform Engineer; immediate architecture multiplier.",
    now,
    now
  );
  insertScorecard.run(
    "sc-02",
    "app-02",
    "usr-viewer-01",
    "Elena Rostova",
    "Systems Coding",
    5,
    4,
    4,
    5,
    4,
    4.4,
    "hire",
    "Clean concurrency primitives and strong observability instincts.",
    "Could tighten edge-case failure recovery narration.",
    "Solid hire; recommend moving forward to executive alignment.",
    now,
    now
  );
  insertScorecard.run(
    "sc-03",
    "app-03",
    "usr-admin-01",
    "Aria Vance",
    "Design Systems Critique",
    5,
    5,
    5,
    5,
    4,
    4.8,
    "strong_hire",
    "Exceptional token discipline and accessibility rigor across dark/light themes.",
    "None observed.",
    "Unanimous strong hire; offer extended and accepted.",
    now,
    now
  );
  insertScorecard.run(
    "sc-04",
    "app-06",
    "usr-editor-01",
    "Marcus Chen",
    "Portfolio Review",
    4,
    4,
    4,
    4,
    4,
    4.0,
    "hire",
    "Well-structured component audit and pragmatic developer handoff.",
    "Less experience with multi-tenant RBAC surfaces.",
    "Good candidate; proceed to cross-functional pairing.",
    now,
    now
  );

  const insertTransition = db.prepare(`
    INSERT INTO stage_transitions (id, application_id, from_stage, to_stage, changed_by, changed_by_name, reason, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertTransition.run(
    "tr-01",
    "app-01",
    "interview",
    "offer",
    "usr-editor-01",
    "Marcus Chen",
    "Unanimous panel approval after Architecture Deep Dive",
    now
  );
  insertTransition.run(
    "tr-02",
    "app-03",
    "offer",
    "hired",
    "usr-admin-01",
    "Aria Vance",
    "Signed offer letter received",
    now
  );

  const insertWebhook = db.prepare(`
    INSERT INTO webhook_events (
      id, direction, provider, event_type, idempotency_key, signature_valid,
      status, payload_json, response_json, error_message, created_at
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertWebhook.run(
    "wh-seed-01",
    "inbound",
    "linkedin_jobs",
    "application.created",
    "seed-idem-linkedin-01",
    1,
    "processed",
    JSON.stringify({ requisition_code: "REQ-1003", candidate: { name: "Mateo Silva", email: "mateo.silva@example.ai" } }),
    JSON.stringify({ application_id: "app-04", requisition_id: "req-ml-eng-03" }),
    "",
    now
  );
  insertWebhook.run(
    "wh-seed-02",
    "outbound",
    "internal_relay",
    "application.stage_changed",
    "app-01:offer:seed",
    1,
    "delivered",
    JSON.stringify({ application_id: "app-01", from_stage: "interview", to_stage: "offer" }),
    JSON.stringify({ delivered: true }),
    "",
    now
  );

  db.prepare(`
    INSERT INTO audit_logs (id, actor_id, actor_email, actor_role, action, resource_type, resource_id, metadata_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(),
    "usr-admin-01",
    "admin@gstalent.local",
    "admin",
    "system.seeded",
    "workspace",
    "gs-talent-ats",
    JSON.stringify({ requisitions: requisitions.length, applications: applications.length }),
    now
  );
}
