import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { FactoryDatabase } from "../core/db.ts";
import { FactoryOrchestrator } from "../core/orchestrator.ts";
import { factoryBus } from "../core/events.ts";
import {
  buildFileTree,
  inspectGitIsolation,
  readProjectFile,
  runIsolatedCommand,
  startProjectPreview,
  stopAllPreviews,
  stopProjectPreview,
  verifyProjectWorkspace,
  writeProjectFile
} from "../core/workspace.ts";
import { AGENT_ROSTER, CreateBuildRequestSchema } from "../core/types.ts";

export interface FactoryServerConfig {
  dbPath?: string;
  workspaceRoot?: string;
  distDir?: string;
  maxConcurrent?: number;
}

function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8").trim();
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw) as Record<string, unknown>);
      } catch (err) {
        reject(err);
      }
    });
  });
}

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
    "Access-Control-Allow-Methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS"
  });
  res.end(JSON.stringify(payload));
}

export function createFactoryServer(config: FactoryServerConfig = {}) {
  const factoryRoot = path.resolve(import.meta.dirname, "..", "..");
  const dbPath = config.dbPath ?? process.env.FACTORY_DB_PATH ?? path.join(factoryRoot, "data", "factory.db");
  const workspaceRoot = config.workspaceRoot ?? process.env.FACTORY_WORKSPACE_ROOT ?? "/Users/mac/Workspace/01-ACTIVE-PROJECTS";
  const distDir = config.distDir ?? path.join(factoryRoot, "dist", "frontend");
  const maxConcurrent = config.maxConcurrent ?? Number(process.env.FACTORY_MAX_CONCURRENT_PROJECTS || 12);

  const db = new FactoryDatabase(dbPath);
  const orchestrator = new FactoryOrchestrator(db, workspaceRoot, maxConcurrent);
  orchestrator.syncWorkspaceProjects();

  const sseClients = new Set<http.ServerResponse>();
  const onEvent = (evt: unknown) => {
    const line = `data: ${JSON.stringify(evt)}\n\n`;
    for (const client of sseClients) {
      client.write(line);
    }
  };
  factoryBus.on("factory-event", onEvent);

  const server = http.createServer(async (req, res) => {
    if (req.method === "OPTIONS") {
      sendJson(res, 204, {});
      return;
    }

    const url = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = url.pathname;

    try {
      // Health & overview
      if (req.method === "GET" && pathname === "/api/health") {
        sendJson(res, 200, {
          ok: true,
          service: "guidesoft-ai-build-factory",
          workspaceRoot,
          concurrency: orchestrator.getConcurrencyStats()
        });
        return;
      }

      // SSE Real-time Event Stream
      if (req.method === "GET" && pathname === "/api/events") {
        res.writeHead(200, {
          "Content-Type": "text/event-stream",
          "Cache-Control": "no-cache",
          Connection: "keep-alive",
          "Access-Control-Allow-Origin": "*"
        });
        res.write(`data: ${JSON.stringify({ type: "connected", timestamp: new Date().toISOString() })}\n\n`);
        sseClients.add(res);
        req.on("close", () => sseClients.delete(res));
        return;
      }

      // Sync & Ledger
      if (req.method === "POST" && pathname === "/api/projects/sync") {
        const projects = orchestrator.syncWorkspaceProjects();
        sendJson(res, 200, { projects, ledger: db.getTaskLedgerSummary() });
        return;
      }

      if (req.method === "GET" && pathname === "/api/ledger") {
        sendJson(res, 200, {
          ledger: db.getTaskLedgerSummary(),
          concurrency: orchestrator.getConcurrencyStats(),
          agents: orchestrator.getAgentUtilization(),
          roster: AGENT_ROSTER
        });
        return;
      }

      // Projects List & Create
      if (req.method === "GET" && pathname === "/api/projects") {
        const projects = db.listProjects().map((p) => ({
          ...p,
          git: inspectGitIsolation(p.workspacePath),
          tasks: db.getProjectTasks(p.id)
        }));
        sendJson(res, 200, {
          projects,
          queue: db.listQueue(),
          ledger: db.getTaskLedgerSummary(),
          concurrency: orchestrator.getConcurrencyStats(),
          agents: orchestrator.getAgentUtilization()
        });
        return;
      }

      if (req.method === "POST" && (pathname === "/api/projects" || pathname === "/api/queue")) {
        const body = await readJsonBody(req);
        const parsed = CreateBuildRequestSchema.safeParse(body);
        if (!parsed.success) {
          sendJson(res, 400, { error: parsed.error.flatten() });
          return;
        }
        const created = orchestrator.submitBuildRequest(parsed.data);
        sendJson(res, 201, created);
        return;
      }

      if (req.method === "GET" && pathname === "/api/queue") {
        sendJson(res, 200, {
          queue: db.listQueue(),
          concurrency: orchestrator.getConcurrencyStats()
        });
        return;
      }

      if (req.method === "GET" && pathname === "/api/agents") {
        sendJson(res, 200, {
          roster: AGENT_ROSTER,
          utilization: orchestrator.getAgentUtilization()
        });
        return;
      }

      // Per-project routes: /api/projects/:slug/...
      const match = pathname.match(/^\/api\/projects\/([a-z0-9-]+)(?:\/(.*))?$/);
      if (match) {
        const slug = match[1];
        const sub = match[2] || "";
        const project = db.getProjectBySlug(slug);
        if (!project) {
          sendJson(res, 404, { error: `Project '${slug}' not found` });
          return;
        }

        if (req.method === "GET" && sub === "") {
          sendJson(res, 200, {
            project,
            git: inspectGitIsolation(project.workspacePath),
            tasks: db.getProjectTasks(project.id),
            logs: db.getLogs(project.id, 200),
            approvals: db.listDeploymentApprovals(project.id)
          });
          return;
        }

        if (req.method === "GET" && sub === "tasks") {
          sendJson(res, 200, { tasks: db.getProjectTasks(project.id) });
          return;
        }

        if (req.method === "GET" && sub === "logs") {
          sendJson(res, 200, { logs: db.getLogs(project.id, 300) });
          return;
        }

        if (req.method === "POST" && sub === "resume") {
          const updated = await orchestrator.retryOrResumeProject(project.id);
          sendJson(res, 200, { project: updated });
          return;
        }

        if (req.method === "POST" && sub === "pause") {
          const updated = orchestrator.pauseProject(project.id);
          sendJson(res, 200, { project: updated });
          return;
        }

        if (req.method === "GET" && sub === "files") {
          const tree = buildFileTree(project.workspacePath);
          sendJson(res, 200, { workspacePath: project.workspacePath, tree });
          return;
        }

        if (req.method === "GET" && sub === "file") {
          const rel = url.searchParams.get("path") || "";
          const file = readProjectFile(project.workspacePath, rel);
          sendJson(res, 200, file);
          return;
        }

        if (req.method === "PUT" && sub === "file") {
          const body = await readJsonBody(req);
          const rel = String(body.path || "");
          const content = String(body.content ?? "");
          const written = writeProjectFile(project.workspacePath, rel, content);
          db.appendLog(project.id, "frontend-engineer", "info", `Saved file ${rel} (${written.size} bytes)`);
          sendJson(res, 200, written);
          return;
        }

        if (req.method === "POST" && sub === "terminal") {
          const body = await readJsonBody(req);
          const command = String(body.command || "").trim();
          if (!command) {
            sendJson(res, 400, { error: "command is required" });
            return;
          }
          db.appendLog(project.id, "devops-engineer", "info", `$ ${command}`);
          const result = await runIsolatedCommand(project, command);
          db.appendLog(
            project.id,
            "devops-engineer",
            result.exitCode === 0 ? "success" : "error",
            `Command exited ${result.exitCode} in ${result.durationMs}ms`
          );
          sendJson(res, 200, result);
          return;
        }

        if (req.method === "POST" && sub === "verify") {
          const result = await verifyProjectWorkspace(db, project);
          sendJson(res, 200, result);
          return;
        }

        if (req.method === "POST" && sub === "preview/start") {
          const result = await startProjectPreview(db, project);
          sendJson(res, 200, result);
          return;
        }

        if (req.method === "POST" && sub === "preview/stop") {
          stopProjectPreview(db, project);
          sendJson(res, 200, { stopped: true });
          return;
        }

        if (req.method === "POST" && sub === "deploy") {
          const body = await readJsonBody(req);
          const target = String(body.target || project.cloudTarget);
          const action = String(body.action || "dry-run");
          const confirmApproval = String(body.confirmApproval || "");

          if (action === "production-deploy" && confirmApproval !== "DEPLOY_APPROVED") {
            db.recordDeploymentApproval({
              id: crypto.randomUUID(),
              projectId: project.id,
              target,
              action,
              status: "blocked_awaiting_approval",
              approvedBy: null,
              notes: "Explicit human approval required before production deployment."
            });
            sendJson(res, 403, {
              error: "Production deployment requires explicit approval (confirmApproval='DEPLOY_APPROVED').",
              approvalRequired: true
            });
            return;
          }

          const hasDocker = fs.existsSync(path.join(project.workspacePath, "Dockerfile"));
          const hasCompose = fs.existsSync(path.join(project.workspacePath, "docker-compose.yml"));
          const hasEncore = fs.existsSync(path.join(project.workspacePath, "encore.app"));
          const hasInfra = fs.existsSync(path.join(project.workspacePath, "infra.config.json"));

          db.recordDeploymentApproval({
            id: crypto.randomUUID(),
            projectId: project.id,
            target,
            action,
            status: action === "production-deploy" ? "approved_preflight_ready" : "dry_run_passed",
            approvedBy: action === "production-deploy" ? "operator" : "system",
            notes: `Checked artifacts for target=${target}`
          });
          db.appendLog(project.id, "devops-engineer", "success", `Deployment ${action} check (${target}): Dockerfile=${hasDocker}, Compose=${hasCompose}, Encore=${hasEncore}, InfraConfig=${hasInfra}`);

          sendJson(res, 200, {
            ok: hasDocker && hasCompose && hasEncore,
            target,
            action,
            artifacts: { Dockerfile: hasDocker, dockerCompose: hasCompose, encoreApp: hasEncore, infraConfig: hasInfra },
            commands: {
              dockerBuild: `docker build -t ${project.slug}:latest .`,
              encoreDocker: `encore build docker ${project.slug}:latest --config ./infra.config.json`,
              composeUp: `docker compose up -d --build`
            }
          });
          return;
        }
      }

      // Serve built frontend static assets
      const safePath = pathname === "/" ? "/index.html" : pathname;
      const assetPath = path.resolve(distDir, safePath.replace(/^\/+/, ""));
      if (assetPath.startsWith(path.resolve(distDir)) && fs.existsSync(assetPath) && fs.statSync(assetPath).isFile()) {
        const ext = path.extname(assetPath);
        const mime =
          ext === ".html"
            ? "text/html; charset=utf-8"
            : ext === ".js"
              ? "application/javascript; charset=utf-8"
              : ext === ".css"
                ? "text/css; charset=utf-8"
                : ext === ".svg"
                  ? "image/svg+xml"
                  : ext === ".json"
                    ? "application/json"
                    : "application/octet-stream";
        res.writeHead(200, { "Content-Type": mime });
        fs.createReadStream(assetPath).pipe(res);
        return;
      }

      // SPA fallback
      const indexHtml = path.join(distDir, "index.html");
      if (fs.existsSync(indexHtml) && !pathname.startsWith("/api/")) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        fs.createReadStream(indexHtml).pipe(res);
        return;
      }

      sendJson(res, 404, { error: "Route not found" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(res, 500, { error: msg });
    }
  });

  const cleanup = () => {
    factoryBus.off("factory-event", onEvent);
    stopAllPreviews();
    db.close();
  };

  return { server, db, orchestrator, cleanup };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env.FACTORY_PORT || 4040);
  const { server, cleanup } = createFactoryServer();
  server.listen(port, "127.0.0.1", () => {
    console.log(`GUIDESOFT AI BUILD FACTORY running at http://127.0.0.1:${port}`);
  });
  process.on("SIGINT", () => {
    cleanup();
    process.exit(0);
  });
  process.on("SIGTERM", () => {
    cleanup();
    process.exit(0);
  });
}
