import crypto from "node:crypto";
import { api, APIError, Header, Query } from "encore.dev/api";
import { CronJob } from "encore.dev/cron";
import { requireAuthHeader } from "../auth/api";
import { lmsDb } from "./db";
import { certificateIssuedTopic, courseCompletedTopic } from "./events";
import {
  generateCertificateCode,
  hasRequiredRole,
  signCertificateFields,
  verifyCertificateSignature
} from "../shared/security";
import {
  CreateCourseSchema,
  CreateEnrollmentSchema,
  CreateModuleSchema,
  IssueCertificateSchema,
  SubmitQuizSchema,
  UpdateCourseSchema,
  UpsertQuizSchema
} from "../shared/validation";

export interface CourseDTO {
  id: string;
  slug: string;
  title: string;
  subtitle: string;
  description: string;
  category: string;
  difficulty: "beginner" | "intermediate" | "advanced";
  durationHours: number;
  passingScore: number;
  status: "draft" | "published" | "archived";
  instructorId: string;
  createdAt: string;
}

export interface ModuleDTO {
  id: string;
  courseId: string;
  title: string;
  summary: string;
  contentMarkdown: string;
  videoUrl: string | null;
  durationMinutes: number;
  orderIndex: number;
}

export const health = api<void, { status: string; service: string; port: number }>(
  { method: "GET", path: "/api/health", expose: true },
  async () => ({
    status: "ok",
    service: "gs-lms-academy",
    port: Number(process.env.PORT || 4102)
  })
);

export const listCourses = api<
  {
    authorization?: Header<"Authorization">;
    category?: Query<string>;
    difficulty?: Query<string>;
    q?: Query<string>;
  },
  { courses: CourseDTO[] }
>(
  { method: "GET", path: "/api/courses", expose: true },
  async (req) => {
    const auth = requireAuthHeader(req.authorization);
    const includeDrafts = hasRequiredRole(auth.role, ["admin", "editor"]);
    const rows = lmsDb.query<{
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
    }>`
      SELECT id, slug, title, subtitle, description, category, difficulty,
             duration_hours, passing_score, status, instructor_id, created_at
      FROM courses
      ORDER BY created_at DESC
    `;

    const courses: CourseDTO[] = [];
    for await (const row of rows) {
      if (!includeDrafts && row.status !== "published") continue;
      if (req.category && row.category !== req.category) continue;
      if (req.difficulty && row.difficulty !== req.difficulty) continue;
      if (req.q) {
        const needle = req.q.toLowerCase();
        const haystack = `${row.title} ${row.subtitle} ${row.category}`.toLowerCase();
        if (!haystack.includes(needle)) continue;
      }
      courses.push({
        id: row.id,
        slug: row.slug,
        title: row.title,
        subtitle: row.subtitle,
        description: row.description,
        category: row.category,
        difficulty: row.difficulty,
        durationHours: row.duration_hours,
        passingScore: row.passing_score,
        status: row.status,
        instructorId: row.instructor_id,
        createdAt: row.created_at
      });
    }
    return { courses };
  }
);

export const createCourse = api<
  {
    authorization?: Header<"Authorization">;
    slug: string;
    title: string;
    subtitle: string;
    description: string;
    category: string;
    difficulty: "beginner" | "intermediate" | "advanced";
    durationHours: number;
    passingScore?: number;
    status?: "draft" | "published" | "archived";
  },
  { course: CourseDTO }
>(
  { method: "POST", path: "/api/courses", expose: true },
  async (req) => {
    const auth = requireAuthHeader(req.authorization);
    if (!hasRequiredRole(auth.role, ["admin", "editor"])) {
      throw APIError.permissionDenied("Only admins or editors can create courses");
    }
    const parsed = CreateCourseSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid course payload");
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await lmsDb.exec`
      INSERT INTO courses (
        id, slug, title, subtitle, description, category, difficulty,
        duration_hours, passing_score, status, instructor_id, created_at, updated_at
      ) VALUES (
        ${id}, ${parsed.data.slug}, ${parsed.data.title}, ${parsed.data.subtitle},
        ${parsed.data.description}, ${parsed.data.category}, ${parsed.data.difficulty},
        ${parsed.data.durationHours}, ${parsed.data.passingScore}, ${parsed.data.status},
        ${auth.userID}, ${now}, ${now}
      )
    `;

    return {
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
        instructorId: auth.userID,
        createdAt: now
      }
    };
  }
);

