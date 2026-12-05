import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createAppServer, type AppServerHandle } from "../backend/server.ts";

describe("gs-talent-ats integration tests", () => {
  let handle: AppServerHandle;
  let baseUrl = "";

  beforeAll(async () => {
    handle = createAppServer({ dbPath: ":memory:", seedDemo: true });
    await new Promise<void>((resolve) => {
      handle.server.listen(0, "127.0.0.1", () => {
        const addr = handle.server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await handle.close();
  });

  it("verifies health, auth rejection, login, requisitions, and webhook simulation", async () => {
    const h = await fetch(`${baseUrl}/health`);
    expect(h.status).toBe(200);

    const unauth = await fetch(`${baseUrl}/api/requisitions`);
    expect(unauth.status).toBe(401);

    const login = await fetch(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@gstalent.local", password: "TalentAdmin!2026" })
    });
    expect(login.status).toBe(200);
    const { token } = (await login.json()) as { token: string };

    const reqs = await fetch(`${baseUrl}/api/requisitions`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    expect(reqs.status).toBe(200);

    const sim = await fetch(`${baseUrl}/api/webhooks/simulate`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        provider: "LinkedIn",
        event_type: "application.created",
        candidate: { name: "QA Candidate", email: "qa.candidate@example.com" }
      })
    });
    expect(sim.status).toBe(202);
  });
});
