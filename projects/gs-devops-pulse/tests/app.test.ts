import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createPulseServer, type PulseServerInstance } from "../backend/server.ts";
import { signWebhookPayload } from "../backend/shared/security.ts";

const TEST_JWT_SECRET = "test-jwt-secret-gs-devops-pulse-0123456789abcdef";
const TEST_WEBHOOK_SECRET = "test-webhook-secret-gs-devops-pulse-0123456789";

describe("GS DevOps Uptime & Incident Pulse Integration Suite", () => {
  let instance: PulseServerInstance;
  let baseUrl: string;
  let tempDir: string;

  let adminToken = "";
  let editorToken = "";
  let viewerToken = "";
  let createdMonitorId = "";
  let autoIncidentId = "";

  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "gs-devops-pulse-test-"));
    const dbPath = path.join(tempDir, "test.sqlite");
    instance = createPulseServer({
      dbPath,
      jwtSecret: TEST_JWT_SECRET,
      webhookSecret: TEST_WEBHOOK_SECRET,
      seedDemo: false
    });
    await new Promise<void>((resolve) => {
      instance.server.listen(0, "127.0.0.1", () => resolve());
    });
    const addr = instance.server.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Expected ephemeral TCP port");
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  afterAll(async () => {
    await instance.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("exposes health and public status summary without authentication", async () => {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { status: string; service: string };
    expect(health.status).toBe("ok");
    expect(health.service).toBe("gs-devops-pulse");

    const pubRes = await fetch(`${baseUrl}/api/status/public`);
    expect(pubRes.status).toBe(200);
    const pub = (await pubRes.json()) as { overallStatus: string; totalPublicMonitors: number };
    expect(pub.overallStatus).toBe("operational");
    expect(pub.totalPublicMonitors).toBe(0);
  });

  it("rejects unauthenticated access to protected endpoints with 401", async () => {
    const endpoints = ["/api/auth/me", "/api/monitors", "/api/incidents", "/api/metrics/summary"];
    for (const ep of endpoints) {
      const res = await fetch(`${baseUrl}${ep}`);
      expect(res.status).toBe(401);
    }
  });

  it("bootstraps first user as admin, assigns viewer to subsequent public signup, and verifies login", async () => {
    const adminReg = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "lead-sre@guidesoft.dev",
        name: "Lead SRE",
        password: "StrongPassword!123"
      })
    });
    expect(adminReg.status).toBe(201);
    const adminData = (await adminReg.json()) as { token: string; user: { role: string } };
    expect(adminData.user.role).toBe("admin");
    adminToken = adminData.token;

    const viewerReg = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "observer@guidesoft.dev",
        name: "Observer Viewer",
        password: "ViewerPassword!123"
      })
    });
    expect(viewerReg.status).toBe(201);
    const viewerData = (await viewerReg.json()) as { token: string; user: { role: string } };
    expect(viewerData.user.role).toBe("viewer");
    viewerToken = viewerData.token;

    // Duplicate email returns 409
    const dupRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "observer@guidesoft.dev",
        name: "Dup",
        password: "ViewerPassword!123"
      })
    });
    expect(dupRes.status).toBe(409);

    // Wrong password returns 401
    const badLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "lead-sre@guidesoft.dev", password: "WrongPassword!" })
    });
    expect(badLogin.status).toBe(401);

    // Valid login & /api/auth/me
    const goodLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "lead-sre@guidesoft.dev", password: "StrongPassword!123" })
    });
    expect(goodLogin.status).toBe(200);

    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    expect(meRes.status).toBe(200);
    const me = (await meRes.json()) as { user: { email: string; role: string } };
    expect(me.user.email).toBe("lead-sre@guidesoft.dev");
    expect(me.user.role).toBe("admin");
  });

  it("enforces RBAC across admin, editor, and viewer roles", async () => {
    // Admin provisions an editor account
    const createEditor = await fetch(`${baseUrl}/api/auth/users`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${adminToken}`
      },
      body: JSON.stringify({
        email: "oncall@guidesoft.dev",
        name: "OnCall Editor",
        password: "EditorPassword!123",
        role: "editor"
      })
    });
    expect(createEditor.status).toBe(201);

    const editorLogin = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "oncall@guidesoft.dev", password: "EditorPassword!123" })
    });
    expect(editorLogin.status).toBe(200);
    editorToken = ((await editorLogin.json()) as { token: string }).token;

    // Viewer cannot create monitors or list users
    const viewerCreateMon = await fetch(`${baseUrl}/api/monitors`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${viewerToken}`
      },
      body: JSON.stringify({
        name: "Blocked Viewer Monitor",
        url: "https://blocked.example.com/health"
      })
    });
    expect(viewerCreateMon.status).toBe(403);

    const editorUsers = await fetch(`${baseUrl}/api/auth/users`, {
      headers: { Authorization: `Bearer ${editorToken}` }
    });
    expect(editorUsers.status).toBe(403);
  });

  it("returns 400 validation errors for malformed payloads", async () => {
    const badMonitor = await fetch(`${baseUrl}/api/monitors`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${editorToken}`
      },
      body: JSON.stringify({
        name: "A",
        url: "ftp://invalid-scheme.local"
      })
    });
    expect(badMonitor.status).toBe(400);

    const badIncident = await fetch(`${baseUrl}/api/incidents`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${editorToken}`
      },
      body: JSON.stringify({
        title: "No",
        description: "No",
        severity: "apocalypse"
      })
    });
    expect(badIncident.status).toBe(400);
  });

  it("supports monitor CRUD, uptime probe simulation, latency metrics, and incident workflow", async () => {
    // Editor creates monitor
    const createRes = await fetch(`${baseUrl}/api/monitors`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${editorToken}`
      },
      body: JSON.stringify({
        name: "Payments API",
        url: "https://payments.example.com/health",
        method: "GET",
        region: "us-east",
        intervalSeconds: 30,
        timeoutMs: 3000,
        expectedStatus: 200,
        isPublic: true
      })
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { monitor: { id: string; status: string } };
    createdMonitorId = created.monitor.id;
    expect(created.monitor.status).toBe("up");

    // Viewer can read monitors
    const listRes = await fetch(`${baseUrl}/api/monitors?region=us-east&search=payments`, {
      headers: { Authorization: `Bearer ${viewerToken}` }
    });
    expect(listRes.status).toBe(200);
    const listed = (await listRes.json()) as { monitors: Array<{ id: string }> };
    expect(listed.monitors.some((m) => m.id === createdMonitorId)).toBe(true);

    // Editor updates monitor
    const patchRes = await fetch(`${baseUrl}/api/monitors/${createdMonitorId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${editorToken}`
      },
      body: JSON.stringify({ intervalSeconds: 15 })
    });
    expect(patchRes.status).toBe(200);

    // Simulate healthy then degraded then down probes
    const probeUp = await fetch(`${baseUrl}/api/monitors/${createdMonitorId}/check`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${editorToken}`
      },
      body: JSON.stringify({ simulateStatus: "up", latencyMs: 62 })
    });
    expect(probeUp.status).toBe(200);

    const probeDown = await fetch(`${baseUrl}/api/monitors/${createdMonitorId}/check`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${editorToken}`
      },
      body: JSON.stringify({ simulateStatus: "down", latencyMs: 2200, statusCode: 503 })
    });
    expect(probeDown.status).toBe(200);
    const downData = (await probeDown.json()) as {
      monitor: { status: string; uptimePct: number };
      autoIncidentId: string | null;
    };
    expect(downData.monitor.status).toBe("down");
    expect(downData.monitor.uptimePct).toBeLessThan(100);
    expect(downData.autoIncidentId).toBeTruthy();
    autoIncidentId = downData.autoIncidentId!;

    // Public status summary now reports major_outage
    const pubOutageRes = await fetch(`${baseUrl}/api/status/public`);
    const pubOutage = (await pubOutageRes.json()) as { overallStatus: string; activeIncidentCount: number };
    expect(pubOutage.overallStatus).toBe("major_outage");
    expect(pubOutage.activeIncidentCount).toBe(1);

    // Check latency percentiles & summary
    const checksRes = await fetch(`${baseUrl}/api/monitors/${createdMonitorId}/checks`, {
      headers: { Authorization: `Bearer ${viewerToken}` }
    });
    expect(checksRes.status).toBe(200);
    const checksData = (await checksRes.json()) as { metrics: { p95: number }; checks: unknown[] };
    expect(checksData.checks.length).toBe(3);
    expect(checksData.metrics.p95).toBeGreaterThanOrEqual(62);

    const summaryRes = await fetch(`${baseUrl}/api/metrics/summary`, {
      headers: { Authorization: `Bearer ${viewerToken}` }
    });
    expect(summaryRes.status).toBe(200);
    const summary = (await summaryRes.json()) as { downMonitors: number; openIncidents: number };
    expect(summary.downMonitors).toBe(1);
    expect(summary.openIncidents).toBe(1);

    // Acknowledge and resolve incident
    const ackRes = await fetch(`${baseUrl}/api/incidents/${autoIncidentId}/acknowledge`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${editorToken}`
      },
      body: JSON.stringify({ note: "Investigating upstream gateway" })
    });
    expect(ackRes.status).toBe(200);
    expect(((await ackRes.json()) as { incident: { status: string } }).incident.status).toBe("acknowledged");

    const resolveRes = await fetch(`${baseUrl}/api/incidents/${autoIncidentId}/resolve`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${editorToken}`
      },
      body: JSON.stringify({ note: "Upstream autoscaled and healthy" })
    });
    expect(resolveRes.status).toBe(200);
    const resolved = (await resolveRes.json()) as { incident: { status: string; events: unknown[] } };
    expect(resolved.incident.status).toBe("resolved");
    expect(resolved.incident.events.length).toBe(3);

    // Editor cannot delete monitor (403); Admin can delete (200)
    const editorDel = await fetch(`${baseUrl}/api/monitors/${createdMonitorId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${editorToken}` }
    });
    expect(editorDel.status).toBe(403);

    const adminDel = await fetch(`${baseUrl}/api/monitors/${createdMonitorId}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    expect(adminDel.status).toBe(200);
  });

  it("verifies HMAC-SHA256 alert webhooks, rejects invalid/stale signatures, and enforces delivery idempotency", async () => {
    const payload = JSON.stringify({
      eventType: "alert.fired",
      severity: "critical",
      title: "Edge BGP Flap Detected",
      description: "Packet loss > 4% on eu-west transit link"
    });
    const ts = String(Math.floor(Date.now() / 1000));
    const deliveryId = `dlv_test_${crypto.randomUUID().slice(0, 8)}`;

    // 1. Invalid signature -> 401
    const badSigRes = await fetch(`${baseUrl}/api/webhooks/alerts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-GS-Timestamp": ts,
        "X-GS-Signature": "sha256=0000000000000000000000000000000000000000000000000000000000000000",
        "X-GS-Delivery-Id": deliveryId
      },
      body: payload
    });
    expect(badSigRes.status).toBe(401);

    // 2. Expired timestamp -> 401
    const staleTs = String(Math.floor(Date.now() / 1000) - 900);
    const staleSig = signWebhookPayload(TEST_WEBHOOK_SECRET, staleTs, payload);
    const staleRes = await fetch(`${baseUrl}/api/webhooks/alerts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-GS-Timestamp": staleTs,
        "X-GS-Signature": staleSig
      },
      body: payload
    });
    expect(staleRes.status).toBe(401);

    // 3. Valid HMAC-SHA256 signature -> 202
    const validSig = signWebhookPayload(TEST_WEBHOOK_SECRET, ts, payload);
    const validRes = await fetch(`${baseUrl}/api/webhooks/alerts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-GS-Timestamp": ts,
        "X-GS-Signature": validSig,
        "X-GS-Delivery-Id": deliveryId
      },
      body: payload
    });
    expect(validRes.status).toBe(202);
    const accepted = (await validRes.json()) as { accepted: boolean; deduplicated: boolean; incidentId: string };
    expect(accepted.accepted).toBe(true);
    expect(accepted.deduplicated).toBe(false);
    expect(accepted.incidentId).toBeTruthy();

    // 4. Duplicate delivery ID -> 200 deduplicated
    const replayRes = await fetch(`${baseUrl}/api/webhooks/alerts`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-GS-Timestamp": ts,
        "X-GS-Signature": validSig,
        "X-GS-Delivery-Id": deliveryId
      },
      body: payload
    });
    expect(replayRes.status).toBe(200);
    const replayed = (await replayRes.json()) as { deduplicated: boolean };
    expect(replayed.deduplicated).toBe(true);

    // Audit log contains both rejected and accepted entries
    const deliveriesRes = await fetch(`${baseUrl}/api/webhooks/deliveries`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    expect(deliveriesRes.status).toBe(200);
    const delData = (await deliveriesRes.json()) as { deliveries: Array<{ status: string }> };
    expect(delData.deliveries.some((d) => d.status === "rejected")).toBe(true);
    expect(delData.deliveries.some((d) => d.status === "accepted")).toBe(true);
  });
});