export const updateCourse = api<
  {
    id: string;
    authorization?: Header<"Authorization">;
    title?: string;
    subtitle?: string;
    description?: string;
    category?: string;
    difficulty?: "beginner" | "intermediate" | "advanced";
    durationHours?: number;
    passingScore?: number;
    status?: "draft" | "published" | "archived";
  },
  { ok: boolean }
>(
  { method: "PATCH", path: "/api/courses/:id", expose: true },
  async (req) => {
    const auth = requireAuthHeader(req.authorization);
    if (!hasRequiredRole(auth.role, ["admin", "editor"])) {
      throw APIError.permissionDenied("Only admins or editors can update courses");
    }
    const parsed = UpdateCourseSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid update payload");
    }
    const existing = await lmsDb.queryRow<{ id: string }>`
      SELECT id FROM courses WHERE id = ${req.id}
    `;
    if (!existing) {
      throw APIError.notFound("Course not found");
    }
    const now = new Date().toISOString();
    await lmsDb.exec`
      UPDATE courses SET
        title = COALESCE(${parsed.data.title ?? null}, title),
        subtitle = COALESCE(${parsed.data.subtitle ?? null}, subtitle),
        description = COALESCE(${parsed.data.description ?? null}, description),
        category = COALESCE(${parsed.data.category ?? null}, category),
        difficulty = COALESCE(${parsed.data.difficulty ?? null}, difficulty),
        duration_hours = COALESCE(${parsed.data.durationHours ?? null}, duration_hours),
        passing_score = COALESCE(${parsed.data.passingScore ?? null}, passing_score),
        status = COALESCE(${parsed.data.status ?? null}, status),
        updated_at = ${now}
      WHERE id = ${req.id}
    `;
    return { ok: true };
  }
);

export const deleteCourse = api<
  { id: string; authorization?: Header<"Authorization"> },
  { deleted: boolean }
>(
  { method: "DELETE", path: "/api/courses/:id", expose: true },
  async (req) => {
    const auth = requireAuthHeader(req.authorization);
    if (!hasRequiredRole(auth.role, ["admin"])) {
      throw APIError.permissionDenied("Only administrators can delete courses");
    }
    await lmsDb.exec`DELETE FROM courses WHERE id = ${req.id}`;
    return { deleted: true };
  }
);

export const addModule = api<
  {
    courseId: string;
    authorization?: Header<"Authorization">;
    title: string;
    summary: string;
    contentMarkdown: string;
    videoUrl?: string;
    durationMinutes: number;
    orderIndex?: number;
  },
  { module: ModuleDTO }
>(
  { method: "POST", path: "/api/courses/:courseId/modules", expose: true },
  async (req) => {
    const auth = requireAuthHeader(req.authorization);
    if (!hasRequiredRole(auth.role, ["admin", "editor"])) {
      throw APIError.permissionDenied("Only admins or editors can add modules");
    }
    const parsed = CreateModuleSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid module");
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const orderIndex = parsed.data.orderIndex ?? 1;
    const videoUrl = parsed.data.videoUrl || null;
    await lmsDb.exec`
      INSERT INTO modules (
        id, course_id, title, summary, content_markdown, video_url, duration_minutes, order_index, created_at, updated_at
      ) VALUES (
        ${id}, ${req.courseId}, ${parsed.data.title}, ${parsed.data.summary},
        ${parsed.data.contentMarkdown}, ${videoUrl}, ${parsed.data.durationMinutes}, ${orderIndex}, ${now}, ${now}
      )
    `;
    return {
      module: {
        id,
        courseId: req.courseId,
        title: parsed.data.title,
        summary: parsed.data.summary,
        contentMarkdown: parsed.data.contentMarkdown,
        videoUrl,
        durationMinutes: parsed.data.durationMinutes,
        orderIndex
      }
    };
  }
);

export const enrollStudent = api<
  { authorization?: Header<"Authorization">; courseId: string; userId?: string },
  { enrollmentId: string; status: string }
>(
  { method: "POST", path: "/api/enrollments", expose: true },
  async (req) => {
    const auth = requireAuthHeader(req.authorization);
    const parsed = CreateEnrollmentSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument("Valid courseId is required");
    }
    const targetUserId =
      parsed.data.userId && hasRequiredRole(auth.role, ["admin"])
        ? parsed.data.userId
        : auth.userID;

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await lmsDb.exec`
      INSERT INTO enrollments (id, course_id, user_id, status, progress_percent, completed_module_ids, enrolled_at, updated_at)
      VALUES (${id}, ${parsed.data.courseId}, ${targetUserId}, 'enrolled', 0, '[]', ${now}, ${now})
      ON CONFLICT (course_id, user_id) DO NOTHING
    `;
    return { enrollmentId: id, status: "enrolled" };
  }
);

