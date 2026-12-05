import { z } from "zod";

export const RoleSchema = z.enum(["admin", "editor", "viewer"]);

export const RegisterSchema = z.object({
  email: z.string().trim().email().max(160),
  fullName: z.string().trim().min(2).max(120),
  password: z.string().min(8).max(128)
});

export const LoginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1)
});

export const UpdateUserRoleSchema = z.object({
  role: RoleSchema
});

export const CourseDifficultySchema = z.enum(["beginner", "intermediate", "advanced"]);
export const CourseStatusSchema = z.enum(["draft", "published", "archived"]);

export const CreateCourseSchema = z.object({
  slug: z
    .string()
    .trim()
    .min(3)
    .max(80)
    .regex(/^[a-z0-9-]+$/, "Slug must be lowercase alphanumeric with hyphens"),
  title: z.string().trim().min(3).max(160),
  subtitle: z.string().trim().min(3).max(240),
  description: z.string().trim().min(10).max(4000),
  category: z.string().trim().min(2).max(80),
  difficulty: CourseDifficultySchema,
  durationHours: z.number().int().min(1).max(500),
  passingScore: z.number().int().min(50).max(100).default(70),
  status: CourseStatusSchema.default("published")
});

export const UpdateCourseSchema = CreateCourseSchema.partial();

export const CreateModuleSchema = z.object({
  title: z.string().trim().min(2).max(160),
  summary: z.string().trim().min(4).max(400),
  contentMarkdown: z.string().trim().min(10).max(20000),
  videoUrl: z.string().trim().url().optional().or(z.literal("")),
  durationMinutes: z.number().int().min(1).max(600),
  orderIndex: z.number().int().min(1).max(200).optional()
});

export const UpdateModuleSchema = CreateModuleSchema.partial();

export const CreateEnrollmentSchema = z.object({
  courseId: z.string().trim().min(1),
  userId: z.string().trim().min(1).optional()
});

export const QuizQuestionSchema = z.object({
  id: z.string().trim().min(1).max(64).optional(),
  prompt: z.string().trim().min(5).max(500),
  options: z.array(z.string().trim().min(1).max(300)).min(2).max(6),
  correctIndex: z.number().int().min(0).max(5),
  explanation: z.string().trim().min(2).max(600),
  points: z.number().int().min(1).max(100).default(10)
}).refine((q) => q.correctIndex < q.options.length, {
  message: "correctIndex must reference a valid option"
});

export const UpsertQuizSchema = z.object({
  title: z.string().trim().min(3).max(160),
  passingScore: z.number().int().min(50).max(100).default(70),
  timeLimitMinutes: z.number().int().min(1).max(180).default(20),
  questions: z.array(QuizQuestionSchema).min(1).max(50)
});

export const SubmitQuizSchema = z.object({
  answers: z.array(z.number().int().min(0).max(10)).min(1)
});

export const IssueCertificateSchema = z.object({
  courseId: z.string().trim().min(1),
  userId: z.string().trim().min(1),
  scorePercent: z.number().int().min(50).max(100).default(100)
});

export const RevokeCertificateSchema = z.object({
  reason: z.string().trim().min(3).max(300).optional()
});

export const CreateWebhookEndpointSchema = z.object({
  name: z.string().trim().min(2).max(120),
  url: z.string().trim().url(),
  events: z.array(z.enum(["course.completed", "certificate.issued", "quiz.passed"])).min(1),
  secret: z.string().trim().min(16).max(128).optional()
});

export const InboundCompletionWebhookSchema = z.object({
  eventId: z.string().trim().min(4).max(120),
  eventType: z.enum(["course.completed", "certificate.issued"]),
  userEmail: z.string().trim().email(),
  courseSlug: z.string().trim().min(2).max(100),
  scorePercent: z.number().int().min(0).max(100),
  occurredAt: z.string().trim().optional()
});
