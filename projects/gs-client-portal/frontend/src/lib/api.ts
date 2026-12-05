import type {
  ArtifactType,
  AuditLog,
  BudgetCategory,
  BudgetEntry,
  Deliverable,
  Engagement,
  EngagementStatus,
  Milestone,
  MilestoneStatus,
  PortalSummary,
  Role,
  User,
  WebhookEvent
} from "./types";

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function request<T>(
  path: string,
  options: {
    method?: string;
    token?: string | null;
    body?: unknown;
  } = {}
): Promise<T> {
  const headers: Record<string, string> = {
    "content-type": "application/json"
  };
  if (options.token) {
    headers.authorization = `Bearer ${options.token}`;
  }

  const res = await fetch(path, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined
  });

  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiError(res.status, String(data.error ?? `Request failed (${res.status})`));
  }
  return data as T;
}

export const api = {
  bootstrapStatus: () => request<{ hasAdmin: boolean }>("/api/auth/bootstrap-status"),

  register: (payload: {
    email: string;
    password: string;
    fullName: string;
    company: string;
    role: Role;
  }, token?: string | null) =>
    request<{ token: string; user: User }>("/api/auth/register", {
      method: "POST",
      token,
      body: payload
    }),

  login: (payload: { email: string; password: string }) =>
    request<{ token: string; user: User }>("/api/auth/login", {
      method: "POST",
      body: payload
    }),

  me: (token: string) => request<{ user: User }>("/api/auth/me", { token }),

  listUsers: (token: string) => request<{ users: User[] }>("/api/users", { token }),

  updateUserRole: (token: string, id: string, role: Role) =>
    request<{ id: string; role: Role }>(`/api/users/${encodeURIComponent(id)}/role`, {
      method: "PATCH",
      token,
      body: { role }
    }),

  getSummary: (token: string) => request<PortalSummary>("/api/portal/summary", { token }),

  seedSample: (token: string) =>
    request<{ seeded: boolean; engagementId?: string }>("/api/portal/seed-sample", {
      method: "POST",
      token,
      body: {}
    }),

  listEngagements: (token: string, params?: { status?: string; search?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status) qs.set("status", params.status);
    if (params?.search) qs.set("search", params.search);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<{ engagements: Engagement[] }>(`/api/engagements${suffix}`, { token });
  },

  getEngagementDetail: (token: string, id: string) =>
    request<{
      engagement: Engagement;
      milestones: Milestone[];
      deliverables: Deliverable[];
      budgetEntries: BudgetEntry[];
    }>(`/api/engagements/${encodeURIComponent(id)}`, { token }),

  createEngagement: (
    token: string,
    payload: {
      code: string;
      clientName: string;
      title: string;
      description: string;
      status: EngagementStatus;
      totalBudgetCents: number;
      currency: string;
      accountLeadEmail: string;
      startDate: string;
      targetEndDate: string;
    }
  ) =>
    request<{ engagement: Engagement }>("/api/engagements", {
      method: "POST",
      token,
      body: payload
    }),

  updateEngagement: (
    token: string,
    id: string,
    payload: Partial<{
      clientName: string;
      title: string;
      description: string;
      status: EngagementStatus;
      totalBudgetCents: number;
      accountLeadEmail: string;
      startDate: string;
      targetEndDate: string;
    }>
  ) =>
    request<{ engagement: Engagement }>(`/api/engagements/${encodeURIComponent(id)}`, {
      method: "PATCH",
      token,
      body: payload
    }),

  deleteEngagement: (token: string, id: string) =>
    request<{ deleted: true; id: string }>(`/api/engagements/${encodeURIComponent(id)}`, {
      method: "DELETE",
      token
    }),

  listMilestones: (token: string, params?: { engagementId?: string; status?: string }) => {
    const qs = new URLSearchParams();
    if (params?.engagementId) qs.set("engagementId", params.engagementId);
    if (params?.status) qs.set("status", params.status);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<{ milestones: Milestone[] }>(`/api/milestones${suffix}`, { token });
  },

  createMilestone: (
    token: string,
    payload: {
      engagementId: string;
      title: string;
      description: string;
      deliverableUrl?: string;
      dueDate: string;
      budgetAllocationCents: number;
    }
  ) =>
    request<{ milestone: Milestone }>("/api/milestones", {
      method: "POST",
      token,
      body: payload
    }),

  transitionMilestone: (
    token: string,
    id: string,
    payload: { targetStatus: MilestoneStatus; reviewerNotes?: string }
  ) =>
    request<{ milestone: Milestone; webhookEvent: WebhookEvent }>(
      `/api/milestones/${encodeURIComponent(id)}/transition`,
      {
        method: "POST",
        token,
        body: payload
      }
    ),

  deleteMilestone: (token: string, id: string) =>
    request<{ deleted: true; id: string }>(`/api/milestones/${encodeURIComponent(id)}`, {
      method: "DELETE",
      token
    }),

  listDeliverables: (token: string, milestoneId?: string) => {
    const suffix = milestoneId ? `?milestoneId=${encodeURIComponent(milestoneId)}` : "";
    return request<{ deliverables: Deliverable[] }>(`/api/deliverables${suffix}`, { token });
  },

  createDeliverable: (
    token: string,
    payload: {
      milestoneId: string;
      name: string;
      artifactType: ArtifactType;
      storageKey: string;
      checksumSha256: string;
      notes?: string;
    }
  ) =>
    request<{ deliverable: Deliverable }>("/api/deliverables", {
      method: "POST",
      token,
      body: payload
    }),

  listBudgetEntries: (token: string, engagementId?: string) => {
    const suffix = engagementId ? `?engagementId=${encodeURIComponent(engagementId)}` : "";
    return request<{
      entries: BudgetEntry[];
      summary: { totalSpentCents: number; byCategory: Record<string, number> };
    }>(`/api/budget-entries${suffix}`, { token });
  },

  createBudgetEntry: (
    token: string,
    payload: {
      engagementId: string;
      milestoneId?: string | null;
      category: BudgetCategory;
      description: string;
      amountCents: number;
    }
  ) =>
    request<{ entry: BudgetEntry; spentBudgetCents: number }>("/api/budget-entries", {
      method: "POST",
      token,
      body: payload
    }),

  deleteBudgetEntry: (token: string, id: string) =>
    request<{ deleted: true; id: string; spentBudgetCents: number }>(
      `/api/budget-entries/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
        token
      }
    ),

  listWebhookEvents: (token: string) =>
    request<{ events: WebhookEvent[] }>("/api/webhooks/events", { token }),

  dispatchTestWebhook: (token: string, payload?: { milestoneId?: string; notes?: string }) =>
    request<{ webhookEvent: WebhookEvent }>("/api/webhooks/test-dispatch", {
      method: "POST",
      token,
      body: payload ?? {}
    }),

  listAuditLogs: (token: string) => request<{ logs: AuditLog[] }>("/api/audit-logs", { token })
};
