import type { PipelineStage, Role } from "../components/ui";

export interface User {
  id: string;
  email: string;
  fullName: string;
  role: Role;
  createdAt?: string;
}

export interface Deal {
  id: string;
  title: string;
  company: string;
  contactName: string;
  contactEmail: string;
  contactPhone: string;
  stage: PipelineStage;
  valueCents: number;
  currency: string;
  probability: number;
  source: string;
  notes: string;
  expectedCloseDate: string;
  ownerId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PipelineSummary {
  totalDeals: number;
  totalValueCents: number;
  weightedValueCents: number;
  winRatePercent: number;
  byStage: Record<PipelineStage, { count: number; valueCents: number }>;
}

export interface DealActivity {
  id: string;
  dealId: string;
  userId: string | null;
  authorName: string;
  activityType: "note" | "call" | "email" | "meeting" | "stage_change";
  content: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface WebhookEvent {
  id: string;
  direction: string;
  eventType: string;
  source: string;
  signatureValid: boolean;
  status: string;
  httpStatus: number;
  payload: string;
  errorMessage: string;
  dealId: string | null;
  createdAt: string;
}

export interface AuditLog {
  id: string;
  actorId: string | null;
  actorEmail: string;
  action: string;
  entityType: string;
  entityId: string;
  details: string;
  createdAt: string;
}

const TOKEN_KEY = "gs_crm_jwt_token";

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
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
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const apiClient = {
  register(payload: { email: string; password: string; fullName: string }) {
    return request<{ token: string; user: User }>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify(payload)
    });
  },
  login(payload: { email: string; password: string }) {
    return request<{ token: string; user: User }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify(payload)
    });
  },
  me() {
    return request<{ user: User }>("/api/auth/me");
  },
  listUsers() {
    return request<{ users: User[] }>("/api/users");
  },
  updateUserRole(userId: string, role: Role) {
    return request<{ user: User }>(`/api/users/${encodeURIComponent(userId)}/role`, {
      method: "PATCH",
      body: JSON.stringify({ role })
    });
  },
  listDeals(params?: { stage?: string; search?: string }) {
    const qs = new URLSearchParams();
    if (params?.stage && params.stage !== "all") qs.set("stage", params.stage);
    if (params?.search?.trim()) qs.set("search", params.search.trim());
    const query = qs.toString();
    return request<{ deals: Deal[]; summary: PipelineSummary }>(
      `/api/deals${query ? `?${query}` : ""}`
    );
  },
  getDeal(dealId: string) {
    return request<{ deal: Deal; activities: DealActivity[] }>(
      `/api/deals/${encodeURIComponent(dealId)}`
    );
  },
  createDeal(payload: {
    title: string;
    company: string;
    contactName: string;
    contactEmail: string;
    contactPhone?: string;
    stage: PipelineStage;
    valueCents: number;
    probability?: number;
    source?: string;
    notes?: string;
    expectedCloseDate?: string;
  }) {
    return request<{ deal: Deal }>("/api/deals", {
      method: "POST",
      body: JSON.stringify(payload)
    });
  },
  updateDeal(
    dealId: string,
    payload: Partial<{
      title: string;
      company: string;
      contactName: string;
      contactEmail: string;
      contactPhone: string;
      stage: PipelineStage;
      valueCents: number;
      probability: number;
      source: string;
      notes: string;
      expectedCloseDate: string;
    }>
  ) {
    return request<{ deal: Deal }>(`/api/deals/${encodeURIComponent(dealId)}`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    });
  },
  deleteDeal(dealId: string) {
    return request<{ deleted: boolean }>(`/api/deals/${encodeURIComponent(dealId)}`, {
      method: "DELETE"
    });
  },
  addActivity(
    dealId: string,
    payload: { activityType: "note" | "call" | "email" | "meeting"; content: string }
  ) {
    return request<{ activity: DealActivity }>(
      `/api/deals/${encodeURIComponent(dealId)}/activities`,
      {
        method: "POST",
        body: JSON.stringify(payload)
      }
    );
  },
  listWebhookEvents() {
    return request<{ events: WebhookEvent[] }>("/api/webhooks/events");
  },
  async testWebhookDispatch(payload: {
    company: string;
    contactName: string;
    contactEmail: string;
    estimatedValueCents: number;
    source: string;
    notes: string;
    simulateInvalidSignature: boolean;
  }) {
    const token = getStoredToken();
    const res = await fetch("/api/webhooks/test-dispatch", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify(payload)
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, ok: res.ok, data };
  },
  listAuditLogs() {
    return request<{ logs: AuditLog[] }>("/api/audit-logs");
  }
};
