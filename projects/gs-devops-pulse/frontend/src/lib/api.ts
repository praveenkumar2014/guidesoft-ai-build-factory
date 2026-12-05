export type Role = "admin" | "editor" | "viewer";
export type MonitorStatus = "up" | "degraded" | "down";
export type IncidentSeverity = "critical" | "high" | "medium" | "low";
export type IncidentStatus = "open" | "acknowledged" | "resolved";

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  createdAt?: string;
}

export interface Monitor {
  id: string;
  name: string;
  url: string;
  method: "GET" | "POST" | "HEAD";
  region: "us-east" | "us-west" | "eu-west" | "ap-south";
  intervalSeconds: number;
  timeoutMs: number;
  expectedStatus: number;
  status: MonitorStatus;
  lastLatencyMs: number;
  uptimePct: number;
  isPublic: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface UptimeCheck {
  id: string;
  monitorId: string;
  statusCode: number;
  latencyMs: number;
  ok: boolean;
  region: string;
  errorMessage: string | null;
  checkedAt: string;
}

export interface IncidentEvent {
  id: string;
  incidentId: string;
  actorEmail: string;
  eventType: string;
  message: string;
  createdAt: string;
}

export interface Incident {
  id: string;
  monitorId: string | null;
  monitorName: string | null;
  title: string;
  description: string;
  severity: IncidentSeverity;
  status: IncidentStatus;
  source: "manual" | "probe" | "webhook";
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
  events: IncidentEvent[];
}

export interface PublicStatusSummary {
  overallStatus: "operational" | "degraded" | "major_outage";
  avgUptimePct: number;
  totalPublicMonitors: number;
  activeIncidentCount: number;
  monitors: Monitor[];
  activeIncidents: Incident[];
  generatedAt: string;
}

export interface MetricsSummary {
  totalMonitors: number;
  upMonitors: number;
  degradedMonitors: number;
  downMonitors: number;
  avgUptimePct: number;
  avgLatencyMs: number;
  p50LatencyMs: number;
  p95LatencyMs: number;
  openIncidents: number;
  acknowledgedIncidents: number;
  resolvedIncidents: number;
  recentChecks: Array<{
    id: string;
    monitorName: string;
    latencyMs: number;
    statusCode: number;
    ok: boolean;
    checkedAt: string;
  }>;
}

export interface WebhookDelivery {
  id: string;
  direction: "inbound" | "outbound";
  eventType: string;
  deliveryId: string | null;
  endpointUrl: string;
  signature: string;
  status: string;
  httpStatus: number;
  payloadJson: string;
  verified: boolean;
  errorMessage: string | null;
  createdAt: string;
}

const TOKEN_STORAGE_KEY = "gs_devops_pulse_token";

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(init.headers);
  if (!headers.has("Content-Type") && init.body) {
    headers.set("Content-Type", "application/json");
  }
  if (token && !headers.has("Authorization")) {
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
    throw new Error((data.error as string) || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getPublicStatus: () => request<PublicStatusSummary>("/api/status/public"),

  register: (payload: { email: string; name: string; password: string }) =>
    request<{ token: string; user: User }>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  login: (payload: { email: string; password: string }) =>
    request<{ token: string; user: User }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  me: () => request<{ user: User }>("/api/auth/me"),

  listUsers: () => request<{ users: User[] }>("/api/auth/users"),

  createUser: (payload: { email: string; name: string; password: string; role: Role }) =>
    request<{ user: User }>("/api/auth/users", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  updateUserRole: (id: string, role: Role) =>
    request<{ user: User }>(`/api/auth/users/${id}/role`, {
      method: "PATCH",
      body: JSON.stringify({ role })
    }),

  seedDemo: () => request<{ seeded: boolean }>("/api/demo/seed", { method: "POST" }),

  listMonitors: (filters?: { status?: string; region?: string; search?: string }) => {
    const params = new URLSearchParams();
    if (filters?.status) params.set("status", filters.status);
    if (filters?.region) params.set("region", filters.region);
    if (filters?.search) params.set("search", filters.search);
    const qs = params.toString();
    return request<{ monitors: Monitor[] }>(`/api/monitors${qs ? `?${qs}` : ""}`);
  },

  createMonitor: (payload: {
    name: string;
    url: string;
    method: "GET" | "POST" | "HEAD";
    region: "us-east" | "us-west" | "eu-west" | "ap-south";
    intervalSeconds: number;
    timeoutMs: number;
    expectedStatus: number;
    isPublic: boolean;
  }) =>
    request<{ monitor: Monitor }>("/api/monitors", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  updateMonitor: (
    id: string,
    payload: Partial<{
      name: string;
      url: string;
      method: "GET" | "POST" | "HEAD";
      region: "us-east" | "us-west" | "eu-west" | "ap-south";
      intervalSeconds: number;
      timeoutMs: number;
      expectedStatus: number;
      status: MonitorStatus;
      isPublic: boolean;
    }>
  ) =>
    request<{ monitor: Monitor }>(`/api/monitors/${id}`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),

  deleteMonitor: (id: string) =>
    request<{ deleted: boolean; id: string }>(`/api/monitors/${id}`, { method: "DELETE" }),

  runCheck: (id: string, payload: { simulateStatus: MonitorStatus; latencyMs?: number }) =>
    request<{ check: UptimeCheck; monitor: Monitor; autoIncidentId: string | null }>(`/api/monitors/${id}/check`, {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  getMonitorChecks: (id: string) =>
    request<{ monitor: Monitor; metrics: { avg: number; p50: number; p95: number }; checks: UptimeCheck[] }>(
      `/api/monitors/${id}/checks`
    ),

  getMetricsSummary: () => request<MetricsSummary>("/api/metrics/summary"),

  listIncidents: (filters?: { status?: string; severity?: string }) => {
    const params = new URLSearchParams();
    if (filters?.status) params.set("status", filters.status);
    if (filters?.severity) params.set("severity", filters.severity);
    const qs = params.toString();
    return request<{ incidents: Incident[] }>(`/api/incidents${qs ? `?${qs}` : ""}`);
  },

  createIncident: (payload: {
    monitorId?: string | null;
    title: string;
    description: string;
    severity: IncidentSeverity;
  }) =>
    request<{ incident: Incident }>("/api/incidents", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  acknowledgeIncident: (id: string, note?: string) =>
    request<{ incident: Incident }>(`/api/incidents/${id}/acknowledge`, {
      method: "POST",
      body: JSON.stringify({ note })
    }),

  resolveIncident: (id: string, note?: string) =>
    request<{ incident: Incident }>(`/api/incidents/${id}/resolve`, {
      method: "POST",
      body: JSON.stringify({ note })
    }),

  listWebhookDeliveries: () => request<{ deliveries: WebhookDelivery[] }>("/api/webhooks/deliveries"),

  dispatchTestWebhook: (payload: {
    eventType: "monitor.down" | "monitor.degraded" | "monitor.recovered" | "alert.fired";
    monitorId?: string;
    severity: IncidentSeverity;
    title: string;
    description: string;
  }) =>
    request<{ accepted: boolean; deliveryId: string; timestamp: string; signature: string; incidentId: string }>(
      "/api/webhooks/test-dispatch",
      {
        method: "POST",
        body: JSON.stringify(payload)
      }
    )
};
