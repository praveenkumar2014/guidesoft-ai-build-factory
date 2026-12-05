export type Role = "admin" | "editor" | "viewer";

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  createdAt: string;
}

export interface Subscription {
  id: string;
  name: string;
  targetUrl: string;
  description: string;
  eventPatterns: string[];
  customHeaders: Record<string, string>;
  maskedSecret: string;
  maxRetries: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface EventRecord {
  id: string;
  eventType: string;
  source: string;
  idempotencyKey: string | null;
  payload: Record<string, unknown>;
  matchedSubscriptions: number;
  createdAt: string;
}

export interface DeliveryAttempt {
  id: string;
  eventId: string;
  subscriptionId: string;
  eventType: string;
  targetUrl: string;
  status: "pending" | "delivered" | "failed" | "dead_letter";
  attemptCount: number;
  maxRetries: number;
  responseStatus: number | null;
  responseBody: string;
  requestHeaders: Record<string, string>;
  signatureHeader: string;
  latencyMs: number;
  errorMessage: string;
  lastAttemptAt: string;
  createdAt: string;
}

export interface InboundWebhook {
  id: string;
  source: string;
  subscriptionId: string | null;
  eventType: string;
  signatureHeader: string;
  verified: boolean;
  verificationReason: string;
  payload: Record<string, unknown>;
  receivedAt: string;
}

export interface AuditLog {
  id: string;
  actorEmail: string;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId: string;
  details: Record<string, unknown>;
  createdAt: string;
}

export interface GatewayMetrics {
  totalSubscriptions: number;
  activeSubscriptions: number;
  totalEvents: number;
  totalDeliveries: number;
  deliveredCount: number;
  dlqCount: number;
  successRate: number;
  avgLatencyMs: number;
  inboundVerified: number;
}

const TOKEN_KEY = "gs_webhook_relay_token";

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

async function apiRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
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
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) {
    throw new Error((data.error as string) || `Request failed (${res.status})`);
  }
  return data as T;
}

export const apiClient = {
  health: () => apiRequest<{ status: string; service: string; database: string }>("/api/health"),

  login: (email: string, password: string) =>
    apiRequest<{ user: User; token: string }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password })
    }),

  register: (name: string, email: string, password: string) =>
    apiRequest<{ user: User; token: string }>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({ name, email, password })
    }),

  me: () => apiRequest<{ user: User }>("/api/auth/me"),

  listUsers: () => apiRequest<{ users: User[] }>("/api/users"),

  updateUserRole: (id: string, role: Role) =>
    apiRequest<{ user: User }>(`/api/users/${encodeURIComponent(id)}/role`, {
      method: "PATCH",
      body: JSON.stringify({ role })
    }),

  metrics: () => apiRequest<GatewayMetrics>("/api/metrics"),

  listSubscriptions: () => apiRequest<{ subscriptions: Subscription[] }>("/api/subscriptions"),

  createSubscription: (input: {
    name: string;
    targetUrl: string;
    description: string;
    eventPatterns: string[];
    maxRetries: number;
    active: boolean;
  }) =>
    apiRequest<{ subscription: Subscription; signingSecret: string }>("/api/subscriptions", {
      method: "POST",
      body: JSON.stringify(input)
    }),

  updateSubscription: (
    id: string,
    patch: Partial<{
      name: string;
      targetUrl: string;
      description: string;
      eventPatterns: string[];
      maxRetries: number;
      active: boolean;
    }>
  ) =>
    apiRequest<{ subscription: Subscription }>(`/api/subscriptions/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(patch)
    }),

  rotateSecret: (id: string) =>
    apiRequest<{ subscription: Subscription; signingSecret: string }>(
      `/api/subscriptions/${encodeURIComponent(id)}/rotate-secret`,
      { method: "POST" }
    ),

  deleteSubscription: (id: string) =>
    apiRequest<{ deleted: boolean }>(`/api/subscriptions/${encodeURIComponent(id)}`, {
      method: "DELETE"
    }),

  listEvents: () => apiRequest<{ events: EventRecord[] }>("/api/events"),

  publishEvent: (input: {
    eventType: string;
    source: string;
    idempotencyKey?: string;
    payload: Record<string, unknown>;
  }) =>
    apiRequest<{
      eventId: string;
      eventType: string;
      matchedSubscriptions: number;
      deduplicated: boolean;
      deliveries: DeliveryAttempt[];
    }>("/api/events/publish", {
      method: "POST",
      body: JSON.stringify(input)
    }),

  listDeliveries: (params?: { status?: string; eventType?: string; subscriptionId?: string }) => {
    const qs = new URLSearchParams();
    if (params?.status && params.status !== "all") qs.set("status", params.status);
    if (params?.eventType) qs.set("eventType", params.eventType);
    if (params?.subscriptionId) qs.set("subscriptionId", params.subscriptionId);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return apiRequest<{ deliveries: DeliveryAttempt[] }>(`/api/deliveries${suffix}`);
  },

  retryDelivery: (id: string) =>
    apiRequest<{ delivery: DeliveryAttempt }>(`/api/deliveries/${encodeURIComponent(id)}/retry`, {
      method: "POST"
    }),

  retryAllDlq: () =>
    apiRequest<{ retriedCount: number; deliveries: DeliveryAttempt[] }>("/api/dlq/retry-all", {
      method: "POST"
    }),

  listInbound: () => apiRequest<{ inbound: InboundWebhook[] }>("/api/webhooks/inbound"),

  simulateInbound: (input: {
    eventType: string;
    source: string;
    payload: Record<string, unknown>;
    tamperSignature: boolean;
  }) =>
    fetch("/api/webhooks/inbound/simulate", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${getStoredToken() || ""}`
      },
      body: JSON.stringify(input)
    }).then(async (res) => ({
      status: res.status,
      data: (await res.json()) as {
        accepted: boolean;
        verified: boolean;
        inboundId: string;
        signatureHeader: string;
        reason: string;
      }
    })),

  listAuditLogs: () => apiRequest<{ auditLogs: AuditLog[] }>("/api/audit-logs")
};
