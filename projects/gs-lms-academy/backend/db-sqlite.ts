import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  generateCertificateCode,
  hashPassword,
  signCertificateFields,
  signWebhookPayload
} from "./shared/security";

export function openSqliteDatabase(dbPath: string): DatabaseSync {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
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
      full_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS courses (
      id TEXT PRIMARY KEY,
      slug TEXT NOT NULL UNIQUE,
      title TEXT NOT NULL,
      subtitle TEXT NOT NULL,
      description TEXT NOT NULL,
      category TEXT NOT NULL,
      difficulty TEXT NOT NULL CHECK (difficulty IN ('beginner', 'intermediate', 'advanced')),
      duration_hours INTEGER NOT NULL,
      passing_score INTEGER NOT NULL DEFAULT 70,
      status TEXT NOT NULL CHECK (status IN ('draft', 'published', 'archived')) DEFAULT 'published',
      instructor_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS modules (
      id TEXT PRIMARY KEY,
      course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      content_markdown TEXT NOT NULL,
      video_url TEXT,
      duration_minutes INTEGER NOT NULL,
      order_index INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS enrollments (
      id TEXT PRIMARY KEY,
      course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      status TEXT NOT NULL CHECK (status IN ('enrolled', 'in_progress', 'completed')) DEFAULT 'enrolled',
      progress_percent INTEGER NOT NULL DEFAULT 0,
      completed_module_ids TEXT NOT NULL DEFAULT '[]',
      enrolled_at TEXT NOT NULL,
      completed_at TEXT,
      updated_at TEXT NOT NULL,
      UNIQUE (course_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS quizzes (
      id TEXT PRIMARY KEY,
      course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      passing_score INTEGER NOT NULL DEFAULT 70,
      time_limit_minutes INTEGER NOT NULL DEFAULT 20,
      questions_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS quiz_attempts (
      id TEXT PRIMARY KEY,
      quiz_id TEXT NOT NULL REFERENCES quizzes(id) ON DELETE CASCADE,
      course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      answers_json TEXT NOT NULL,
      score_percent INTEGER NOT NULL,
      passed INTEGER NOT NULL CHECK (passed IN (0, 1)),
      breakdown_json TEXT NOT NULL,
      submitted_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS certificates (
      id TEXT PRIMARY KEY,
      certificate_code TEXT NOT NULL UNIQUE,
      course_id TEXT NOT NULL REFERENCES courses(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      recipient_name TEXT NOT NULL,
      course_title TEXT NOT NULL,
      score_percent INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('valid', 'revoked')) DEFAULT 'valid',
      qr_payload TEXT NOT NULL,
      signature TEXT NOT NULL,
      revoked_reason TEXT,
      issued_at TEXT NOT NULL,
      revoked_at TEXT,
      UNIQUE (course_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS webhook_endpoints (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      url TEXT NOT NULL,
      secret TEXT NOT NULL,
      events_json TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS webhook_deliveries (
      id TEXT PRIMARY KEY,
      event_id TEXT,
      event_type TEXT NOT NULL,
      direction TEXT NOT NULL CHECK (direction IN ('outbound', 'inbound')),
      endpoint_url TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      signature TEXT NOT NULL,
      status_code INTEGER NOT NULL,
      verified INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS audit_logs (
      id TEXT PRIMARY KEY,
      actor_id TEXT NOT NULL,
      actor_email TEXT NOT NULL,
      action TEXT NOT NULL,
      resource_type TEXT NOT NULL,
      resource_id TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_courses_status_category ON courses(status, category);
    CREATE INDEX IF NOT EXISTS idx_modules_course_order ON modules(course_id, order_index);
    CREATE INDEX IF NOT EXISTS idx_enrollments_user ON enrollments(user_id);
    CREATE INDEX IF NOT EXISTS idx_quizzes_course ON quizzes(course_id);
    CREATE INDEX IF NOT EXISTS idx_quiz_attempts_user_course ON quiz_attempts(user_id, course_id);
    CREATE INDEX IF NOT EXISTS idx_certificates_code ON certificates(certificate_code);
    CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_event ON webhook_deliveries(event_id);
    CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at DESC);
  `);

  return db;
}

export function seedInitialData(db: DatabaseSync): void {
  const countRow = db.prepare("SELECT COUNT(*) as cnt FROM users").get() as { cnt: number };
  if (countRow.cnt > 0) return;

  const now = new Date().toISOString();
  const adminId = "usr-admin-001";
  const editorId = "usr-editor-001";
  const viewerId = "usr-viewer-001";

  const insertUser = db.prepare(
    `INSERT INTO users (id, email, full_name, role, password_hash, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  insertUser.run(adminId, "admin@gs-academy.local", "Dr. Maya Lin (Dean)", "admin", hashPassword("Admin@1234"), now, now);
  insertUser.run(editorId, "editor@gs-academy.local", "Marcus Vance (Lead Instructor)", "editor", hashPassword("Editor@1234"), now, now);
  insertUser.run(viewerId, "learner@gs-academy.local", "Elena Rostova (Engineer)", "viewer", hashPassword("Learner@1234"), now, now);

  const course1Id = "crs-encore-dist";
  const course2Id = "crs-ai-guardrails";
  const course3Id = "crs-zero-trust";

  const insertCourse = db.prepare(
    `INSERT INTO courses (
      id, slug, title, subtitle, description, category, difficulty,
      duration_hours, passing_score, status, instructor_id, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  insertCourse.run(
    course1Id,
    "encore-distributed-systems",
    "Encore.ts Distributed Systems Architecture",
    "Build resilient event-driven microservices with PostgreSQL, Pub/Sub & strict TypeScript contracts",
    "Master service boundaries, transactional outbox patterns, PostgreSQL migrations, idempotent webhook relays, and production observability using Encore.ts.",
    "Full-Stack Systems",
    "intermediate",
    12,
    70,
    "published",
    editorId,
    now,
    now
  );

  insertCourse.run(
    course2Id,
    "ai-engineering-guardrails",
    "Applied AI Engineering & Safety Guardrails",
    "Design deterministic tool-calling pipelines, eval harnesses, and prompt-injection defenses",
    "Learn how to evaluate LLM outputs quantitatively, enforce structured Zod schemas across tool boundaries, and audit autonomous agent behavior.",
    "AI Engineering",
    "advanced",
    16,
    75,
    "published",
    editorId,
    now,
    now
  );

  insertCourse.run(
    course3Id,
    "zero-trust-cloud-security",
    "Zero-Trust Security & Cryptographic Identity",
    "Implement scrypt authentication, HMAC-SHA256 webhooks, RBAC, and tamper-proof credentials",
    "Deep-dive into timing-safe verification, replay window enforcement, key rotation strategies, and cryptographic certificate attestation.",
    "Security & DevSecOps",
    "beginner",
    8,
    70,
    "published",
    adminId,
    now,
    now
  );

  const insertModule = db.prepare(
    `INSERT INTO modules (
      id, course_id, title, summary, content_markdown, video_url, duration_minutes, order_index, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  );

  insertModule.run(
    "mod-encore-1",
    course1Id,
    "1. Service Boundaries & Type-Safe Contracts",
    "Defining isolated Encore services with explicit request/response schemas.",
    "### Service Isolation\n\nEach Encore service owns its database schema and exposes explicit API contracts validated at runtime with Zod.",
    null,
    35,
    1,
    now,
    now
  );
  insertModule.run(
    "mod-encore-2",
    course1Id,
    "2. Pub/Sub Topics & At-Least-Once Delivery",
    "Decoupling certificate issuance and webhook dispatch with durable event streams.",
    "### Event-Driven Architecture\n\nUse `Topic` and `Subscription` to guarantee completion events trigger downstream notifications reliably.",
    null,
    45,
    2,
    now,
    now
  );
  insertModule.run(
    "mod-encore-3",
    course1Id,
    "3. SQL Migrations & Zero-Downtime Indexing",
    "Designing relational constraints, unique indexes, and audit tables in PostgreSQL.",
    "### Relational Integrity\n\nEnforce unique `(course_id, user_id)` constraints to guarantee idempotent enrollment and certificate issuance.",
    null,
    40,
    3,
    now,
    now
  );

  insertModule.run(
    "mod-ai-1",
    course2Id,
    "1. Deterministic Structured Outputs",
    "Enforcing strict JSON schema contracts for production agent workflows.",
    "### Schema Validation\n\nValidate every model response against Zod before mutating application state.",
    null,
    50,
    1,
    now,
    now
  );
  insertModule.run(
    "mod-ai-2",
    course2Id,
    "2. Evaluation Suites & Regression Gates",
    "Building automated scoring rubrics and adversarial prompt test suites.",
    "### Continuous Evals\n\nTrack pass rates and latency across prompt revisions with deterministic assertions.",
    null,
    55,
    2,
    now,
    now
  );

  insertModule.run(
    "mod-sec-1",
    course3Id,
    "1. Timing-Safe Authentication & Scrypt",
    "Why constant-time comparisons prevent side-channel leaks in credential verification.",
    "### Password Storage\n\nAlways salt with 16+ random bytes and compare derived keys with `crypto.timingSafeEqual`.",
    null,
    30,
    1,
    now,
    now
  );
  insertModule.run(
    "mod-sec-2",
    course3Id,
    "2. HMAC-SHA256 Webhook Signatures",
    "Protecting inbound webhooks against forgery and timestamp replay attacks.",
    "### Signed Webhooks\n\nSign `${timestamp}.${rawBody}` and reject payloads outside a 300-second window.",
    null,
    35,
    2,
    now,
    now
  );

  const insertQuiz = db.prepare(
    `INSERT INTO quizzes (
      id, course_id, title, passing_score, time_limit_minutes, questions_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  );

  insertQuiz.run(
    "quiz-encore-final",
    course1Id,
    "Encore.ts Distributed Systems Certification Exam",
    70,
    20,
    JSON.stringify([
      {
        id: "q-enc-1",
        prompt: "Which Encore primitive provides durable at-least-once event delivery between services?",
        options: [
          "In-memory EventEmitter",
          "encore.dev/pubsub Topic & Subscription",
          "Global mutable singleton",
          "Polling setTimeout loop"
        ],
        correctIndex: 1,
        explanation: "Encore Pub/Sub Topics and Subscriptions provide durable, decoupled, at-least-once event delivery.",
        points: 25
      },
      {
        id: "q-enc-2",
        prompt: "How should uniqueness of a student's certificate per course be enforced at the database layer?",
        options: [
          "Client-side state check only",
          "Composite UNIQUE (course_id, user_id) constraint",
          "Sleeping 500ms before insert",
          "Storing certificates in cookies"
        ],
        correctIndex: 1,
        explanation: "A database UNIQUE constraint on (course_id, user_id) prevents duplicate certificates under concurrency.",
        points: 25
      },
      {
        id: "q-enc-3",
        prompt: "What prevents replay attacks on HMAC-SHA256 signed webhooks?",
        options: [
          "Using HTTP GET instead of POST",
          "Checking timestamp tolerance window alongside constant-time signature verification",
          "Base64 encoding the URL",
          "Disabling TLS"
        ],
        correctIndex: 1,
        explanation: "Binding a Unix timestamp into the signed payload and enforcing a freshness window blocks replayed requests.",
        points: 25
      },
      {
        id: "q-enc-4",
        prompt: "Which Node.js function should compare cryptographic HMAC digests?",
        options: [
          "string === string",
          "Array.prototype.every",
          "crypto.timingSafeEqual",
          "JSON.stringify"
        ],
        correctIndex: 2,
        explanation: "crypto.timingSafeEqual executes in constant time, mitigating timing side-channel attacks.",
        points: 25
      }
    ]),
    now,
    now
  );

  insertQuiz.run(
    "quiz-ai-final",
    course2Id,
    "AI Engineering & Guardrails Assessment",
    75,
    25,
    JSON.stringify([
      {
        id: "q-ai-1",
        prompt: "What is the primary role of Zod validation at an AI tool boundary?",
        options: [
          "Skip authentication checks",
          "Guarantee runtime type safety and reject malformed tool arguments",
          "Compress PNG images",
          "Bypass database migrations"
        ],
        correctIndex: 1,
        explanation: "Runtime schema validation ensures external or LLM-generated inputs match strict application invariants.",
        points: 50
      },
      {
        id: "q-ai-2",
        prompt: "Why run deterministic regression evals before deploying prompt changes?",
        options: [
          "To verify structured output compliance and prevent accuracy regressions",
          "To increase token costs intentionally",
          "To disable logging",
          "To remove unit tests"
        ],
        correctIndex: 0,
        explanation: "Deterministic evals catch behavioral regressions before reaching production users.",
        points: 50
      }
    ]),
    now,
    now
  );

  insertQuiz.run(
    "quiz-sec-final",
    course3Id,
    "Zero-Trust Cryptographic Identity Exam",
    70,
    15,
    JSON.stringify([
      {
        id: "q-sec-1",
        prompt: "Which key derivation algorithm is recommended in Node.js stdlib for password hashing?",
        options: ["MD5", "SHA-1", "scrypt with per-user random salt", "ROT13"],
        correctIndex: 2,
        explanation: "scrypt is memory-hard and resists GPU brute-force attacks when paired with a unique random salt.",
        points: 50
      },
      {
        id: "q-sec-2",
        prompt: "What must public self-registration endpoints default to in an RBAC system?",
        options: [
          "Lowest-privilege role (viewer) to prevent privilege escalation",
          "Superuser admin role",
          "Arbitrary client-supplied role without validation",
          "Root OS shell access"
        ],
        correctIndex: 0,
        explanation: "Public registration must default to the lowest-privilege role; only admins can elevate roles.",
        points: 50
      }
    ]),
    now,
    now
  );

  // Seed 1 active enrollment & 1 verified certificate for demo learner
  db.prepare(
    `INSERT INTO enrollments (id, course_id, user_id, status, progress_percent, completed_module_ids, enrolled_at, completed_at, updated_at)
     VALUES (?, ?, ?, 'completed', 100, ?, ?, ?, ?)`
  ).run(
    "enr-demo-001",
    course3Id,
    viewerId,
    JSON.stringify(["mod-sec-1", "mod-sec-2"]),
    now,
    now,
    now
  );

  db.prepare(
    `INSERT INTO enrollments (id, course_id, user_id, status, progress_percent, completed_module_ids, enrolled_at, completed_at, updated_at)
     VALUES (?, ?, ?, 'in_progress', 33, ?, ?, NULL, ?)`
  ).run(
    "enr-demo-002",
    course1Id,
    viewerId,
    JSON.stringify(["mod-encore-1"]),
    now,
    now
  );

  const sampleCertCode = "GS-CERT-2026-DEMO9001";
  const sampleSig = signCertificateFields({
    certificateCode: sampleCertCode,
    courseId: course3Id,
    userId: viewerId,
    scorePercent: 100,
    issuedAt: now
  });

  db.prepare(
    `INSERT INTO certificates (
      id, certificate_code, course_id, user_id, recipient_name, course_title,
      score_percent, status, qr_payload, signature, issued_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'valid', ?, ?, ?)`
  ).run(
    "cert-demo-001",
    sampleCertCode,
    course3Id,
    viewerId,
    "Elena Rostova (Engineer)",
    "Zero-Trust Security & Cryptographic Identity",
    100,
    `/verify?code=${sampleCertCode}`,
    sampleSig,
    now
  );

  db.prepare(
    `INSERT INTO webhook_endpoints (id, name, url, secret, events_json, active, created_at)
     VALUES (?, ?, ?, ?, ?, 1, ?)`
  ).run(
    "wh-ep-001",
    "HRIS Credential Sync Receiver",
    "https://hris.example.local/webhooks/gs-academy",
    "whsec_demo_hris_hmac_secret_2026",
    JSON.stringify(["course.completed", "certificate.issued"]),
    now
  );

  const initialPayload = JSON.stringify({
    eventId: "evt-seed-001",
    eventType: "certificate.issued",
    certificateCode: sampleCertCode,
    userEmail: "learner@gs-academy.local",
    courseSlug: "zero-trust-cloud-security",
    scorePercent: 100
  });
  const initialSigned = signWebhookPayload(initialPayload);
  db.prepare(
    `INSERT INTO webhook_deliveries (
      id, event_id, event_type, direction, endpoint_url, payload_json, signature, status_code, verified, created_at
    ) VALUES (?, ?, ?, 'outbound', ?, ?, ?, 200, 1, ?)`
  ).run(
    crypto.randomUUID(),
    "evt-seed-001",
    "certificate.issued",
    "https://hris.example.local/webhooks/gs-academy",
    initialPayload,
    initialSigned.header,
    now
  );

  db.prepare(
    `INSERT INTO audit_logs (id, actor_id, actor_email, action, resource_type, resource_id, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    adminId,
    "admin@gs-academy.local",
    "certificate.issued",
    "certificate",
    sampleCertCode,
    JSON.stringify({ courseSlug: "zero-trust-cloud-security", scorePercent: 100 }),
    now
  );
}
