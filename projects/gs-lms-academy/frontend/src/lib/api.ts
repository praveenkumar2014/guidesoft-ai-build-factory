export type Role = "admin" | "editor" | "viewer";

export interface UserProfile {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  createdAt: string;
}

export interface CourseItem {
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
  moduleCount?: number;
  quizCount?: number;
  enrollmentCount?: number;
  createdAt: string;
}

export interface ModuleItem {
  id: string;
  courseId: string;
  title: string;
  summary: string;
  contentMarkdown: string;
  videoUrl: string | null;
  durationMinutes: number;
  orderIndex: number;
}

export interface QuizQuestion {
  id: string;
  prompt: string;
  options: string[];
  correctIndex?: number;
  explanation?: string;
  points?: number;
}

export interface QuizItem {
  id: string;
  courseId: string;
  title: string;
  passingScore: number;
  timeLimitMinutes: number;
  questions: QuizQuestion[];
}

export interface EnrollmentItem {
  id: string;
  courseId: string;
  courseTitle: string;
  courseSlug: string;
  userId: string;
  studentName: string;
  studentEmail: string;
  status: "enrolled" | "in_progress" | "completed";
  progressPercent: number;
  completedModuleIds: string[];
  totalModules: number;
  enrolledAt: string;
  completedAt: string | null;
}

export interface CertificateItem {
  id: string;
  certificateCode: string;
  courseId: string;
  userId: string;
  recipientName: string;
  courseTitle: string;
  scorePercent: number;
  status: "valid" | "revoked";
  qrPayload: string;
  qrSvg: string;
  signatureValid?: boolean;
  issuedAt: string;
  revokedAt?: string | null;
  revokedReason?: string | null;
}

export interface WebhookEndpointItem {
  id: string;
  name: string;
  url: string;
  secretMasked: string;
  events: string[];
  active: boolean;
  createdAt: string;
}

export interface WebhookDeliveryItem {
  id: string;
  eventId: string | null;
  eventType: string;
  direction: "inbound" | "outbound";
  endpointUrl: string;
  payloadJson: string;
  signature: string;
  statusCode: number;
  verified: boolean;
  createdAt: string;
}

export interface AuditLogItem {
  id: string;
  actorId: string;
  actorEmail: string;
  action: string;
  resourceType: string;
  resourceId: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const headers = new Headers(options.headers || {});
  if (!headers.has("Content-Type") && options.body) {
    headers.set("Content-Type", "application/json");
  }
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const res = await fetch(path, { ...options, headers });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};

  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}
