export type Role = "admin" | "editor" | "viewer";
export type Visibility = "private" | "internal" | "public";
export type DocStatus = "draft" | "review" | "published" | "archived";

export interface User {
  id: string;
  email: string;
  name: string;
  role: Role;
  createdAt: string;
}

export interface Collection {
  id: string;
  title: string;
  slug: string;
  description: string;
  visibility: Visibility;
  color: string;
  icon: string;
  documentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentItem {
  id: string;
  collectionId: string;
  collectionTitle: string;
  title: string;
  slug: string;
  summary: string;
  contentMd: string;
  tags: string[];
  status: DocStatus;
  revision: number;
  attachmentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentRevision {
  id: string;
  documentId: string;
  revision: number;
  title: string;
  contentMd: string;
  changeNote: string;
  createdAt: string;
}

export interface DocAttachment {
  id: string;
  documentId: string;
  bucket: string;
  objectKey: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  checksumSha256: string;
  createdAt: string;
}

export interface WebhookDelivery {
  id: string;
  direction: "inbound" | "outbound";
  eventType: string;
  targetUrl: string;
  idempotencyKey: string;
  signature: string;
  statusCode: number;
  status: string;
  payload: string;
  responseNote: string;
  createdAt: string;
}

export interface AuditLog {
  id: string;
  actorId: string | null;
  actorEmail: string;
  action: string;
  resourceType: string;
  resourceId: string;
  details: string;
  createdAt: string;
}

const TOKEN_KEY = "gs_kv_token";

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string> | undefined)
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(path, { ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.message || data.error || `HTTP ${res.status}`);
  }
  return data as T;
}

export const api = {
  health: () => apiFetch<{ status: string; minioBucket: string }>("/api/health"),

  register: (body: { email: string; name: string; password: string }) =>
    apiFetch<{ token: string; user: User }>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify(body)
    }),

  login: (body: { email: string; password: string }) =>
    apiFetch<{ token: string; user: User }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify(body)
    }),

  me: () => apiFetch<{ user: User }>("/api/auth/me"),

  listUsers: () => apiFetch<{ users: User[] }>("/api/users"),

  updateUserRole: (id: string, role: Role) =>
    apiFetch<{ user: User }>(`/api/users/${encodeURIComponent(id)}/role`, {
      method: "PATCH",
      body: JSON.stringify({ role })
    }),

  listCollections: () => apiFetch<{ collections: Collection[] }>("/api/collections"),

  createCollection: (body: {
    title: string;
    description: string;
    visibility: Visibility;
    color: string;
  }) =>
    apiFetch<{ collection: Collection }>("/api/collections", {
      method: "POST",
      body: JSON.stringify(body)
    }),

  deleteCollection: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/collections/${encodeURIComponent(id)}`, {
      method: "DELETE"
    }),

  listDocuments: (params: { q?: string; tag?: string; collectionId?: string; status?: string }) => {
    const sp = new URLSearchParams();
    if (params.q) sp.set("q", params.q);
    if (params.tag) sp.set("tag", params.tag);
    if (params.collectionId) sp.set("collectionId", params.collectionId);
    if (params.status) sp.set("status", params.status);
    const qs = sp.toString();
    return apiFetch<{ documents: DocumentItem[]; allTags: string[] }>(
      `/api/documents${qs ? `?${qs}` : ""}`
    );
  },

  getDocument: (id: string) =>
    apiFetch<{
      document: DocumentItem;
      revisions: DocumentRevision[];
      attachments: DocAttachment[];
    }>(`/api/documents/${encodeURIComponent(id)}`),

  createDocument: (body: {
    collectionId: string;
    title: string;
    summary: string;
    contentMd: string;
    tags: string[];
    status: DocStatus;
    changeNote?: string;
  }) =>
    apiFetch<{ document: DocumentItem }>("/api/documents", {
      method: "POST",
      body: JSON.stringify(body)
    }),

  updateDocument: (
    id: string,
    body: {
      collectionId?: string;
      title?: string;
      summary?: string;
      contentMd?: string;
      tags?: string[];
      status?: DocStatus;
      changeNote?: string;
    }
  ) =>
    apiFetch<{ document: DocumentItem }>(`/api/documents/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body)
    }),

  deleteDocument: (id: string) =>
    apiFetch<{ deleted: boolean }>(`/api/documents/${encodeURIComponent(id)}`, {
      method: "DELETE"
    }),

  addAttachment: (
    documentId: string,
    body: {
      objectKey: string;
      filename: string;
      contentType: string;
      sizeBytes: number;
      checksumSha256: string;
    }
  ) =>
    apiFetch<{ attachment: DocAttachment }>(
      `/api/documents/${encodeURIComponent(documentId)}/attachments`,
      {
        method: "POST",
        body: JSON.stringify(body)
      }
    ),

  deleteAttachment: (documentId: string, attachmentId: string) =>
    apiFetch<{ deleted: boolean }>(
      `/api/documents/${encodeURIComponent(documentId)}/attachments/${encodeURIComponent(attachmentId)}`,
      { method: "DELETE" }
    ),

  listWebhookDeliveries: () =>
    apiFetch<{ deliveries: WebhookDelivery[] }>("/api/webhooks/deliveries"),

  dispatchOutboundWebhook: (body: {
    targetUrl: string;
    eventType: "doc.published" | "doc.updated" | "collection.synced";
    documentId: string;
  }) =>
    apiFetch<{ delivery: WebhookDelivery & { timestamp: string } }>("/api/webhooks/dispatch", {
      method: "POST",
      body: JSON.stringify(body)
    }),

  listAuditLogs: () => apiFetch<{ logs: AuditLog[] }>("/api/audit-logs")
};