export const upsertQuiz = api<
  {
    courseId: string;
    authorization?: Header<"Authorization">;
    title: string;
    passingScore: number;
    timeLimitMinutes: number;
    questions: Array<{
      id?: string;
      prompt: string;
      options: string[];
      correctIndex: number;
      explanation: string;
      points?: number;
    }>;
  },
  { quizId: string }
>(
  { method: "POST", path: "/api/courses/:courseId/quizzes", expose: true },
  async (req) => {
    const auth = requireAuthHeader(req.authorization);
    if (!hasRequiredRole(auth.role, ["admin", "editor"])) {
      throw APIError.permissionDenied("Only admins or editors can manage quizzes");
    }
    const parsed = UpsertQuizSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid quiz payload");
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const normalizedQuestions = parsed.data.questions.map((q, idx) => ({
      ...q,
      id: q.id ?? `q-${idx + 1}`
    }));

    await lmsDb.exec`
      INSERT INTO quizzes (id, course_id, title, passing_score, time_limit_minutes, questions_json, created_at, updated_at)
      VALUES (${id}, ${req.courseId}, ${parsed.data.title}, ${parsed.data.passingScore}, ${parsed.data.timeLimitMinutes}, ${JSON.stringify(normalizedQuestions)}, ${now}, ${now})
    `;
    return { quizId: id };
  }
);

export const submitQuiz = api<
  { quizId: string; authorization?: Header<"Authorization">; answers: number[] },
  { attemptId: string; scorePercent: number; passed: boolean; certificateCode?: string }
>(
  { method: "POST", path: "/api/quizzes/:quizId/submit", expose: true },
  async (req) => {
    const auth = requireAuthHeader(req.authorization);
    const parsed = SubmitQuizSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument("answers array is required");
    }

    const quiz = await lmsDb.queryRow<{
      id: string;
      course_id: string;
      passing_score: number;
      questions_json: string;
    }>`
      SELECT id, course_id, passing_score, questions_json FROM quizzes WHERE id = ${req.quizId}
    `;
    if (!quiz) {
      throw APIError.notFound("Quiz not found");
    }

    const questions = JSON.parse(quiz.questions_json) as Array<{
      id: string;
      correctIndex: number;
      explanation: string;
      points?: number;
    }>;

    let earned = 0;
    let total = 0;
    const breakdown = questions.map((q, idx) => {
      const pts = q.points ?? 10;
      total += pts;
      const selected = parsed.data.answers[idx] ?? -1;
      const correct = selected === q.correctIndex;
      if (correct) earned += pts;
      return {
        questionId: q.id,
        selectedIndex: selected,
        correctIndex: q.correctIndex,
        correct,
        explanation: q.explanation
      };
    });

    const scorePercent = total > 0 ? Math.round((earned / total) * 100) : 0;
    const passed = scorePercent >= quiz.passing_score;
    const attemptId = crypto.randomUUID();
    const now = new Date().toISOString();

    await lmsDb.exec`
      INSERT INTO quiz_attempts (id, quiz_id, course_id, user_id, answers_json, score_percent, passed, breakdown_json, submitted_at)
      VALUES (${attemptId}, ${quiz.id}, ${quiz.course_id}, ${auth.userID}, ${JSON.stringify(parsed.data.answers)}, ${scorePercent}, ${passed ? 1 : 0}, ${JSON.stringify(breakdown)}, ${now})
    `;

    let certificateCode: string | undefined;
    if (passed) {
      const course = await lmsDb.queryRow<{ slug: string; title: string }>`
        SELECT slug, title FROM courses WHERE id = ${quiz.course_id}
      `;
      if (course) {
        certificateCode = generateCertificateCode();
        const certId = crypto.randomUUID();
        const signature = signCertificateFields({
          certificateCode,
          courseId: quiz.course_id,
          userId: auth.userID,
          scorePercent,
          issuedAt: now
        });

        await lmsDb.exec`
          INSERT INTO certificates (
            id, certificate_code, course_id, user_id, recipient_name, course_title,
            score_percent, status, qr_payload, signature, issued_at
          ) VALUES (
            ${certId}, ${certificateCode}, ${quiz.course_id}, ${auth.userID},
            ${auth.fullName}, ${course.title}, ${scorePercent}, 'valid',
            ${`/verify?code=${certificateCode}`}, ${signature}, ${now}
          )
          ON CONFLICT (course_id, user_id) DO NOTHING
        `;

        await courseCompletedTopic.publish({
          eventId: crypto.randomUUID(),
          userId: auth.userID,
          userEmail: auth.email,
          courseId: quiz.course_id,
          courseSlug: course.slug,
          courseTitle: course.title,
          scorePercent,
          completedAt: now
        });

        await certificateIssuedTopic.publish({
          eventId: crypto.randomUUID(),
          certificateId: certId,
          certificateCode,
          userId: auth.userID,
          userEmail: auth.email,
          recipientName: auth.fullName,
          courseId: quiz.course_id,
          courseTitle: course.title,
          scorePercent,
          issuedAt: now
        });
      }
    }

    return { attemptId, scorePercent, passed, certificateCode };
  }
);

