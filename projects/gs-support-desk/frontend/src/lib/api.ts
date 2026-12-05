export type Role = "admin" | "editor" | "viewer";
export type TicketPriority = "urgent" | "high" | "normal" | "low";
export type TicketStatus = "open" | "pending" | "resolved" | "closed";
export type CommentVisibility = "public" | "internal";
export type SlaHealth = "met" | "healthy" | "at_risk" | "breached";

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  createdAt?: string;
}

export interface Ticket {
  id: string;
  ticketNumber: string;
  subject: string;
  description: string;
  status: TicketStatus;
  priority: TicketPriority;
  category: string;
  requesterId: string;
  requesterEmail: string;
  assigneeId: string | null;
  assigneeName: string | null;
  firstResponseDueAt: string;
  resolutionDueAt: string;
  firstRespondedAt: string | null;
  resolvedAt: string | null;
  escalatedAt: string | null;
  escalationCount: number;
  createdAt: string;
  updatedAt: string;
  slaHealth: {
    firstResponseState: SlaHealth;
    resolutionState: SlaHealth;
    overallState: SlaHealth;
    remainingResolutionMinutes: number;
  };
}

export interface TicketComment {
  id: string;
  ticketId: string;
  authorId: string;
  authorName: string;
  authorRole: Role;
  visibility: CommentVisibility;
  body: string;
  createdAt: string;
}

export interface SlaPolicy {
  priority: TicketPriority;
  label: string;
  firstResponseMinutes: number;
  resolutionMinutes: number;
  escalationAfterMinutes: number;
  updatedAt: string;
}

export interface WebhookEvent {
  id: string;
  deliveryId: string;
  direction: "outbound" | "inbound";
  eventType: string;
  ticketId: string | null;
  targetUrl: string | null;
  signature: string;
  payloadJson: string;
  statusCode: number;
  verified: boolean;
  errorMessage: string | null;
  createdAt: string;
}

export interface AuditLog {
  id: string;
  actorId: string | null;
  actorEmail: string | null;
  actorRole: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  detailsJson: string;
  createdAt: string;
}

export interface TicketSummary {
  total: number;
  open: number;
  pending: number;
  resolved: number;
  closed: number;
  breached: number;
  atRisk: number;
}

const TOKEN_STORAGE_KEY = "gs_support_desk_token";

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) localStorage.setItem(TOKEN_STORAGE_KEY, token);
  else localStorage.removeItem(TOKEN_STORAGE_KEY);
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(init.headers);
  if (!headers.has("content-type") && init.body) {
    headers.set("content-type", "application/json");
  }
  if (token && !headers.has("authorization")) {
    headers.set("authorization", `Bearer ${token}`);
  }

  const res = await fetch(path, { ...init, headers });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    throw new Error(data.error || `HTTP ${res.status}`);
  }
  return data;
}

export const apiClient = {
  health: () => request<{ status: string; service: string; timestamp: string }>("/api/health"),

  register: (body: { email: string; name: string; password: string }) =>
    request<{ token: string; user: AuthUser }>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify(body)
    }),

  login: (body: { email: string; password: string }) =>
    request<{ token: string; user: AuthUser }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify(body)
    }),

  me: () => request<{ user: AuthUser }>("/api/auth/me"),

  listUsers: () => request<{ users: AuthUser[] }>("/api/auth/users"),

  updateUserRole: (id: string, role: Role) =>
    request<{ user: AuthUser }>(`/api/auth/users/${encodeURIComponent(id)}/role`, {
      method: "PATCH",
      body: JSON.stringify({ role })
    }),

  listTickets: (filters?: { status?: string; priority?: string; slaState?: string; search?: string }) => {
    const params = new URLSearchParams();
    if (filters?.status && filters.status !== "all") params.set("status", filters.status);
    if (filters?.priority && filters.priority !== "all") params.set("priority", filters.priority);
    if (filters?.slaState && filters.slaState !== "all") params.set("slaState", filters.slaState);
    if (filters?.search) params.set("search", filters.search);
    const qs = params.toString();
    return request<{ tickets: Ticket[]; total: number; summary: TicketSummary }>(
      `/api/tickets${qs ? `?${qs}` : ""}`
    );
  },

  getTicket: (id: string) =>
    request<{ ticket: Ticket; comments: TicketComment[] }>(`/api/tickets/${encodeURIComponent(id)}`),

  createTicket: (body: {
    subject: string;
    description: string;
    priority: TicketPriority;
    category: string;
    assigneeId?: string | null;
  }) =>
    request<{ ticket: Ticket }>("/api/tickets", {
      method: "POST",
      body: JSON.stringify(body)
    }),

  updateTicket: (
    id: string,
    body: {
      subject?: string;
      description?: string;
      status?: TicketStatus;
      priority?: TicketPriority;
      category?: string;
      assigneeId?: string | null;
    }
  ) =>
    request<{ ticket: Ticket }>(`/api/tickets/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body)
    }),

  deleteTicket: (id: string) =>
    request<{ deleted: boolean; id: string }>(`/api/tickets/${encodeURIComponent(id)}`, {
      method: "DELETE"
    }),

  addComment: (id: string, body: { body: string; visibility: CommentVisibility }) =>
    request<{ comment: TicketComment }>(`/api/tickets/${encodeURIComponent(id)}/comments`, {
      method: "POST",
      body: JSON.stringify(body)
    }),

  escalateTicket: (id: string, reason: string) =>
    request<{ escalated: boolean; delivery: { deliveryId: string; signature: string }; ticket: Ticket }>(
      `/api/tickets/${encodeURIComponent(id)}/escalate`,
      {
        method: "POST",
        body: JSON.stringify({ reason })
      }
    ),

  listSlaPolicies: () => request<{ policies: SlaPolicy[] }>("/api/sla-policies"),

  updateSlaPolicy: (
    priority: TicketPriority,
    body: {
      label?: string;
      firstResponseMinutes?: number;
      resolutionMinutes?: number;
      escalationAfterMinutes?: number;
    }
  ) =>
    request<{ policy: SlaPolicy }>(`/api/sla-policies/${encodeURIComponent(priority)}`, {
      method: "PATCH",
      body: JSON.stringify(body)
    }),

  runSlaScan: () =>
    request<{ scannedAt: string; escalatedCount: number; escalatedTicketIds: string[] }>("/api/sla/scan", {
      method: "POST",
      body: JSON.stringify({})
    }),

  listWebhookEvents: () => request<{ events: WebhookEvent[] }>("/api/webhooks/events"),

  signWebhookPreview: (rawBody: string) =>
    request<{ signature: string; timestamp: string; deliveryId: string }>("/api/webhooks/sign-preview", {
      method: "POST",
      body: rawBody
    }),

  sendInboundWebhook: async (params: {
    rawBody: string;
    signature: string;
    timestamp: string;
    deliveryId: string;
  }) => {
    const res = await fetch("/api/webhooks/escalation", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-gs-signature": params.signature,
        "x-gs-timestamp": params.timestamp,
        "x-gs-delivery-id": params.deliveryId
      },
      body: params.rawBody
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  },

  listAuditLogs: () => request<{ logs: AuditLog[] }>("/api/audit-logs")
};
