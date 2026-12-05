import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAppServer, type AppServerInstance } from "../backend/server";
import { signWebhookPayload } from "../backend/shared/security";

const TEST_JWT_SECRET = "test-jwt-secret-gs-support-desk-32bytes";
const TEST_WEBHOOK_SECRET = "test-webhook-secret-gs-support-desk-32bytes";

describe("GS Support Desk & SLA Ticketing Integration Suite", () => {
  let app: AppServerInstance;
  let baseUrl: string;

  let adminToken = "";
  let editorToken = "";
  let viewerToken = "";
  let registeredViewerToken = "";
  let registeredViewerId = "";

  beforeAll(async () => {
    app = createAppServer({
      dbPath: ":memory:",
      seedDemo: true,
      jwtSecret: TEST_JWT_SECRET,
      webhookSecret: TEST_WEBHOOK_SECRET
    });
    const bound = await app.listen(0, "127.0.0.1");
    baseUrl = bound.url;
  });

  afterAll(async () => {
    await app.close();
  });

  async function api(path: string, init: RequestInit = {}, token?: string) {
    const headers = new Headers(init.headers);
    if (init.body && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }
    if (token) {
      headers.set("authorization", `Bearer ${token}`);
    }
    const res = await fetch(`${baseUrl}${path}`, { ...init, headers });
    const body = (await res.json().catch(() => ({}))) as Record<string, any>;
    return { status: res.status, body };
  }

  it("1. Health check returns 200 ok", async () => {
    const res = await api("/api/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(res.body.service).toBe("gs-support-desk");
  });

  it("2. Rejects unauthenticated requests with 401", async () => {
    const tickets = await api("/api/tickets");
    const me = await api("/api/auth/me");
    const policies = await api("/api/sla-policies");
    const events = await api("/api/webhooks/events");

    expect(tickets.status).toBe(401);
    expect(me.status).toBe(401);
    expect(policies.status).toBe(401);
    expect(events.status).toBe(401);
  });

  it("3. Supports signup (fail-closed viewer role) and login for all RBAC personas", async () => {
    const reg = await api("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({
        email: "new.requester@example.com",
        name: "New Requester",
        password: "StrongPassword123!",
        role: "admin" // Should be ignored server-side
      })
    });
    expect(reg.status).toBe(201);
    expect(reg.body.user.role).toBe("viewer");
    expect(typeof reg.body.token).toBe("string");
    registeredViewerToken = reg.body.token;
    registeredViewerId = reg.body.user.id;

    // Duplicate registration rejected with 409
    const dup = await api("/api/auth/register", {
      method: "POST",
      body: JSON.stringify({
        email: "new.requester@example.com",
        name: "Duplicate",
        password: "StrongPassword123!"
      })
    });
    expect(dup.status).toBe(409);

    const adminLogin = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "admin@gs-support.local", password: "AdminPass123!" })
    });
    expect(adminLogin.status).toBe(200);
    expect(adminLogin.body.user.role).toBe("admin");
    adminToken = adminLogin.body.token;

    const editorLogin = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "agent@gs-support.local", password: "AgentPass123!" })
    });
    expect(editorLogin.status).toBe(200);
    expect(editorLogin.body.user.role).toBe("editor");
    editorToken = editorLogin.body.token;

    const viewerLogin = await api("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email: "viewer@gs-support.local", password: "ViewerPass123!" })
    });
    expect(viewerLogin.status).toBe(200);
    expect(viewerLogin.body.user.role).toBe("viewer");
    viewerToken = viewerLogin.body.token;

    const meRes = await api("/api/auth/me", {}, registeredViewerToken);
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.email).toBe("new.requester@example.com");
  });

  it("4. Validates ticket creation, SLA calculation, and 400 validation errors", async () => {
    const bad = await api(
      "/api/tickets",
      {
        method: "POST",
        body: JSON.stringify({ subject: "Hi", description: "Too short" })
      },
      viewerToken
    );
    expect(bad.status).toBe(400);

    const created = await api(
      "/api/tickets",
      {
        method: "POST",
        body: JSON.stringify({
          subject: "API gateway returning 504 on /v2/invoices",
          description: "Multiple EU enterprise customers reporting gateway timeouts since 09:15 UTC.",
          priority: "high",
          category: "infrastructure"
        })
      },
      viewerToken
    );
    expect(created.status).toBe(201);
    expect(created.body.ticket.status).toBe("open");
    expect(created.body.ticket.priority).toBe("high");
    expect(created.body.ticket.ticketNumber).toMatch(/^GS-/);

    const createdMs = Date.parse(created.body.ticket.createdAt);
    const firstDueMs = Date.parse(created.body.ticket.firstResponseDueAt);
    const resDueMs = Date.parse(created.body.ticket.resolutionDueAt);
    expect(Math.round((firstDueMs - createdMs) / 60_000)).toBe(60);
    expect(Math.round((resDueMs - createdMs) / 60_000)).toBe(480);

    const listFiltered = await api("/api/tickets?priority=high&search=invoices", {}, viewerToken);
    expect(listFiltered.status).toBe(200);
    expect(listFiltered.body.tickets.length).toBeGreaterThanOrEqual(1);
    expect(listFiltered.body.tickets[0].id).toBe(created.body.ticket.id);
  });

  it("5. Enforces RBAC & public vs internal comments visibility", async () => {
    const created = await api(
      "/api/tickets",
      {
        method: "POST",
        body: JSON.stringify({
          subject: "RBAC comment & transition verification ticket",
          description: "Testing public vs internal note isolation and role permissions.",
          priority: "normal",
          category: "general"
        })
      },
      viewerToken
    );
    const ticketId = created.body.ticket.id as string;

    // Viewer can post public comment
    const viewerPublic = await api(
      `/api/tickets/${ticketId}/comments`,
      {
        method: "POST",
        body: JSON.stringify({ body: "Customer follow-up details attached.", visibility: "public" })
      },
      viewerToken
    );
    expect(viewerPublic.status).toBe(201);

    // Viewer CANNOT post internal note
    const viewerInternal = await api(
      `/api/tickets/${ticketId}/comments`,
      {
        method: "POST",
        body: JSON.stringify({ body: "Attempting internal note as viewer", visibility: "internal" })
      },
      viewerToken
    );
    expect(viewerInternal.status).toBe(403);

    // Editor posts an internal note AND a public reply
    const editorInternal = await api(
      `/api/tickets/${ticketId}/comments`,
      {
        method: "POST",
        body: JSON.stringify({ body: "Internal SRE root cause: stale DNS TTL.", visibility: "internal" })
      },
      editorToken
    );
    expect(editorInternal.status).toBe(201);

    const editorPublic = await api(
      `/api/tickets/${ticketId}/comments`,
      {
        method: "POST",
        body: JSON.stringify({ body: "We are investigating and will update shortly.", visibility: "public" })
      },
      editorToken
    );
    expect(editorPublic.status).toBe(201);

    // Viewer only sees the 2 public comments (internal note is hidden)
    const viewerComments = await api(`/api/tickets/${ticketId}/comments`, {}, viewerToken);
    expect(viewerComments.status).toBe(200);
    expect(viewerComments.body.comments.length).toBe(2);
    expect(viewerComments.body.comments.every((c: any) => c.visibility === "public")).toBe(true);

    // Editor sees all 3 comments including internal note
    const editorComments = await api(`/api/tickets/${ticketId}/comments`, {}, editorToken);
    expect(editorComments.status).toBe(200);
    expect(editorComments.body.comments.length).toBe(3);

    // Viewer cannot mutate ticket status or delete
    expect(
      (
        await api(
          `/api/tickets/${ticketId}`,
          { method: "PATCH", body: JSON.stringify({ status: "pending" }) },
          viewerToken
        )
      ).status
    ).toBe(403);
    expect((await api(`/api/tickets/${ticketId}`, { method: "DELETE" }, viewerToken)).status).toBe(403);
    expect((await api("/api/webhooks/events", {}, viewerToken)).status).toBe(403);

    // Editor cannot delete ticket or update SLA policies
    expect((await api(`/api/tickets/${ticketId}`, { method: "DELETE" }, editorToken)).status).toBe(403);
    expect(
      (
        await api(
          "/api/sla-policies/urgent",
          { method: "PATCH", body: JSON.stringify({ firstResponseMinutes: 10 }) },
          editorToken
        )
      ).status
    ).toBe(403);

    // Editor transitions open -> pending -> resolved -> closed, and invalid resolved -> pending returns 400
    expect(
      (
        await api(
          `/api/tickets/${ticketId}`,
          { method: "PATCH", body: JSON.stringify({ status: "pending" }) },
          editorToken
        )
      ).status
    ).toBe(200);
    const resolved = await api(
      `/api/tickets/${ticketId}`,
      { method: "PATCH", body: JSON.stringify({ status: "resolved" }) },
      editorToken
    );
    expect(resolved.status).toBe(200);
    expect(resolved.body.ticket.resolvedAt).toBeTruthy();

    const invalidTransition = await api(
      `/api/tickets/${ticketId}`,
      { method: "PATCH", body: JSON.stringify({ status: "pending" }) },
      editorToken
    );
    expect(invalidTransition.status).toBe(400);

    const closed = await api(
      `/api/tickets/${ticketId}`,
      { method: "PATCH", body: JSON.stringify({ status: "closed" }) },
      editorToken
    );
    expect(closed.status).toBe(200);

    // Admin can update SLA policy, promote user role, and delete ticket
    const policyUpd = await api(
      "/api/sla-policies/urgent",
      { method: "PATCH", body: JSON.stringify({ firstResponseMinutes: 10 }) },
      adminToken
    );
    expect(policyUpd.status).toBe(200);
    expect(policyUpd.body.policy.firstResponseMinutes).toBe(10);

    const rolePromote = await api(
      `/api/auth/users/${registeredViewerId}/role`,
      { method: "PATCH", body: JSON.stringify({ role: "editor" }) },
      adminToken
    );
    expect(rolePromote.status).toBe(200);
    expect(rolePromote.body.user.role).toBe("editor");

    const deleted = await api(`/api/tickets/${ticketId}`, { method: "DELETE" }, adminToken);
    expect(deleted.status).toBe(200);
    expect(deleted.body.deleted).toBe(true);
  });

  it("6. Verifies HMAC-SHA256 escalation webhook (401 invalid/stale vs 202 valid & idempotent)", async () => {
    const created = await api(
      "/api/tickets",
      {
        method: "POST",
        body: JSON.stringify({
          subject: "Webhook escalation target ticket",
          description: "Ticket used to verify HMAC-SHA256 inbound and outbound escalations.",
          priority: "normal",
          category: "webhooks"
        })
      },
      viewerToken
    );
    const ticketId = created.body.ticket.id as string;

    // Outbound escalation trigger by editor
    const outbound = await api(
      `/api/tickets/${ticketId}/escalate`,
      { method: "POST", body: JSON.stringify({ reason: "Customer SLA risk" }) },
      editorToken
    );
    expect(outbound.status).toBe(202);
    expect(outbound.body.escalated).toBe(true);
    expect(outbound.body.ticket.escalationCount).toBe(1);

    const payload = JSON.stringify({
      event: "ticket.priority_bump",
      ticketId,
      reason: "PagerDuty ack escalated",
      escalatedBy: "pagerduty-relay",
      bumpPriority: true
    });

    // Missing signature -> 401
    const missingSig = await api("/api/webhooks/escalation", {
      method: "POST",
      body: payload
    });
    expect(missingSig.status).toBe(401);

    // Invalid signature -> 401
    const badSig = await api("/api/webhooks/escalation", {
      method: "POST",
      headers: {
        "x-gs-signature": "sha256=" + "f".repeat(64),
        "x-gs-timestamp": String(Math.floor(Date.now() / 1000))
      },
      body: payload
    });
    expect(badSig.status).toBe(401);

    // Stale timestamp (> 5 minutes old) -> 401
    const staleTs = Math.floor(Date.now() / 1000) - 900;
    const staleSigned = signWebhookPayload(payload, staleTs, TEST_WEBHOOK_SECRET);
    const staleRes = await api("/api/webhooks/escalation", {
      method: "POST",
      headers: {
        "x-gs-signature": staleSigned.signature,
        "x-gs-timestamp": staleSigned.timestamp
      },
      body: payload
    });
    expect(staleRes.status).toBe(401);

    // Valid HMAC-SHA256 signature -> 202 Accepted and priority bumped normal -> high
    const deliveryId = crypto.randomUUID();
    const validSigned = signWebhookPayload(payload, Math.floor(Date.now() / 1000), TEST_WEBHOOK_SECRET);
    const validRes = await api("/api/webhooks/escalation", {
      method: "POST",
      headers: {
        "x-gs-signature": validSigned.signature,
        "x-gs-timestamp": validSigned.timestamp,
        "x-gs-delivery-id": deliveryId
      },
      body: payload
    });
    expect(validRes.status).toBe(202);
    expect(validRes.body.accepted).toBe(true);
    expect(validRes.body.duplicate).toBe(false);
    expect(validRes.body.ticket.priority).toBe("high");
    expect(validRes.body.ticket.escalationCount).toBe(2);

    // Idempotent duplicate delivery returns 202 duplicate: true without bumping again
    const dupRes = await api("/api/webhooks/escalation", {
      method: "POST",
      headers: {
        "x-gs-signature": validSigned.signature,
        "x-gs-timestamp": validSigned.timestamp,
        "x-gs-delivery-id": deliveryId
      },
      body: payload
    });
    expect(dupRes.status).toBe(202);
    expect(dupRes.body.duplicate).toBe(true);

    // SLA breach scan executes cleanly
    const scanRes = await api("/api/sla/scan", { method: "POST", body: JSON.stringify({}) }, editorToken);
    expect(scanRes.status).toBe(200);
    expect(typeof scanRes.body.escalatedCount).toBe("number");
  });
});
