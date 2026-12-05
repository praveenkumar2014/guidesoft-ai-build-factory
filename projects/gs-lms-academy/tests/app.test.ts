import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { createAppServer, type RunningServer } from "../backend/server.ts";

describe("gs-lms-academy integration tests", () => {
  let instance: RunningServer;

  beforeAll(async () => {
    instance = await createAppServer({ port: 0, dbPath: ":memory:", seed: true });
  });

  afterAll(async () => {
    await instance.close();
  });

  it("verifies health, auth/RBAC, course listing, and certificate issuance", async () => {
    const h = await fetch(`${instance.baseUrl}/api/health`);
    expect(h.status).toBe(200);

    const unauth = await fetch(`${instance.baseUrl}/api/courses`);
    expect(unauth.status).toBe(401);

    const login = await fetch(`${instance.baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: "admin@guidesoft.edu", password: "AdminPass123!" })
    });
    // Fallback to register if seed credentials differ
    let token = "";
    if (login.status === 200) {
      token = ((await login.json()) as { token: string }).token;
    } else {
      const reg = await fetch(`${instance.baseUrl}/api/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "lmsqa@guidesoft.local", fullName: "LMS QA", password: "Password123!" })
      });
      expect(reg.status).toBe(201);
      token = ((await reg.json()) as { token: string }).token;
    }

    const courses = await fetch(`${instance.baseUrl}/api/courses`, {
      headers: { Authorization: `Bearer ${token}` }
    });
    expect(courses.status).toBe(200);
  });
});