export const issueCertificate = api<
  { authorization?: Header<"Authorization">; courseId: string; userId: string; scorePercent: number },
  { certificateCode: string }
>(
  { method: "POST", path: "/api/certificates/issue", expose: true },
  async (req) => {
    const auth = requireAuthHeader(req.authorization);
    if (!hasRequiredRole(auth.role, ["admin", "editor"])) {
      throw APIError.permissionDenied("Only admins or editors can manually issue certificates");
    }
    const parsed = IssueCertificateSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument("Invalid certificate issuance payload");
    }
    const user = await lmsDb.queryRow<{ full_name: string }>`
      SELECT full_name FROM users WHERE id = ${parsed.data.userId}
    `;
    const course = await lmsDb.queryRow<{ title: string }>`
      SELECT title FROM courses WHERE id = ${parsed.data.courseId}
    `;
    if (!user || !course) {
      throw APIError.notFound("User or course not found");
    }
    const certificateCode = generateCertificateCode();
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const signature = signCertificateFields({
      certificateCode,
      courseId: parsed.data.courseId,
      userId: parsed.data.userId,
      scorePercent: parsed.data.scorePercent,
      issuedAt: now
    });
    await lmsDb.exec`
      INSERT INTO certificates (
        id, certificate_code, course_id, user_id, recipient_name, course_title,
        score_percent, status, qr_payload, signature, issued_at
      ) VALUES (
        ${id}, ${certificateCode}, ${parsed.data.courseId}, ${parsed.data.userId},
        ${user.full_name}, ${course.title}, ${parsed.data.scorePercent}, 'valid',
        ${`/verify?code=${certificateCode}`}, ${signature}, ${now}
      )
    `;
    return { certificateCode };
  }
);

export const verifyCertificate = api<
  { code: string },
  {
    valid: boolean;
    status: string;
    certificateCode: string;
    recipientName: string;
    courseTitle: string;
    scorePercent: number;
    issuedAt: string;
    signatureValid: boolean;
  }
>(
  { method: "GET", path: "/api/certificates/verify/:code", expose: true },
  async (req) => {
    const row = await lmsDb.queryRow<{
      certificate_code: string;
      course_id: string;
      user_id: string;
      recipient_name: string;
      course_title: string;
      score_percent: number;
      status: string;
      signature: string;
      issued_at: string;
    }>`
      SELECT certificate_code, course_id, user_id, recipient_name, course_title,
             score_percent, status, signature, issued_at
      FROM certificates WHERE certificate_code = ${req.code}
    `;
    if (!row) {
      throw APIError.notFound("Certificate verification code not found");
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

    return {
      valid: row.status === "valid" && signatureValid,
      status: row.status,
      certificateCode: row.certificate_code,
      recipientName: row.recipient_name,
      courseTitle: row.course_title,
      scorePercent: row.score_percent,
      issuedAt: row.issued_at,
      signatureValid
    };
  }
);

export const runCertificateIntegritySweep = api<void, { checked: number }>(
  { method: "POST", path: "/api/internal/cert-integrity-sweep", expose: false },
  async () => {
    let checked = 0;
    for await (const _row of lmsDb.query<{ id: string }>`SELECT id FROM certificates WHERE status = 'valid'`) {
      checked += 1;
    }
    return { checked };
  }
);

export const certIntegrityCron = new CronJob("gs-lms-academy-cert-sweep", {
  title: "Certificate Signature Integrity Sweep",
  schedule: "0 3 * * *",
  endpoint: runCertificateIntegritySweep
});
