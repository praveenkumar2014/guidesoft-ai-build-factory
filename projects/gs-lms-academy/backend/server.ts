import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import QRCode from "qrcode";
import { openSqliteDatabase, seedInitialData } from "./db-sqlite";
import {
  generateCertificateCode,
  getJwtSecret,
  getWebhookSecret,
  hashPassword,
  hasRequiredRole,
  JwtClaims,
  Role,
  signCertificateFields,
  signJwt,
  signWebhookPayload,
  verifyCertificateSignature,
  verifyJwt,
  verifyPassword,
  verifyWebhookSignature
} from "./shared/security";
import {
  CreateCourseSchema,
  CreateEnrollmentSchema,
  CreateModuleSchema,
  CreateWebhookEndpointSchema,
  InboundCompletionWebhookSchema,
  IssueCertificateSchema,
  LoginSchema,
  RegisterSchema,
  RevokeCertificateSchema,
  SubmitQuizSchema,
  UpdateCourseSchema,
  UpdateModuleSchema,
  UpdateUserRoleSchema,
  UpsertQuizSchema
} from "./shared/validation";

export interface AppServerOptions {
  dbPath?: string;
  port?: number;
  seed?: boolean;
  staticDir?: string;
}

export interface RunningServer {
  server: http.Server;
  db: DatabaseSync;
  port: number;
  baseUrl: string;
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

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin"
  });
  res.end(payload);
}

async function readRawBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  const maxBytes = 2 * 1024 * 1024;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > maxBytes) {
      throw new Error("PAYLOAD_TOO_LARGE");
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function parseJsonBody(raw: string): unknown {
  if (!raw.trim()) return {};
  return JSON.parse(raw);
}

function authenticate(req: http.IncomingMessage): JwtClaims | null {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith("Bearer ")) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  return verifyJwt(token, getJwtSecret());
}

async function renderQrSvg(verifyPath: string): Promise<string> {
  const publicBase = process.env.APP_PUBLIC_URL || "http://localhost:4102";
  const target = verifyPath.startsWith("http")
    ? verifyPath
    : `${publicBase.replace(/\/$/, "")}${verifyPath}`;
  return QRCode.toString(target, {
    type: "svg",
    margin: 1,
    width: 168,
    color: { dark: "#0f172a", light: "#ffffff" }
  });
}

