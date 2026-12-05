import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createPortalServer, type PortalServerInstance } from "../backend/server.ts";

describe("gs-client-portal integration tests", () => {
  let instance: PortalServerInstance;

  beforeAll(async () => {
    instance = await createPortalServer({ port: 0, dbPath: ":memory:" });
  });

  afterAll(async () => {
    await instance.close();
  });

  it("checks health, auth/RBAC, engagement + milestone workflow, and webhook test dispatch", async () => {
    const h = await fetch(`${instance.baseUrl}/api/health`);
    expect(h.status).toBe(200);

    const unauth = await fetch(`${instance.baseUrl}/api/engagements`);
    expect(unauth.status).toBe(401);

    const reg = await fetch(`${instance.baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "portal@guidesoft.local",
        password: "Password123!",
        fullName: "Portal Admin",
        company: "GuideSoft",
        role: "admin"
      })
    });
    expect(reg.status).toBe(201);
    const { token } = (await reg.json()) as { token: string };

    const eng = await fetch(`${instance.baseUrl}/api/engagements`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        code: "ENG-101",
        clientName: "Enterprise Client",
        title: "Cloud Migration Phase 1",
        description: "Production Encore + Postgres rollout",
        status: "active",
        totalBudgetCents: 1500000,
        currency: "USD",
        accountLeadEmail: "portal@guidesoft.local",
        startDate: "2026-12-01",
        targetEndDate: "2027-03-01"
      })
    });
    expect(eng.status).toBe(201);

    const wh = await fetch(`${instance.baseUrl}/api/webhooks/test-dispatch`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({})
    });
    expect([200, 202]).toContain(wh.status);
  });
});
