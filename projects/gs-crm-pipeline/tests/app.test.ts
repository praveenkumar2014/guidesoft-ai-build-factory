import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createAppServer } from "../backend/server.js";
import { signRawWebhookBody, signWebhookPayload } from "../backend/shared/security.js";

const TEST_JWT_SECRET = "vitest-gs-crm-pipeline-jwt-secret-32chars";
const TEST_WEBHOOK_SECRET = "vitest-gs-crm-pipeline-webhook-secret-32";

describe("GS CRM & Lead Pipeline Suite — Integration Tests", () => {
  let app: ReturnType<typeof createAppServer>;
  let baseUrl = "";

  let adminToken = "";
  let editorToken = "";
  let viewerToken = "";
  let editorUserId = "";
  let createdDealId = "";

  beforeAll(async () => {
    app = createAppServer({
      dbPath: ":memory:",
      jwtSecret: TEST_JWT_SECRET,
      webhookSecret: TEST_WEBHOOK_SECRET,
      seed: false
    });
    const { port } = await app.start(0, "127.0.0.1");
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterAll(async () => {
    await app.stop();
  });

  async function apiFetch(path: string, init: RequestInit = {}) {
    const res = await fetch(`${baseUrl}${path}`, init);
    const body = await res.json().catch(() => ({}));
    return { status: res.status, body };
  }

  it("returns healthy status on GET /api/health", async () => {
    const res = await apiFetch("/api/health");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(res.body.service).toBe("gs-crm-pipeline");
    expect(res.body.db).toBe("sqlite");
  });

  it("rejects unauthenticated requests to protected endpoints with 401", async () => {
    const checks = await Promise.all([
      apiFetch("/api/auth/me"),
      apiFetch("/api/deals"),
      apiFetch("/api/users"),
      apiFetch("/api/webhooks/events"),
      apiFetch("/api/audit-logs"),
      apiFetch("/api/deals", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Test" })
      })
    ]);

    for (const res of checks) {
      expect(res.status).toBe(401);
    }
  });

  it("handles signup, bootstrap admin, login, and rejects duplicate emails", async () => {
    // User 1 (bootstrap admin)
    const regAdmin = await apiFetch("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@acme-crm.test",
        password: "StrongPassword123!",
        fullName: "Alice Admin"
      })
    });
    expect(regAdmin.status).toBe(201);
    expect(regAdmin.body.user.role).toBe("admin");
    adminToken = regAdmin.body.token;

    // Duplicate email rejected with 409
    const dupRes = await apiFetch("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@acme-crm.test",
        password: "StrongPassword123!",
        fullName: "Duplicate"
      })
    });
    expect(dupRes.status).toBe(409);

    // User 2 (subsequent registration defaults to viewer — cannot escalate)
    const regUser2 = await apiFetch("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "editor@acme-crm.test",
        password: "StrongPassword123!",
        fullName: "Evan Editor",
        role: "admin"
      })
    });
    expect(regUser2.status).toBe(201);
    expect(regUser2.body.user.role).toBe("viewer");
    editorUserId = regUser2.body.user.id;

    // User 3 (remains viewer)
    const regUser3 = await apiFetch("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "viewer@acme-crm.test",
        password: "StrongPassword123!",
        fullName: "Vera Viewer"
      })
    });
    expect(regUser3.status).toBe(201);
    expect(regUser3.body.user.role).toBe("viewer");
    viewerToken = regUser3.body.token;

    // Invalid login returns 401
    const badLogin = await apiFetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@acme-crm.test",
        password: "WrongPassword!"
      })
    });
    expect(badLogin.status).toBe(401);

    // Valid login returns 200
    const goodLogin = await apiFetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "admin@acme-crm.test",
        password: "StrongPassword123!"
      })
    });
    expect(goodLogin.status).toBe(200);
    expect(goodLogin.body.token).toBeTruthy();

    // /api/auth/me returns profile
    const meRes = await apiFetch("/api/auth/me", {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.email).toBe("admin@acme-crm.test");
  });

  it("enforces RBAC permissions across admin, editor, and viewer roles", async () => {
    // Viewer cannot list users or promote roles
    const viewerListUsers = await apiFetch("/api/users", {
      headers: { Authorization: `Bearer ${viewerToken}` }
    });
    expect(viewerListUsers.status).toBe(403);

    // Admin promotes user2 to editor
    const promoteRes = await apiFetch(`/api/users/${editorUserId}/role`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`
      },
      body: JSON.stringify({ role: "editor" })
    });
    expect(promoteRes.status).toBe(200);
    expect(promoteRes.body.user.role).toBe("editor");

    // Re-login user2 to obtain editor JWT
    const editorLogin = await apiFetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "editor@acme-crm.test",
        password: "StrongPassword123!"
      })
    });
    expect(editorLogin.status).toBe(200);
    expect(editorLogin.body.user.role).toBe("editor");
    editorToken = editorLogin.body.token;

    // Viewer cannot create deals (403)
    const viewerCreate = await apiFetch("/api/deals", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${viewerToken}`
      },
      body: JSON.stringify({
        title: "Unauthorized Deal",
        company: "Blocked Inc",
        contactName: "No One",
        contactEmail: "noone@blocked.test",
        valueCents: 100000
      })
    });
    expect(viewerCreate.status).toBe(403);

    // Editor CAN create deals (201)
    const editorCreate = await apiFetch("/api/deals", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${editorToken}`
      },
      body: JSON.stringify({
        title: "Enterprise Telemetry Suite",
        company: "Nova Aerospace",
        contactName: "Capt. Maya Lin",
        contactEmail: "mlin@novaaero.io",
        stage: "new",
        valueCents: 12000000,
        source: "outbound"
      })
    });
    expect(editorCreate.status).toBe(201);
    expect(editorCreate.body.deal.stage).toBe("new");
    expect(editorCreate.body.deal.probability).toBe(15);
    createdDealId = editorCreate.body.deal.id;

    // Editor CANNOT delete deals (403)
    const editorDelete = await apiFetch(`/api/deals/${createdDealId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${editorToken}` }
    });
    expect(editorDelete.status).toBe(403);

    // Editor CANNOT promote roles (403)
    const editorPromote = await apiFetch(`/api/users/${editorUserId}/role`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${editorToken}`
      },
      body: JSON.stringify({ role: "admin" })
    });
    expect(editorPromote.status).toBe(403);
  });

  it("supports Kanban stage transitions, activity notes, filtering, and summary metrics", async () => {
    // Move stage new -> qualified -> proposal
    const toQualified = await apiFetch(`/api/deals/${createdDealId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${editorToken}`
      },
      body: JSON.stringify({ stage: "qualified" })
    });
    expect(toQualified.status).toBe(200);
    expect(toQualified.body.deal.stage).toBe("qualified");
    expect(toQualified.body.deal.probability).toBe(40);

    const toProposal = await apiFetch(`/api/deals/${createdDealId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${editorToken}`
      },
      body: JSON.stringify({ stage: "proposal", probability: 80 })
    });
    expect(toProposal.status).toBe(200);
    expect(toProposal.body.deal.stage).toBe("proposal");
    expect(toProposal.body.deal.probability).toBe(80);

    // Add manual activity note
    const addNote = await apiFetch(`/api/deals/${createdDealId}/activities`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${editorToken}`
      },
      body: JSON.stringify({
        activityType: "call",
        content: "Completed technical architecture call with VP Engineering."
      })
    });
    expect(addNote.status).toBe(201);
    expect(addNote.body.activity.activityType).toBe("call");

    // Viewer can read deal details and timeline
    const detail = await apiFetch(`/api/deals/${createdDealId}`, {
      headers: { Authorization: `Bearer ${viewerToken}` }
    });
    expect(detail.status).toBe(200);
    expect(detail.body.activities.length).toBeGreaterThanOrEqual(4); // initial + 2 stage_change + 1 call
    expect(
      detail.body.activities.some((a: { activityType: string }) => a.activityType === "stage_change")
    ).toBe(true);

    // Filter by stage & search
    const listFiltered = await apiFetch("/api/deals?stage=proposal&search=Nova", {
      headers: { Authorization: `Bearer ${viewerToken}` }
    });
    expect(listFiltered.status).toBe(200);
    expect(listFiltered.body.deals.length).toBe(1);
    expect(listFiltered.body.summary.totalValueCents).toBe(12000000);
    expect(listFiltered.body.summary.weightedValueCents).toBe(9600000);
  });

  it("returns 400 validation errors for invalid payloads", async () => {
    const invalidDeal = await apiFetch("/api/deals", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${editorToken}`
      },
      body: JSON.stringify({
        title: "X",
        company: "Bad Co",
        contactName: "Sam",
        contactEmail: "not-an-email",
        valueCents: -500,
        probability: 150
      })
    });
    expect(invalidDeal.status).toBe(400);

    const invalidStage = await apiFetch(`/api/deals/${createdDealId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${editorToken}`
      },
      body: JSON.stringify({ stage: "invalid_stage" })
    });
    expect(invalidStage.status).toBe(400);
  });

  it("verifies HMAC-SHA256 inbound lead webhooks (401 on invalid, 202 on valid)", async () => {
    const leadPayload = JSON.stringify({
      company: "Helios Robotics",
      contactName: "Tariq Al-Mansoor",
      contactEmail: "tariq@heliosrobotics.ai",
      estimatedValueCents: 5500000,
      source: "partner-portal",
      notes: "Requested pricing for 200 seats"
    });

    // Missing signature -> 401
    const missingSigRes = await apiFetch("/api/webhooks/inbound-lead", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: leadPayload
    });
    expect(missingSigRes.status).toBe(401);

    // Tampered signature -> 401
    const badSigRes = await apiFetch("/api/webhooks/inbound-lead", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Webhook-Signature": "sha256=" + "f".repeat(64),
        "X-Webhook-Timestamp": String(Math.floor(Date.now() / 1000))
      },
      body: leadPayload
    });
    expect(badSigRes.status).toBe(401);

    // Valid timestamped HMAC-SHA256 signature -> 202
    const signed = signWebhookPayload(leadPayload, TEST_WEBHOOK_SECRET);
    const validRes = await apiFetch("/api/webhooks/inbound-lead", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Webhook-Signature": signed.signature,
        "X-Webhook-Timestamp": signed.timestamp
      },
      body: leadPayload
    });
    expect(validRes.status).toBe(202);
    expect(validRes.body.status).toBe("accepted");
    expect(validRes.body.deal.stage).toBe("new");
    expect(validRes.body.deal.company).toBe("Helios Robotics");

    // Valid raw-body HMAC-SHA256 signature (without timestamp header) -> 202
    const secondPayload = JSON.stringify({
      company: "Orbital Grid",
      contactName: "Nina Varma",
      contactEmail: "nina@orbitalgrid.io",
      estimatedValueCents: 1800000
    });
    const rawSig = signRawWebhookBody(secondPayload, TEST_WEBHOOK_SECRET);
    const rawValidRes = await apiFetch("/api/webhooks/inbound-lead", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Webhook-Signature": rawSig
      },
      body: secondPayload
    });
    expect(rawValidRes.status).toBe(202);

    // Check webhook events inspector
    const eventsRes = await apiFetch("/api/webhooks/events", {
      headers: { Authorization: `Bearer ${viewerToken}` }
    });
    expect(eventsRes.status).toBe(200);
    expect(eventsRes.body.events.length).toBe(4);
    expect(eventsRes.body.events.filter((e: { signatureValid: boolean }) => e.signatureValid).length).toBe(2);
    expect(eventsRes.body.events.filter((e: { signatureValid: boolean }) => !e.signatureValid).length).toBe(2);
  });

  it("allows admin to delete deals and records audit logs", async () => {
    const delRes = await apiFetch(`/api/deals/${createdDealId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    expect(delRes.status).toBe(200);
    expect(delRes.body.deleted).toBe(true);

    const afterDel = await apiFetch(`/api/deals/${createdDealId}`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    expect(afterDel.status).toBe(404);

    const auditRes = await apiFetch("/api/audit-logs", {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    expect(auditRes.status).toBe(200);
    expect(auditRes.body.logs.some((l: { action: string }) => l.action === "deal.deleted")).toBe(
      true
    );
  });
});