function recordAudit(
  db: DatabaseSync,
  actorId: string,
  actorEmail: string,
  action: string,
  resourceType: string,
  resourceId: string,
  details: Record<string, unknown> = {}
): void {
  db.prepare(
    `INSERT INTO audit_logs (id, actor_id, actor_email, action, resource_type, resource_id, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    actorId,
    actorEmail,
    action,
    resourceType,
    resourceId,
    JSON.stringify(details),
    new Date().toISOString()
  );
}

function dispatchSignedWebhookEvent(
  db: DatabaseSync,
  eventType: "course.completed" | "certificate.issued" | "quiz.passed",
  payloadObj: Record<string, unknown>
): void {
  const now = new Date().toISOString();
  const payloadJson = JSON.stringify({
    eventId: crypto.randomUUID(),
    eventType,
    occurredAt: now,
    ...payloadObj
  });

  const endpoints = db
    .prepare("SELECT id, url, secret, events_json FROM webhook_endpoints WHERE active = 1")
    .all() as Array<{ id: string; url: string; secret: string; events_json: string }>;

  if (endpoints.length === 0) {
    const signed = signWebhookPayload(payloadJson, getWebhookSecret());
    db.prepare(
      `INSERT INTO webhook_deliveries (
        id, event_id, event_type, direction, endpoint_url, payload_json, signature, status_code, verified, created_at
      ) VALUES (?, ?, ?, 'outbound', ?, ?, ?, 200, 1, ?)`
    ).run(
      crypto.randomUUID(),
      (JSON.parse(payloadJson) as { eventId: string }).eventId,
      eventType,
      "internal://webhook-bus",
      payloadJson,
      signed.header,
      now
    );
    return;
  }

  for (const ep of endpoints) {
    const subscribedEvents = JSON.parse(ep.events_json) as string[];
    if (!subscribedEvents.includes(eventType)) continue;
    const signed = signWebhookPayload(payloadJson, ep.secret || getWebhookSecret());
    db.prepare(
      `INSERT INTO webhook_deliveries (
        id, event_id, event_type, direction, endpoint_url, payload_json, signature, status_code, verified, created_at
      ) VALUES (?, ?, ?, 'outbound', ?, ?, ?, 202, 1, ?)`
    ).run(
      crypto.randomUUID(),
      (JSON.parse(payloadJson) as { eventId: string }).eventId,
      eventType,
      ep.url,
      payloadJson,
      signed.header,
      now
    );
  }
}

function issueCertificateIdempotent(
  db: DatabaseSync,
  params: {
    courseId: string;
    courseTitle: string;
    userId: string;
    recipientName: string;
    scorePercent: number;
  }
): { certificateCode: string; id: string; issuedAt: string; created: boolean } {
  const existing = db
    .prepare(
      "SELECT id, certificate_code, issued_at FROM certificates WHERE course_id = ? AND user_id = ?"
    )
    .get(params.courseId, params.userId) as
    | { id: string; certificate_code: string; issued_at: string }
    | undefined;

  if (existing) {
    return {
      id: existing.id,
      certificateCode: existing.certificate_code,
      issuedAt: existing.issued_at,
      created: false
    };
  }

  const id = crypto.randomUUID();
  const certificateCode = generateCertificateCode();
  const issuedAt = new Date().toISOString();
  const signature = signCertificateFields({
    certificateCode,
    courseId: params.courseId,
    userId: params.userId,
    scorePercent: params.scorePercent,
    issuedAt
  });

  db.prepare(
    `INSERT INTO certificates (
      id, certificate_code, course_id, user_id, recipient_name, course_title,
      score_percent, status, qr_payload, signature, issued_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, 'valid', ?, ?, ?)`
  ).run(
    id,
    certificateCode,
    params.courseId,
    params.userId,
    params.recipientName,
    params.courseTitle,
    params.scorePercent,
    `/verify?code=${certificateCode}`,
    signature,
    issuedAt
  );

  return { id, certificateCode, issuedAt, created: true };
}

function serveStaticFile(
  staticRoot: string,
  urlPath: string,
  res: http.ServerResponse
): boolean {
  if (!fs.existsSync(staticRoot)) return false;
  const resolvedRoot = path.resolve(staticRoot);
  const cleanPath = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  let candidate = path.resolve(resolvedRoot, cleanPath);

  if (!candidate.startsWith(resolvedRoot + path.sep) && candidate !== resolvedRoot) {
    return false;
  }

  if (!fs.existsSync(candidate) || fs.statSync(candidate).isDirectory()) {
    // SPA client-side route fallback (e.g. /verify?code=...)
    const indexFile = path.join(resolvedRoot, "index.html");
    if (!fs.existsSync(indexFile)) return false;
    candidate = indexFile;
  }

  const ext = path.extname(candidate).toLowerCase();
  const contentType = MIME_TYPES[ext] || "application/octet-stream";
  const content = fs.readFileSync(candidate);
  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": content.length,
    "X-Content-Type-Options": "nosniff"
  });
  res.end(content);
  return true;
}

export async function createAppServer(
  options: AppServerOptions = {}
): Promise<RunningServer> {
  const dbPath =
    options.dbPath ??
    process.env.SQLITE_DB_PATH ??
    path.resolve(process.cwd(), "data/gs_lms_academy.sqlite");
  const db = openSqliteDatabase(dbPath);
  if (options.seed !== false) {
    seedInitialData(db);
  }

  const staticDir =
    options.staticDir ?? path.resolve(process.cwd(), "dist/frontend");

  const server = http.createServer(async (req, res) => {
    // CORS headers for dev/preview
    const corsOrigin = process.env.CORS_ORIGIN || "*";
    res.setHeader("Access-Control-Allow-Origin", corsOrigin);
    res.setHeader(
      "Access-Control-Allow-Methods",
      "GET, POST, PATCH, PUT, DELETE, OPTIONS"
    );
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization, X-GS-Signature"
    );

    if (req.method === "OPTIONS") {
      res.writeHead(204);
      res.end();
      return;
    }

    const method = req.method || "GET";
    const parsedUrl = new URL(req.url || "/", "http://localhost");
    const pathname = parsedUrl.pathname;

    try {
      // Static frontend serving for non-API routes
      if (!pathname.startsWith("/api/")) {
        if (serveStaticFile(staticDir, pathname, res)) return;
        sendJson(res, 404, { error: "Not found" });
        return;
      }

      // 1. Health Check
      if (method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, {
          status: "ok",
          service: "gs-lms-academy",
          name: "GS LMS & Certification Portal",
          storage: dbPath === ":memory:" ? "sqlite-memory" : "sqlite",
          timestamp: new Date().toISOString()
        });
        return;
      }

      // 2. Auth: Register
      if (method === "POST" && pathname === "/api/auth/register") {
        const raw = await readRawBody(req);
        const parsed = RegisterSchema.safeParse(parseJsonBody(raw));
        if (!parsed.success) {
          sendJson(res, 400, {
            error: parsed.error.issues[0]?.message ?? "Invalid registration payload"
          });
          return;
        }
        const email = parsed.data.email.toLowerCase();
        const existing = db
          .prepare("SELECT id FROM users WHERE email = ?")
          .get(email) as { id: string } | undefined;
        if (existing) {
          sendJson(res, 409, { error: "Account with this email already exists" });
          return;
        }
        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        const role: Role = "viewer";
        db.prepare(
          `INSERT INTO users (id, email, full_name, role, password_hash, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id,
          email,
          parsed.data.fullName,
          role,
          hashPassword(parsed.data.password),
          now,
          now
        );

        recordAudit(db, id, email, "auth.register", "user", id, { role });
        const token = signJwt({
          sub: id,
          email,
          fullName: parsed.data.fullName,
          role
        });
        sendJson(res, 201, {
          token,
          user: { id, email, fullName: parsed.data.fullName, role, createdAt: now }
        });
        return;
      }

      // 3. Auth: Login
      if (method === "POST" && pathname === "/api/auth/login") {
        const raw = await readRawBody(req);
        const parsed = LoginSchema.safeParse(parseJsonBody(raw));
        if (!parsed.success) {
          sendJson(res, 400, { error: "Valid email and password are required" });
          return;
        }
        const email = parsed.data.email.toLowerCase();
        const row = db
          .prepare(
            "SELECT id, email, full_name, role, password_hash, created_at FROM users WHERE email = ?"
          )
          .get(email) as
          | {
              id: string;
              email: string;
              full_name: string;
              role: Role;
              password_hash: string;
              created_at: string;
            }
          | undefined;

        if (!row || !verifyPassword(parsed.data.password, row.password_hash)) {
          sendJson(res, 401, { error: "Invalid email or password" });
          return;
        }

        const token = signJwt({
          sub: row.id,
          email: row.email,
          fullName: row.full_name,
          role: row.role
        });
        sendJson(res, 200, {
          token,
          user: {
            id: row.id,
            email: row.email,
            fullName: row.full_name,
            role: row.role,
            createdAt: row.created_at
          }
        });
        return;
      }

      // 4. Public Certificate Verification Lookup (QR landing endpoint)
      const verifyMatch = pathname.match(/^\/api\/certificates\/verify\/([A-Za-z0-9-]+)$/);
      if (method === "GET" && verifyMatch) {
        const code = verifyMatch[1];
        const row = db
          .prepare(
            `SELECT id, certificate_code, course_id, user_id, recipient_name, course_title,
                    score_percent, status, qr_payload, signature, revoked_reason, issued_at, revoked_at
             FROM certificates WHERE certificate_code = ?`
          )
          .get(code) as
          | {
              id: string;
              certificate_code: string;
              course_id: string;
              user_id: string;
              recipient_name: string;
              course_title: string;
              score_percent: number;
              status: "valid" | "revoked";
              qr_payload: string;
              signature: string;
              revoked_reason: string | null;
              issued_at: string;
              revoked_at: string | null;
            }
          | undefined;

        if (!row) {
          sendJson(res, 404, {
            valid: false,
            error: "Certificate verification code not found"
          });
          return;
        }

        const signatureValid = verifyCertificateSignature(
          {
            certificateCode: row.certificate_code,
            courseId: row.course_id,
            userId: row.user_id,
            scorePercent: row.score_percent,
            issuedAt: row.issued_at
          },
          row.signature
        );
        const qrSvg = await renderQrSvg(row.qr_payload);

        sendJson(res, 200, {
          valid: row.status === "valid" && signatureValid,
          status: row.status,
          certificateCode: row.certificate_code,
          recipientName: row.recipient_name,
          courseTitle: row.course_title,
          scorePercent: row.score_percent,
          issuedAt: row.issued_at,
          revokedAt: row.revoked_at,
          revokedReason: row.revoked_reason,
          signatureValid,
          qrPayload: row.qr_payload,
          qrSvg
        });
        return;
      }

      // 5. Public Inbound Completion Webhook (HMAC-SHA256 verified)
      if (method === "POST" && pathname === "/api/webhooks/completion") {
        const raw = await readRawBody(req);
        const sigHeader = req.headers["x-gs-signature"];
        const sigValue = Array.isArray(sigHeader) ? sigHeader[0] : sigHeader;

        const verification = verifyWebhookSignature(
          raw,
          sigValue,
          getWebhookSecret()
        );
        if (!verification.valid) {
          db.prepare(
            `INSERT INTO webhook_deliveries (
              id, event_id, event_type, direction, endpoint_url, payload_json, signature, status_code, verified, created_at
            ) VALUES (?, ?, ?, 'inbound', '/api/webhooks/completion', ?, ?, 401, 0, ?)`
          ).run(
            crypto.randomUUID(),
            null,
            "unknown",
            raw.slice(0, 4000),
            sigValue ?? "",
            new Date().toISOString()
          );
          sendJson(res, 401, {
            error: verification.reason ?? "Invalid webhook signature"
          });
          return;
        }

        const parsed = InboundCompletionWebhookSchema.safeParse(parseJsonBody(raw));
        if (!parsed.success) {
          sendJson(res, 400, {
            error: parsed.error.issues[0]?.message ?? "Invalid webhook payload"
          });
          return;
        }

        const existingEvent = db
          .prepare(
            "SELECT id FROM webhook_deliveries WHERE event_id = ? AND direction = 'inbound' AND verified = 1"
          )
          .get(parsed.data.eventId) as { id: string } | undefined;

        if (existingEvent) {
          sendJson(res, 202, {
            accepted: true,
            idempotentDuplicate: true,
            eventId: parsed.data.eventId
          });
          return;
        }

        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO webhook_deliveries (
            id, event_id, event_type, direction, endpoint_url, payload_json, signature, status_code, verified, created_at
          ) VALUES (?, ?, ?, 'inbound', '/api/webhooks/completion', ?, ?, 202, 1, ?)`
        ).run(
          crypto.randomUUID(),
          parsed.data.eventId,
          parsed.data.eventType,
          raw,
          sigValue ?? "",
          now
        );

        let issuedCertificateCode: string | null = null;
        const user = db
          .prepare("SELECT id, full_name FROM users WHERE email = ?")
          .get(parsed.data.userEmail.toLowerCase()) as
          | { id: string; full_name: string }
          | undefined;
        const course = db
          .prepare("SELECT id, title, passing_score FROM courses WHERE slug = ?")
          .get(parsed.data.courseSlug) as
          | { id: string; title: string; passing_score: number }
          | undefined;

        if (user && course) {
          db.prepare(
            `INSERT INTO enrollments (id, course_id, user_id, status, progress_percent, completed_module_ids, enrolled_at, completed_at, updated_at)
             VALUES (?, ?, ?, 'completed', 100, '[]', ?, ?, ?)
             ON CONFLICT (course_id, user_id) DO UPDATE SET
               status = 'completed', progress_percent = 100, completed_at = excluded.completed_at, updated_at = excluded.updated_at`
          ).run(crypto.randomUUID(), course.id, user.id, now, now, now);

          if (parsed.data.scorePercent >= course.passing_score) {
            const cert = issueCertificateIdempotent(db, {
              courseId: course.id,
              courseTitle: course.title,
              userId: user.id,
              recipientName: user.full_name,
              scorePercent: parsed.data.scorePercent
            });
            issuedCertificateCode = cert.certificateCode;
          }
        }

        recordAudit(
          db,
          "webhook-relay",
          parsed.data.userEmail,
          `webhook.${parsed.data.eventType}`,
          "webhook",
          parsed.data.eventId,
          { courseSlug: parsed.data.courseSlug, issuedCertificateCode }
        );

        sendJson(res, 202, {
          accepted: true,
          eventId: parsed.data.eventId,
          issuedCertificateCode
        });
        return;
      }

      // --- AUTHENTICATED ROUTES BELOW ---
      const auth = authenticate(req);
      if (!auth) {
        sendJson(res, 401, { error: "Authentication required" });
        return;
      }

      // 6. Auth: Me
      if (method === "GET" && pathname === "/api/auth/me") {
        const user = db
          .prepare("SELECT id, email, full_name, role, created_at FROM users WHERE id = ?")
          .get(auth.sub) as
          | { id: string; email: string; full_name: string; role: Role; created_at: string }
          | undefined;
        if (!user) {
          sendJson(res, 404, { error: "User not found" });
          return;
        }
        sendJson(res, 200, {
          user: {
            id: user.id,
            email: user.email,
            fullName: user.full_name,
            role: user.role,
            createdAt: user.created_at
          }
        });
        return;
      }

      // 7. Auth: List Users (admin only)
      if (method === "GET" && pathname === "/api/auth/users") {
        if (!hasRequiredRole(auth.role, ["admin"])) {
          sendJson(res, 403, { error: "Admin role required" });
          return;
        }
        const rows = db
          .prepare("SELECT id, email, full_name, role, created_at FROM users ORDER BY created_at ASC")
          .all() as Array<{
          id: string;
          email: string;
          full_name: string;
          role: Role;
          created_at: string;
        }>;
        sendJson(res, 200, {
          users: rows.map((u) => ({
            id: u.id,
            email: u.email,
            fullName: u.full_name,
            role: u.role,
            createdAt: u.created_at
          }))
        });
        return;
      }

      // 8. Auth: Update User Role (admin only)
      const roleMatch = pathname.match(/^\/api\/auth\/users\/([^/]+)\/role$/);
      if (method === "PATCH" && roleMatch) {
        if (!hasRequiredRole(auth.role, ["admin"])) {
          sendJson(res, 403, { error: "Only administrators may update user roles" });
          return;
        }
        const targetUserId = roleMatch[1];
        const raw = await readRawBody(req);
        const parsed = UpdateUserRoleSchema.safeParse(parseJsonBody(raw));
        if (!parsed.success) {
          sendJson(res, 400, { error: "Valid role (admin|editor|viewer) is required" });
          return;
        }
        const now = new Date().toISOString();
        const result = db
          .prepare("UPDATE users SET role = ?, updated_at = ? WHERE id = ?")
          .run(parsed.data.role, now, targetUserId);
        if (result.changes === 0) {
          sendJson(res, 404, { error: "User not found" });
          return;
        }
        recordAudit(db, auth.sub, auth.email, "user.role_updated", "user", targetUserId, {
          role: parsed.data.role
        });
        const updated = db
          .prepare("SELECT id, email, full_name, role, created_at FROM users WHERE id = ?")
          .get(targetUserId) as {
          id: string;
          email: string;
          full_name: string;
          role: Role;
          created_at: string;
        };
        sendJson(res, 200, {
          user: {
            id: updated.id,
            email: updated.email,
            fullName: updated.full_name,
            role: updated.role,
            createdAt: updated.created_at
          }
        });
        return;
      }

      // 9. Courses: List
      if (method === "GET" && pathname === "/api/courses") {
        const includeDrafts = hasRequiredRole(auth.role, ["admin", "editor"]);
        const category = parsedUrl.searchParams.get("category") || "";
        const difficulty = parsedUrl.searchParams.get("difficulty") || "";
        const status = parsedUrl.searchParams.get("status") || "";
        const q = (parsedUrl.searchParams.get("q") || "").toLowerCase();

        const rows = db
          .prepare(
            `SELECT c.*,
              (SELECT COUNT(*) FROM modules m WHERE m.course_id = c.id) AS module_count,
              (SELECT COUNT(*) FROM quizzes qz WHERE qz.course_id = c.id) AS quiz_count,
              (SELECT COUNT(*) FROM enrollments e WHERE e.course_id = c.id) AS enrollment_count
             FROM courses c
             ORDER BY c.created_at DESC`
          )
          .all() as Array<{
          id: string;
          slug: string;
          title: string;
          subtitle: string;
          description: string;
          category: string;
          difficulty: "beginner" | "intermediate" | "advanced";
          duration_hours: number;
          passing_score: number;
          status: "draft" | "published" | "archived";
          instructor_id: string;
          created_at: string;
          module_count: number;
          quiz_count: number;
          enrollment_count: number;
        }>;

        const filtered = rows
          .filter((r) => (includeDrafts ? true : r.status === "published"))
          .filter((r) => (!category ? true : r.category === category))
          .filter((r) => (!difficulty ? true : r.difficulty === difficulty))
          .filter((r) => (!status ? true : r.status === status))
          .filter((r) =>
            !q
              ? true
              : `${r.title} ${r.subtitle} ${r.category} ${r.description}`
                  .toLowerCase()
                  .includes(q)
          )
          .map((r) => ({
            id: r.id,
            slug: r.slug,
            title: r.title,
            subtitle: r.subtitle,
            description: r.description,
            category: r.category,
            difficulty: r.difficulty,
            durationHours: r.duration_hours,
            passingScore: r.passing_score,
            status: r.status,
            instructorId: r.instructor_id,
            moduleCount: r.module_count,
            quizCount: r.quiz_count,
            enrollmentCount: r.enrollment_count,
            createdAt: r.created_at
          }));

        sendJson(res, 200, { courses: filtered });
        return;
      }

      // 10. Courses: Create
      if (method === "POST" && pathname === "/api/courses") {
        if (!hasRequiredRole(auth.role, ["admin", "editor"])) {
          sendJson(res, 403, { error: "Only admins or editors can create courses" });
          return;
        }
        const raw = await readRawBody(req);
        const parsed = CreateCourseSchema.safeParse(parseJsonBody(raw));
        if (!parsed.success) {
          sendJson(res, 400, {
            error: parsed.error.issues[0]?.message ?? "Invalid course payload"
          });
          return;
        }
        const existing = db
          .prepare("SELECT id FROM courses WHERE slug = ?")
          .get(parsed.data.slug) as { id: string } | undefined;
        if (existing) {
          sendJson(res, 409, { error: "A course with this slug already exists" });
          return;
        }

        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO courses (
            id, slug, title, subtitle, description, category, difficulty,
            duration_hours, passing_score, status, instructor_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id,
          parsed.data.slug,
          parsed.data.title,
          parsed.data.subtitle,
          parsed.data.description,
          parsed.data.category,
          parsed.data.difficulty,
          parsed.data.durationHours,
          parsed.data.passingScore,
          parsed.data.status,
          auth.sub,
          now,
          now
        );

        recordAudit(db, auth.sub, auth.email, "course.created", "course", id, {
          slug: parsed.data.slug
        });

        sendJson(res, 201, {
          course: {
            id,
            slug: parsed.data.slug,
            title: parsed.data.title,
            subtitle: parsed.data.subtitle,
            description: parsed.data.description,
            category: parsed.data.category,
            difficulty: parsed.data.difficulty,
            durationHours: parsed.data.durationHours,
            passingScore: parsed.data.passingScore,
            status: parsed.data.status,
            instructorId: auth.sub,
            createdAt: now
          }
        });
        return;
      }

      // 11. Courses: Detail / Update / Delete
      const courseMatch = pathname.match(/^\/api\/courses\/([^/]+)$/);
      if (courseMatch) {
        const courseId = courseMatch[1];

        if (method === "GET") {
          const course = db
            .prepare("SELECT * FROM courses WHERE id = ?")
            .get(courseId) as
            | {
                id: string;
                slug: string;
                title: string;
                subtitle: string;
                description: string;
                category: string;
                difficulty: string;
                duration_hours: number;
                passing_score: number;
                status: string;
                instructor_id: string;
                created_at: string;
              }
            | undefined;

          if (!course) {
            sendJson(res, 404, { error: "Course not found" });
            return;
          }
          if (course.status !== "published" && !hasRequiredRole(auth.role, ["admin", "editor"])) {
            sendJson(res, 403, { error: "Access denied for unpublished course" });
            return;
          }

          const modules = db
            .prepare(
              "SELECT * FROM modules WHERE course_id = ? ORDER BY order_index ASC, created_at ASC"
            )
            .all(courseId) as Array<{
            id: string;
            course_id: string;
            title: string;
            summary: string;
            content_markdown: string;
            video_url: string | null;
            duration_minutes: number;
            order_index: number;
          }>;

          const quizzes = db
            .prepare("SELECT * FROM quizzes WHERE course_id = ? ORDER BY created_at DESC")
            .all(courseId) as Array<{
            id: string;
            course_id: string;
            title: string;
            passing_score: number;
            time_limit_minutes: number;
            questions_json: string;
          }>;

          const showAnswers = hasRequiredRole(auth.role, ["admin", "editor"]);
          sendJson(res, 200, {
            course: {
              id: course.id,
              slug: course.slug,
              title: course.title,
              subtitle: course.subtitle,
              description: course.description,
              category: course.category,
              difficulty: course.difficulty,
              durationHours: course.duration_hours,
              passingScore: course.passing_score,
              status: course.status,
              instructorId: course.instructor_id,
              createdAt: course.created_at
            },
            modules: modules.map((m) => ({
              id: m.id,
              courseId: m.course_id,
              title: m.title,
              summary: m.summary,
              contentMarkdown: m.content_markdown,
              videoUrl: m.video_url,
              durationMinutes: m.duration_minutes,
              orderIndex: m.order_index
            })),
            quizzes: quizzes.map((qz) => {
              const rawQuestions = JSON.parse(qz.questions_json) as Array<{
                id: string;
                prompt: string;
                options: string[];
                correctIndex: number;
                explanation: string;
                points: number;
              }>;
              return {
                id: qz.id,
                courseId: qz.course_id,
                title: qz.title,
                passingScore: qz.passing_score,
                timeLimitMinutes: qz.time_limit_minutes,
                questions: rawQuestions.map((q) =>
                  showAnswers
                    ? q
                    : { id: q.id, prompt: q.prompt, options: q.options, points: q.points }
                )
              };
            })
          });
          return;
        }

        if (method === "PATCH") {
          if (!hasRequiredRole(auth.role, ["admin", "editor"])) {
            sendJson(res, 403, { error: "Only admins or editors can update courses" });
            return;
          }
          const raw = await readRawBody(req);
          const parsed = UpdateCourseSchema.safeParse(parseJsonBody(raw));
          if (!parsed.success) {
            sendJson(res, 400, {
              error: parsed.error.issues[0]?.message ?? "Invalid course update"
            });
            return;
          }
          const existing = db
            .prepare("SELECT * FROM courses WHERE id = ?")
            .get(courseId) as
            | {
                id: string;
                slug: string;
                title: string;
                subtitle: string;
                description: string;
                category: string;
                difficulty: string;
                duration_hours: number;
                passing_score: number;
                status: string;
              }
            | undefined;
          if (!existing) {
            sendJson(res, 404, { error: "Course not found" });
            return;
          }
          const now = new Date().toISOString();
          db.prepare(
            `UPDATE courses SET
              slug = ?, title = ?, subtitle = ?, description = ?, category = ?,
              difficulty = ?, duration_hours = ?, passing_score = ?, status = ?, updated_at = ?
             WHERE id = ?`
          ).run(
            parsed.data.slug ?? existing.slug,
            parsed.data.title ?? existing.title,
            parsed.data.subtitle ?? existing.subtitle,
            parsed.data.description ?? existing.description,
            parsed.data.category ?? existing.category,
            parsed.data.difficulty ?? existing.difficulty,
            parsed.data.durationHours ?? existing.duration_hours,
            parsed.data.passingScore ?? existing.passing_score,
            parsed.data.status ?? existing.status,
            now,
            courseId
          );
          recordAudit(db, auth.sub, auth.email, "course.updated", "course", courseId);
          sendJson(res, 200, { ok: true, id: courseId });
          return;
        }

        if (method === "DELETE") {
          if (!hasRequiredRole(auth.role, ["admin"])) {
            sendJson(res, 403, { error: "Only administrators can delete courses" });
            return;
          }
          const result = db.prepare("DELETE FROM courses WHERE id = ?").run(courseId);
          if (result.changes === 0) {
            sendJson(res, 404, { error: "Course not found" });
            return;
          }
          recordAudit(db, auth.sub, auth.email, "course.deleted", "course", courseId);
          sendJson(res, 200, { deleted: true });
          return;
        }
      }

      // 12. Modules: Add to Course
      const addModMatch = pathname.match(/^\/api\/courses\/([^/]+)\/modules$/);
      if (method === "POST" && addModMatch) {
        if (!hasRequiredRole(auth.role, ["admin", "editor"])) {
          sendJson(res, 403, { error: "Only admins or editors can create modules" });
          return;
        }
        const courseId = addModMatch[1];
        const course = db
          .prepare("SELECT id FROM courses WHERE id = ?")
          .get(courseId) as { id: string } | undefined;
        if (!course) {
          sendJson(res, 404, { error: "Course not found" });
          return;
        }
        const raw = await readRawBody(req);
        const parsed = CreateModuleSchema.safeParse(parseJsonBody(raw));
        if (!parsed.success) {
          sendJson(res, 400, {
            error: parsed.error.issues[0]?.message ?? "Invalid module payload"
          });
          return;
        }
        const countRow = db
          .prepare("SELECT COUNT(*) as cnt FROM modules WHERE course_id = ?")
          .get(courseId) as { cnt: number };
        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        const orderIndex = parsed.data.orderIndex ?? countRow.cnt + 1;
        const videoUrl = parsed.data.videoUrl || null;
        db.prepare(
          `INSERT INTO modules (
            id, course_id, title, summary, content_markdown, video_url, duration_minutes, order_index, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          id,
          courseId,
          parsed.data.title,
          parsed.data.summary,
          parsed.data.contentMarkdown,
          videoUrl,
          parsed.data.durationMinutes,
          orderIndex,
          now,
          now
        );
        sendJson(res, 201, {
          module: {
            id,
            courseId,
            title: parsed.data.title,
            summary: parsed.data.summary,
            contentMarkdown: parsed.data.contentMarkdown,
            videoUrl,
            durationMinutes: parsed.data.durationMinutes,
            orderIndex
          }
        });
        return;
      }

      // 13. Modules: Update / Delete
      const modMatch = pathname.match(/^\/api\/modules\/([^/]+)$/);
      if (modMatch) {
        const modId = modMatch[1];
        if (method === "PATCH") {
          if (!hasRequiredRole(auth.role, ["admin", "editor"])) {
            sendJson(res, 403, { error: "Only admins or editors can update modules" });
            return;
          }
          const raw = await readRawBody(req);
          const parsed = UpdateModuleSchema.safeParse(parseJsonBody(raw));
          if (!parsed.success) {
            sendJson(res, 400, { error: "Invalid module update payload" });
            return;
          }
          const existing = db
            .prepare("SELECT * FROM modules WHERE id = ?")
            .get(modId) as
            | {
                title: string;
                summary: string;
                content_markdown: string;
                video_url: string | null;
                duration_minutes: number;
                order_index: number;
              }
            | undefined;
          if (!existing) {
            sendJson(res, 404, { error: "Module not found" });
            return;
          }
          const now = new Date().toISOString();
          db.prepare(
            `UPDATE modules SET title = ?, summary = ?, content_markdown = ?, video_url = ?, duration_minutes = ?, order_index = ?, updated_at = ?
             WHERE id = ?`
          ).run(
            parsed.data.title ?? existing.title,
            parsed.data.summary ?? existing.summary,
            parsed.data.contentMarkdown ?? existing.content_markdown,
            parsed.data.videoUrl !== undefined ? parsed.data.videoUrl || null : existing.video_url,
            parsed.data.durationMinutes ?? existing.duration_minutes,
            parsed.data.orderIndex ?? existing.order_index,
            now,
            modId
          );
          sendJson(res, 200, { ok: true });
          return;
        }

        if (method === "DELETE") {
          if (!hasRequiredRole(auth.role, ["admin", "editor"])) {
            sendJson(res, 403, { error: "Only admins or editors can delete modules" });
            return;
          }
          const result = db.prepare("DELETE FROM modules WHERE id = ?").run(modId);
          if (result.changes === 0) {
            sendJson(res, 404, { error: "Module not found" });
            return;
          }
          sendJson(res, 200, { deleted: true });
          return;
        }
      }

      // 14. Enrollments: List & Create
      if (method === "GET" && pathname === "/api/enrollments") {
        const showAll =
          parsedUrl.searchParams.get("scope") === "all" &&
          hasRequiredRole(auth.role, ["admin", "editor"]);
        const sql = showAll
          ? `SELECT e.*, c.title AS course_title, c.slug AS course_slug, u.full_name AS student_name, u.email AS student_email,
                    (SELECT COUNT(*) FROM modules m WHERE m.course_id = e.course_id) AS total_modules
             FROM enrollments e
             JOIN courses c ON c.id = e.course_id
             JOIN users u ON u.id = e.user_id
             ORDER BY e.updated_at DESC`
          : `SELECT e.*, c.title AS course_title, c.slug AS course_slug, u.full_name AS student_name, u.email AS student_email,
                    (SELECT COUNT(*) FROM modules m WHERE m.course_id = e.course_id) AS total_modules
             FROM enrollments e
             JOIN courses c ON c.id = e.course_id
             JOIN users u ON u.id = e.user_id
             WHERE e.user_id = ?
             ORDER BY e.updated_at DESC`;

        const rows = (
          showAll ? db.prepare(sql).all() : db.prepare(sql).all(auth.sub)
        ) as Array<{
          id: string;
          course_id: string;
          user_id: string;
          status: string;
          progress_percent: number;
          completed_module_ids: string;
          enrolled_at: string;
          completed_at: string | null;
          course_title: string;
          course_slug: string;
          student_name: string;
          student_email: string;
          total_modules: number;
        }>;

        sendJson(res, 200, {
          enrollments: rows.map((r) => ({
            id: r.id,
            courseId: r.course_id,
            courseTitle: r.course_title,
            courseSlug: r.course_slug,
            userId: r.user_id,
            studentName: r.student_name,
            studentEmail: r.student_email,
            status: r.status,
            progressPercent: r.progress_percent,
            completedModuleIds: JSON.parse(r.completed_module_ids) as string[],
            totalModules: r.total_modules,
            enrolledAt: r.enrolled_at,
            completedAt: r.completed_at
          }))
        });
        return;
      }

      if (method === "POST" && pathname === "/api/enrollments") {
        const raw = await readRawBody(req);
        const parsed = CreateEnrollmentSchema.safeParse(parseJsonBody(raw));
        if (!parsed.success) {
          sendJson(res, 400, { error: "Valid courseId is required" });
          return;
        }
        const targetUserId =
          parsed.data.userId && hasRequiredRole(auth.role, ["admin"])
            ? parsed.data.userId
            : auth.sub;

        const course = db
          .prepare("SELECT id, status FROM courses WHERE id = ?")
          .get(parsed.data.courseId) as { id: string; status: string } | undefined;
        if (!course) {
          sendJson(res, 404, { error: "Course not found" });
          return;
        }

        const existing = db
          .prepare("SELECT id, status, progress_percent FROM enrollments WHERE course_id = ? AND user_id = ?")
          .get(parsed.data.courseId, targetUserId) as
          | { id: string; status: string; progress_percent: number }
          | undefined;
        if (existing) {
          sendJson(res, 200, {
            enrollment: {
              id: existing.id,
              courseId: parsed.data.courseId,
              userId: targetUserId,
              status: existing.status,
              progressPercent: existing.progress_percent
            }
          });
          return;
        }

        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO enrollments (id, course_id, user_id, status, progress_percent, completed_module_ids, enrolled_at, updated_at)
           VALUES (?, ?, ?, 'enrolled', 0, '[]', ?, ?)`
        ).run(id, parsed.data.courseId, targetUserId, now, now);

        recordAudit(db, auth.sub, auth.email, "enrollment.created", "enrollment", id, {
          courseId: parsed.data.courseId,
          targetUserId
        });

        sendJson(res, 201, {
          enrollment: {
            id,
            courseId: parsed.data.courseId,
            userId: targetUserId,
            status: "enrolled",
            progressPercent: 0,
            completedModuleIds: [],
            enrolledAt: now
          }
        });
        return;
      }

      // 15. Enrollments: Complete Module
      const modCompleteMatch = pathname.match(
        /^\/api\/enrollments\/([^/]+)\/modules\/([^/]+)\/complete$/
      );
      if (method === "POST" && modCompleteMatch) {
        const [, enrollmentId, moduleId] = modCompleteMatch;
        const enrollment = db
          .prepare("SELECT * FROM enrollments WHERE id = ?")
          .get(enrollmentId) as
          | {
              id: string;
              course_id: string;
              user_id: string;
              completed_module_ids: string;
            }
          | undefined;
        if (!enrollment) {
          sendJson(res, 404, { error: "Enrollment not found" });
          return;
        }
        if (enrollment.user_id !== auth.sub && !hasRequiredRole(auth.role, ["admin"])) {
          sendJson(res, 403, { error: "Cannot update another learner's enrollment" });
          return;
        }

        const mod = db
          .prepare("SELECT id FROM modules WHERE id = ? AND course_id = ?")
          .get(moduleId, enrollment.course_id) as { id: string } | undefined;
        if (!mod) {
          sendJson(res, 404, { error: "Module not found in this course" });
          return;
        }

        const completedIds = new Set<string>(
          JSON.parse(enrollment.completed_module_ids) as string[]
        );
        completedIds.add(moduleId);

        const totalRow = db
          .prepare("SELECT COUNT(*) as cnt FROM modules WHERE course_id = ?")
          .get(enrollment.course_id) as { cnt: number };
        const totalModules = Math.max(totalRow.cnt, 1);
        const progressPercent = Math.min(
          100,
          Math.round((completedIds.size / totalModules) * 100)
        );
        const nextStatus = progressPercent >= 100 ? "completed" : "in_progress";
        const now = new Date().toISOString();

        db.prepare(
          `UPDATE enrollments
           SET completed_module_ids = ?, progress_percent = ?, status = ?,
               completed_at = CASE WHEN ? = 'completed' THEN COALESCE(completed_at, ?) ELSE completed_at END,
               updated_at = ?
           WHERE id = ?`
        ).run(
          JSON.stringify([...completedIds]),
          progressPercent,
          nextStatus,
          nextStatus,
          now,
          now,
          enrollmentId
        );

        sendJson(res, 200, {
          enrollmentId,
          completedModuleIds: [...completedIds],
          progressPercent,
          status: nextStatus
        });
        return;
      }

      // 16. Quizzes: Upsert / List for Course
      const courseQuizMatch = pathname.match(/^\/api\/courses\/([^/]+)\/quizzes$/);
      if (courseQuizMatch) {
        const courseId = courseQuizMatch[1];
        if (method === "GET") {
          const quizzes = db
            .prepare("SELECT * FROM quizzes WHERE course_id = ? ORDER BY created_at DESC")
            .all(courseId) as Array<{
            id: string;
            course_id: string;
            title: string;
            passing_score: number;
            time_limit_minutes: number;
            questions_json: string;
          }>;
          const showAnswers = hasRequiredRole(auth.role, ["admin", "editor"]);
          sendJson(res, 200, {
            quizzes: quizzes.map((qz) => {
              const qs = JSON.parse(qz.questions_json) as Array<{
                id: string;
                prompt: string;
                options: string[];
                correctIndex: number;
                explanation: string;
                points: number;
              }>;
              return {
                id: qz.id,
                courseId: qz.course_id,
                title: qz.title,
                passingScore: qz.passing_score,
                timeLimitMinutes: qz.time_limit_minutes,
                questions: qs.map((q) =>
                  showAnswers
                    ? q
                    : { id: q.id, prompt: q.prompt, options: q.options, points: q.points }
                )
              };
            })
          });
          return;
        }

        if (method === "POST") {
          if (!hasRequiredRole(auth.role, ["admin", "editor"])) {
            sendJson(res, 403, { error: "Only admins or editors can create quizzes" });
            return;
          }
          const course = db
            .prepare("SELECT id FROM courses WHERE id = ?")
            .get(courseId) as { id: string } | undefined;
          if (!course) {
            sendJson(res, 404, { error: "Course not found" });
            return;
          }
          const raw = await readRawBody(req);
          const parsed = UpsertQuizSchema.safeParse(parseJsonBody(raw));
          if (!parsed.success) {
            sendJson(res, 400, {
              error: parsed.error.issues[0]?.message ?? "Invalid quiz payload"
            });
            return;
          }
          const id = crypto.randomUUID();
          const now = new Date().toISOString();
          const normalized = parsed.data.questions.map((q, idx) => ({
            ...q,
            id: q.id ?? `q-${idx + 1}`
          }));

          db.prepare(
            `INSERT INTO quizzes (id, course_id, title, passing_score, time_limit_minutes, questions_json, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            id,
            courseId,
            parsed.data.title,
            parsed.data.passingScore,
            parsed.data.timeLimitMinutes,
            JSON.stringify(normalized),
            now,
            now
          );

          recordAudit(db, auth.sub, auth.email, "quiz.created", "quiz", id, {
            courseId,
            questionCount: normalized.length
          });
          sendJson(res, 201, {
            quiz: {
              id,
              courseId,
              title: parsed.data.title,
              passingScore: parsed.data.passingScore,
              timeLimitMinutes: parsed.data.timeLimitMinutes,
              questions: normalized
            }
          });
          return;
        }
      }

      // 17. Quizzes: Submit & Auto-Grade
      const submitQuizMatch = pathname.match(/^\/api\/quizzes\/([^/]+)\/submit$/);
      if (method === "POST" && submitQuizMatch) {
        const quizId = submitQuizMatch[1];
        const quiz = db
          .prepare("SELECT * FROM quizzes WHERE id = ?")
          .get(quizId) as
          | {
              id: string;
              course_id: string;
              title: string;
              passing_score: number;
              questions_json: string;
            }
          | undefined;
        if (!quiz) {
          sendJson(res, 404, { error: "Quiz not found" });
          return;
        }

        const raw = await readRawBody(req);
        const parsed = SubmitQuizSchema.safeParse(parseJsonBody(raw));
        if (!parsed.success) {
          sendJson(res, 400, { error: "answers array is required" });
          return;
        }

        const questions = JSON.parse(quiz.questions_json) as Array<{
          id: string;
          prompt: string;
          correctIndex: number;
          explanation: string;
          points?: number;
        }>;

        if (parsed.data.answers.length !== questions.length) {
          sendJson(res, 400, {
            error: `Expected ${questions.length} answers, received ${parsed.data.answers.length}`
          });
          return;
        }

        let earned = 0;
        let total = 0;
        const breakdown = questions.map((q, idx) => {
          const points = q.points ?? 10;
          total += points;
          const selectedIndex = parsed.data.answers[idx];
          const correct = selectedIndex === q.correctIndex;
          if (correct) earned += points;
          return {
            questionId: q.id,
            prompt: q.prompt,
            selectedIndex,
            correctIndex: q.correctIndex,
            correct,
            explanation: q.explanation
          };
        });

        const scorePercent = total > 0 ? Math.round((earned / total) * 100) : 0;
        const passed = scorePercent >= quiz.passing_score;
        const attemptId = crypto.randomUUID();
        const now = new Date().toISOString();

        db.prepare(
          `INSERT INTO quiz_attempts (id, quiz_id, course_id, user_id, answers_json, score_percent, passed, breakdown_json, submitted_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
        ).run(
          attemptId,
          quiz.id,
          quiz.course_id,
          auth.sub,
          JSON.stringify(parsed.data.answers),
          scorePercent,
          passed ? 1 : 0,
          JSON.stringify(breakdown),
          now
        );

        let certificate:
          | {
              certificateCode: string;
              qrPayload: string;
              qrSvg: string;
              issuedAt: string;
            }
          | undefined;

        if (passed) {
          const course = db
            .prepare("SELECT id, slug, title FROM courses WHERE id = ?")
            .get(quiz.course_id) as { id: string; slug: string; title: string } | undefined;

          if (course) {
            db.prepare(
              `INSERT INTO enrollments (id, course_id, user_id, status, progress_percent, completed_module_ids, enrolled_at, completed_at, updated_at)
               VALUES (?, ?, ?, 'completed', 100, '[]', ?, ?, ?)
               ON CONFLICT (course_id, user_id) DO UPDATE SET
                 status = 'completed', progress_percent = 100, completed_at = COALESCE(completed_at, excluded.completed_at), updated_at = excluded.updated_at`
            ).run(crypto.randomUUID(), course.id, auth.sub, now, now, now);

            const cert = issueCertificateIdempotent(db, {
              courseId: course.id,
              courseTitle: course.title,
              userId: auth.sub,
              recipientName: auth.fullName,
              scorePercent
            });

            const qrPayload = `/verify?code=${cert.certificateCode}`;
            const qrSvg = await renderQrSvg(qrPayload);
            certificate = {
              certificateCode: cert.certificateCode,
              qrPayload,
              qrSvg,
              issuedAt: cert.issuedAt
            };

            dispatchSignedWebhookEvent(db, "course.completed", {
              userId: auth.sub,
              userEmail: auth.email,
              courseId: course.id,
              courseSlug: course.slug,
              courseTitle: course.title,
              scorePercent,
              certificateCode: cert.certificateCode
            });

            recordAudit(db, auth.sub, auth.email, "quiz.passed", "quiz", quiz.id, {
              courseSlug: course.slug,
              scorePercent,
              certificateCode: cert.certificateCode
            });
          }
        }

        sendJson(res, 200, {
          attempt: {
            id: attemptId,
            quizId: quiz.id,
            courseId: quiz.course_id,
            scorePercent,
            passingScore: quiz.passing_score,
            passed,
            breakdown,
            submittedAt: now
          },
          certificate
        });
        return;
      }

      // 18. Quiz Attempts History
      if (method === "GET" && pathname === "/api/quiz-attempts") {
        const showAll =
          parsedUrl.searchParams.get("scope") === "all" &&
          hasRequiredRole(auth.role, ["admin", "editor"]);
        const sql = showAll
          ? `SELECT qa.*, qz.title AS quiz_title, c.title AS course_title, u.email AS student_email
             FROM quiz_attempts qa
             JOIN quizzes qz ON qz.id = qa.quiz_id
             JOIN courses c ON c.id = qa.course_id
             JOIN users u ON u.id = qa.user_id
             ORDER BY qa.submitted_at DESC`
          : `SELECT qa.*, qz.title AS quiz_title, c.title AS course_title, u.email AS student_email
             FROM quiz_attempts qa
             JOIN quizzes qz ON qz.id = qa.quiz_id
             JOIN courses c ON c.id = qa.course_id
             JOIN users u ON u.id = qa.user_id
             WHERE qa.user_id = ?
             ORDER BY qa.submitted_at DESC`;
        const rows = (
          showAll ? db.prepare(sql).all() : db.prepare(sql).all(auth.sub)
        ) as Array<{
          id: string;
          quiz_id: string;
          course_id: string;
          quiz_title: string;
          course_title: string;
          student_email: string;
          score_percent: number;
          passed: number;
          submitted_at: string;
        }>;
        sendJson(res, 200, {
          attempts: rows.map((r) => ({
            id: r.id,
            quizId: r.quiz_id,
            courseId: r.course_id,
            quizTitle: r.quiz_title,
            courseTitle: r.course_title,
            studentEmail: r.student_email,
            scorePercent: r.score_percent,
            passed: r.passed === 1,
            submittedAt: r.submitted_at
          }))
        });
        return;
      }

      // 19. Certificates: List
      if (method === "GET" && pathname === "/api/certificates") {
        const showAll = hasRequiredRole(auth.role, ["admin", "editor"]);
        const rows = (
          showAll
            ? db
                .prepare("SELECT * FROM certificates ORDER BY issued_at DESC")
                .all()
            : db
                .prepare("SELECT * FROM certificates WHERE user_id = ? ORDER BY issued_at DESC")
                .all(auth.sub)
        ) as Array<{
          id: string;
          certificate_code: string;
          course_id: string;
          user_id: string;
          recipient_name: string;
          course_title: string;
          score_percent: number;
          status: "valid" | "revoked";
          qr_payload: string;
          signature: string;
          issued_at: string;
          revoked_at: string | null;
          revoked_reason: string | null;
        }>;

        const certificates = await Promise.all(
          rows.map(async (r) => ({
            id: r.id,
            certificateCode: r.certificate_code,
            courseId: r.course_id,
            userId: r.user_id,
            recipientName: r.recipient_name,
            courseTitle: r.course_title,
            scorePercent: r.score_percent,
            status: r.status,
            qrPayload: r.qr_payload,
            qrSvg: await renderQrSvg(r.qr_payload),
            signatureValid: verifyCertificateSignature(
              {
                certificateCode: r.certificate_code,
                courseId: r.course_id,
                userId: r.user_id,
                scorePercent: r.score_percent,
                issuedAt: r.issued_at
              },
              r.signature
            ),
            issuedAt: r.issued_at,
            revokedAt: r.revoked_at,
            revokedReason: r.revoked_reason
          }))
        );

        sendJson(res, 200, { certificates });
        return;
      }

      // 20. Certificates: Manual Issue (admin/editor)
      if (method === "POST" && pathname === "/api/certificates/issue") {
        if (!hasRequiredRole(auth.role, ["admin", "editor"])) {
          sendJson(res, 403, { error: "Only admins or editors can issue certificates" });
          return;
        }
        const raw = await readRawBody(req);
        const parsed = IssueCertificateSchema.safeParse(parseJsonBody(raw));
        if (!parsed.success) {
          sendJson(res, 400, { error: "Invalid certificate issuance payload" });
          return;
        }

        const user = db
          .prepare("SELECT id, email, full_name FROM users WHERE id = ?")
          .get(parsed.data.userId) as { id: string; email: string; full_name: string } | undefined;
        const course = db
          .prepare("SELECT id, slug, title FROM courses WHERE id = ?")
          .get(parsed.data.courseId) as { id: string; slug: string; title: string } | undefined;
        if (!user || !course) {
          sendJson(res, 404, { error: "User or course not found" });
          return;
        }

        const cert = issueCertificateIdempotent(db, {
          courseId: course.id,
          courseTitle: course.title,
          userId: user.id,
          recipientName: user.full_name,
          scorePercent: parsed.data.scorePercent
        });
        const qrPayload = `/verify?code=${cert.certificateCode}`;
        const qrSvg = await renderQrSvg(qrPayload);

        if (cert.created) {
          dispatchSignedWebhookEvent(db, "certificate.issued", {
            certificateCode: cert.certificateCode,
            userId: user.id,
            userEmail: user.email,
            courseSlug: course.slug,
            courseTitle: course.title,
            scorePercent: parsed.data.scorePercent
          });
          recordAudit(db, auth.sub, auth.email, "certificate.issued", "certificate", cert.certificateCode, {
            recipientEmail: user.email,
            courseSlug: course.slug
          });
        }

        sendJson(res, cert.created ? 201 : 200, {
          certificate: {
            id: cert.id,
            certificateCode: cert.certificateCode,
            courseId: course.id,
            userId: user.id,
            recipientName: user.full_name,
            courseTitle: course.title,
            scorePercent: parsed.data.scorePercent,
            status: "valid",
            qrPayload,
            qrSvg,
            issuedAt: cert.issuedAt
          }
        });
        return;
      }

      // 21. Certificates: Revoke (admin only)
      const revokeMatch = pathname.match(/^\/api\/certificates\/([^/]+)\/revoke$/);
      if (method === "POST" && revokeMatch) {
        if (!hasRequiredRole(auth.role, ["admin"])) {
          sendJson(res, 403, { error: "Only administrators can revoke certificates" });
          return;
        }
        const certId = revokeMatch[1];
        const raw = await readRawBody(req);
        const parsed = RevokeCertificateSchema.safeParse(parseJsonBody(raw));
        const reason = parsed.success ? parsed.data.reason ?? "Administrative revocation" : "Administrative revocation";
        const now = new Date().toISOString();
        const result = db
          .prepare(
            "UPDATE certificates SET status = 'revoked', revoked_reason = ?, revoked_at = ? WHERE id = ?"
          )
          .run(reason, now, certId);
        if (result.changes === 0) {
          sendJson(res, 404, { error: "Certificate not found" });
          return;
        }
        recordAudit(db, auth.sub, auth.email, "certificate.revoked", "certificate", certId, { reason });
        sendJson(res, 200, { ok: true, status: "revoked" });
        return;
      }

      // 22. Webhooks: Endpoints & Deliveries & Test Dispatch
      if (method === "GET" && pathname === "/api/webhooks/endpoints") {
        if (!hasRequiredRole(auth.role, ["admin", "editor"])) {
          sendJson(res, 403, { error: "Admin or editor role required" });
          return;
        }
        const rows = db
          .prepare("SELECT id, name, url, secret, events_json, active, created_at FROM webhook_endpoints ORDER BY created_at DESC")
          .all() as Array<{
          id: string;
          name: string;
          url: string;
          secret: string;
          events_json: string;
          active: number;
          created_at: string;
        }>;
        sendJson(res, 200, {
          endpoints: rows.map((r) => ({
            id: r.id,
            name: r.name,
            url: r.url,
            secretMasked: `${r.secret.slice(0, 6)}••••${r.secret.slice(-4)}`,
            events: JSON.parse(r.events_json) as string[],
            active: r.active === 1,
            createdAt: r.created_at
          }))
        });
        return;
      }

      if (method === "POST" && pathname === "/api/webhooks/endpoints") {
        if (!hasRequiredRole(auth.role, ["admin"])) {
          sendJson(res, 403, { error: "Only administrators can register webhook endpoints" });
          return;
        }
        const raw = await readRawBody(req);
        const parsed = CreateWebhookEndpointSchema.safeParse(parseJsonBody(raw));
        if (!parsed.success) {
          sendJson(res, 400, {
            error: parsed.error.issues[0]?.message ?? "Invalid webhook endpoint"
          });
          return;
        }
        const id = crypto.randomUUID();
        const secret = parsed.data.secret ?? `whsec_${crypto.randomBytes(16).toString("hex")}`;
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO webhook_endpoints (id, name, url, secret, events_json, active, created_at)
           VALUES (?, ?, ?, ?, ?, 1, ?)`
        ).run(
          id,
          parsed.data.name,
          parsed.data.url,
          secret,
          JSON.stringify(parsed.data.events),
          now
        );
        recordAudit(db, auth.sub, auth.email, "webhook.endpoint_created", "webhook_endpoint", id, {
          url: parsed.data.url
        });
        sendJson(res, 201, {
          endpoint: {
            id,
            name: parsed.data.name,
            url: parsed.data.url,
            secretMasked: `${secret.slice(0, 6)}••••${secret.slice(-4)}`,
            events: parsed.data.events,
            active: true,
            createdAt: now
          }
        });
        return;
      }

      if (method === "GET" && pathname === "/api/webhooks/deliveries") {
        if (!hasRequiredRole(auth.role, ["admin", "editor"])) {
          sendJson(res, 403, { error: "Admin or editor role required" });
          return;
        }
        const rows = db
          .prepare("SELECT * FROM webhook_deliveries ORDER BY created_at DESC LIMIT 50")
          .all() as Array<{
          id: string;
          event_id: string | null;
          event_type: string;
          direction: string;
          endpoint_url: string;
          payload_json: string;
          signature: string;
          status_code: number;
          verified: number;
          created_at: string;
        }>;
        sendJson(res, 200, {
          deliveries: rows.map((r) => ({
            id: r.id,
            eventId: r.event_id,
            eventType: r.event_type,
            direction: r.direction,
            endpointUrl: r.endpoint_url,
            payloadJson: r.payload_json,
            signature: r.signature,
            statusCode: r.status_code,
            verified: r.verified === 1,
            createdAt: r.created_at
          }))
        });
        return;
      }

      if (method === "POST" && pathname === "/api/webhooks/test-dispatch") {
        if (!hasRequiredRole(auth.role, ["admin", "editor"])) {
          sendJson(res, 403, { error: "Admin or editor role required" });
          return;
        }
        dispatchSignedWebhookEvent(db, "course.completed", {
          testDispatch: true,
          triggeredBy: auth.email,
          courseSlug: "encore-distributed-systems",
          scorePercent: 95
        });
        sendJson(res, 202, { dispatched: true });
        return;
      }

      // 23. Audit Logs
      if (method === "GET" && pathname === "/api/audit-logs") {
        if (!hasRequiredRole(auth.role, ["admin", "editor"])) {
          sendJson(res, 403, { error: "Admin or editor role required" });
          return;
        }
        const rows = db
          .prepare("SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 60")
          .all() as Array<{
          id: string;
          actor_id: string;
          actor_email: string;
          action: string;
          resource_type: string;
          resource_id: string;
          details_json: string;
          created_at: string;
        }>;
        sendJson(res, 200, {
          logs: rows.map((r) => ({
            id: r.id,
            actorId: r.actor_id,
            actorEmail: r.actor_email,
            action: r.action,
            resourceType: r.resource_type,
            resourceId: r.resource_id,
            details: JSON.parse(r.details_json),
            createdAt: r.created_at
          }))
        });
        return;
      }

      sendJson(res, 404, { error: `API route not found: ${method} ${pathname}` });
    } catch (err) {
      if (err instanceof SyntaxError) {
        sendJson(res, 400, { error: "Malformed JSON request body" });
        return;
      }
      if (err instanceof Error && err.message === "PAYLOAD_TOO_LARGE") {
        sendJson(res, 413, { error: "Request body exceeds 2MB limit" });
        return;
      }
      console.error("[gs-lms-academy] Unhandled server error:", err);
      sendJson(res, 500, { error: "Internal server error" });
    }
  });

  const listenPort = options.port ?? Number(process.env.PORT || 4102);

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(listenPort, "127.0.0.1", () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : listenPort;

  return {
    server,
    db,
    port: actualPort,
    baseUrl: `http://127.0.0.1:${actualPort}`,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      db.close();
    }
  };
}

const isMainEntry =
  typeof process.argv[1] === "string" &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMainEntry) {
  createAppServer()
    .then(({ port }) => {
      console.log(`GS LMS & Certification Portal listening on http://127.0.0.1:${port}`);
    })
    .catch((err) => {
      console.error("Failed to start GS LMS & Certification Portal:", err);
      process.exit(1);
    });
}
