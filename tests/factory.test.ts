import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFactoryServer } from "../backend/runtime/server.ts";
import { resolveSafeProjectPath } from "../backend/core/workspace.ts";

describe("GUIDESOFT AI BUILD FACTORY Control Plane", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "gs-factory-test-"));
  const projectsDir = path.join(tmpRoot, "projects");
  const dbPath = path.join(tmpRoot, "factory.db");
  fs.mkdirSync(projectsDir, { recursive: true });

  const { server, db, orchestrator, cleanup } = createFactoryServer({
    dbPath,
    workspaceRoot: projectsDir,
    maxConcurrent: 12
  });

  let baseUrl = "";

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address() as { port: number };
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(() => {
    cleanup();
    server.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  it("blocks path traversal outside isolated project workspace", () => {
    const projectDir = path.join(projectsDir, "alpha-app");
    fs.mkdirSync(projectDir, { recursive: true });
    expect(() => resolveSafeProjectPath(projectDir, "../../etc/passwd")).toThrow(/Security violation/);
    expect(() => resolveSafeProjectPath(projectDir, "../beta-app/.env")).toThrow(/Security violation/);
    const safe = resolveSafeProjectPath(projectDir, "src/App.tsx");
    expect(safe.startsWith(path.resolve(projectDir))).toBe(true);
  });

  it("enforces unique isolation metadata and 9-agent DAG task dependencies", async () => {
    const res1 = await fetch(`${baseUrl}/api/queue`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slug: "alpha-service",
        name: "Alpha Service",
        description: "Test Encore service with isolated Postgres DB and RBAC",
        autoRun: false
      })
    });
    expect(res1.status).toBe(201);
    const data1 = (await res1.json()) as { project: { id: string; gitBranch: string; dbName: string; port: number } };
    expect(data1.project.gitBranch).toBe("feat/alpha-service");
    expect(data1.project.dbName).toBe("gs_alpha_service");

    const res2 = await fetch(`${baseUrl}/api/queue`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        slug: "beta-service",
        name: "Beta Service",
        description: "Second isolated Encore service with unique port and DB",
        autoRun: false
      })
    });
    expect(res2.status).toBe(201);
    const data2 = (await res2.json()) as { project: { id: string; gitBranch: string; dbName: string; port: number } };
    expect(data2.project.port).not.toBe(data1.project.port);
    expect(data2.project.dbName).not.toBe(data1.project.dbName);

    const tasks = db.getProjectTasks(data1.project.id);
    expect(tasks).toHaveLength(9);
    expect(tasks[0].agentId).toBe("product-architect");
    expect(tasks[0].status).toBe("ready");
    expect(tasks[1].status).toBe("pending");

    // Completing phase 1 unlocks ux-ui-designer & database-architect in parallel
    db.updateTaskStatus(data1.project.id, "product-architect", "completed", { summary: "Done" });
    const afterPhase1 = db.getProjectTasks(data1.project.id);
    expect(afterPhase1.find((t) => t.agentId === "ux-ui-designer")?.status).toBe("ready");
    expect(afterPhase1.find((t) => t.agentId === "database-architect")?.status).toBe("ready");
  });

  it("enforces explicit approval gate for production deployments and tracks ledger", async () => {
    const blocked = await fetch(`${baseUrl}/api/projects/alpha-service/deploy`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "aws", action: "production-deploy", confirmApproval: "" })
    });
    expect(blocked.status).toBe(403);

    const ledgerRes = await fetch(`${baseUrl}/api/ledger`);
    expect(ledgerRes.status).toBe(200);
    const ledgerData = (await ledgerRes.json()) as { ledger: { total: number }; concurrency: { maxConcurrent: number } };
    expect(ledgerData.ledger.total).toBe(2);
    expect(ledgerData.concurrency.maxConcurrent).toBe(12);
    expect(orchestrator.getConcurrencyStats().maxConcurrent).toBeGreaterThanOrEqual(10);
  });
});
