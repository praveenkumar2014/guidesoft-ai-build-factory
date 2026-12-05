import type {
  Application,
  AuditLog,
  DashboardMetrics,
  PipelineStage,
  Requisition,
  Role,
  Scorecard,
  StageTransition,
  User,
  WebhookEvent,
} from "../types.ts";

const TOKEN_STORAGE_KEY = "gs_talent_ats_token";

export function getStoredToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) {
      localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export class ApiError extends Error {
  public readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(init.headers);
  if (!headers.has("Content-Type") && init.body) {
    headers.set("Content-Type", "application/json");
  }
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const res = await fetch(path, { ...init, headers });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  if (text) {
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = { error: text };
    }
  }
  if (!res.ok) {
    throw new ApiError(res.status, String(data.error ?? `Request failed (${res.status})`));
  }
  return data as T;
}

export const api = {
  login: (email: string, password: string) =>
    request<{ token: string; user: User }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    }),

  register: (payload: { email: string; name: string; password: string; department: string }) =>
    request<{ token: string; user: User }>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  me: () => request<{ user: User }>("/api/auth/me"),

  listUsers: () => request<{ users: User[] }>("/api/auth/users"),

  updateUserRole: (userId: string, role: Role) =>
    request<{ user: User }>(`/api/auth/users/${encodeURIComponent(userId)}/role`, {
      method: "PATCH",
      body: JSON.stringify({ role }),
    }),

  getMetrics: () => request<DashboardMetrics>("/api/dashboard/metrics"),

  listRequisitions: (params?: { status?: string; q?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.q) qs.set("q", params.q);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<{ requisitions: Requisition[] }>(`/api/requisitions${suffix}`);
  },

  createRequisition: (payload: Partial<Requisition> & { title: string; department: string; location: string; description: string }) =>
    request<{ requisition: Requisition }>("/api/requisitions", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  updateRequisition: (id: string, payload: Partial<Requisition>) =>
    request<{ requisition: Requisition }>(`/api/requisitions/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),

  deleteRequisition: (id: string) =>
    request<{ deleted: boolean }>(`/api/requisitions/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  listApplications: (params?: { requisition_id?: string; stage?: string; q?: string }) => {
    const qs = new URLSearchParams();
    if (params?.requisition_id) qs.set("requisition_id", params.requisition_id);
    if (params?.stage) qs.set("stage", params.stage);
    if (params?.q) qs.set("q", params.q);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<{ applications: Application[] }>(`/api/applications${suffix}`);
  },

  getApplicationDetail: (id: string) =>
    request<{ application: Application; scorecards: Scorecard[]; transitions: StageTransition[] }>(
      `/api/applications/${encodeURIComponent(id)}`
    ),

  createApplication: (payload: {
    requisition_id: string;
    candidate_name: string;
    candidate_email: string;
    candidate_phone?: string;
    location?: string;
    source?: string;
    current_stage?: PipelineStage;
    skills?: string[];
    notes?: string;
  }) =>
    request<{ application: Application }>("/api/applications", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  transitionStage: (id: string, to_stage: PipelineStage, reason = "") =>
    request<{ application: Application }>(`/api/applications/${encodeURIComponent(id)}/stage`, {
      method: "PATCH",
      body: JSON.stringify({ to_stage, reason }),
    }),

  listScorecards: (applicationId?: string) => {
    const qs = applicationId ? `?application_id=${encodeURIComponent(applicationId)}` : "";
    return request<{ scorecards: Scorecard[] }>(`/api/scorecards${qs}`);
  },

  createScorecard: (payload: {
    application_id: string;
    interview_round: string;
    technical_depth: number;
    problem_solving: number;
    communication: number;
    culture_add: number;
    role_alignment: number;
    recommendation: "strong_hire" | "hire" | "no_hire" | "strong_no_hire";
    strengths: string;
    concerns: string;
    summary: string;
  }) =>
    request<{ scorecard: Scorecard }>("/api/scorecards", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  listWebhookEvents: () => request<{ events: WebhookEvent[] }>("/api/webhooks/events"),

  simulateWebhook: (payload: {
    provider: string;
    event_type: "application.created" | "application.updated";
    requisition_code?: string;
    candidate: {
      name: string;
      email: string;
      phone?: string;
      location?: string;
      skills?: string[];
      notes?: string;
    };
  }) =>
    request<{ accepted: boolean; application_id?: string; signature_preview?: string }>("/api/webhooks/simulate", {
      method: "POST",
      body: JSON.stringify(payload),
    }),

  listAuditLogs: () => request<{ logs: AuditLog[] }>("/api/audit-logs"),
};
