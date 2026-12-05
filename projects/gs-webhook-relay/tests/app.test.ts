import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createAppServer, type AppServerHandle } from "../backend/server.ts";

describe("gs-webhook-relay integration tests", () => {
  let handle: AppServerHandle;

  beforeAll(async () => {
    handle = await createAppServer({ port: 0, dbPath: ":memory:" });
  });

  afterAll(async () => {
    await handle.close();
  });

  it("verifies health, auth rejection, admin login, and subscription creation", async () => {
    const h = await fetch(`${handle.baseUrl}/api/health`);
    expect(h.status).toBe(200);

    const unauth = await fetch(`${handle.baseUrl}/api/subscriptions`);
    expect(unauth.status).toBe(401);

    const login = await fetch(`${handle.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@guidesoft.dev", password: "Admin!234" })
    });
    expect(login.status).toBe(200);
    const { token } = (await login.json()) as { token: string };

    const sub = await fetch(`${handle.baseUrl}/api/subscriptions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        name: "Local Sink",
        targetUrl: `${handle.baseUrl}/api/webhooks/sandbox-sink`,
        eventPatterns: ["order.*"]
      })
    });
    expect(sub.status).toBe(201);
  });
});
