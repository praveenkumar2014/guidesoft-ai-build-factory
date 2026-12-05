import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import type { FactoryDatabase } from "./db.ts";
import { factoryBus } from "./events.ts";
import { runAgentPhase } from "./provisioner.ts";
import { inspectGitIsolation } from "./workspace.ts";
import {
  AGENT_ROSTER,
  type AgentRoleId,
  type CreateBuildRequest,
  type ProjectRecord,
  type QueueItemRecord
} from "./types.ts";

export class FactoryOrchestrator {
  private readonly db: FactoryDatabase;
  private readonly workspaceRoot: string;
  private readonly maxConcurrent: number;
  private readonly activeBuilds = new Set<string>();

  constructor(db: FactoryDatabase, workspaceRoot: string, maxConcurrent = 12) {
    this.db = db;
    this.workspaceRoot = workspaceRoot;
    this.maxConcurrent = maxConcurrent;
  }

  getConcurrencyStats(): { maxConcurrent: number; activeCount: number; activeProjectIds: string[] } {
    return {
      maxConcurrent: this.maxConcurrent,
      activeCount: this.activeBuilds.size,
      activeProjectIds: Array.from(this.activeBuilds)
    };
  }

  syncWorkspaceProjects(): ProjectRecord[] {
    if (!fs.existsSync(this.workspaceRoot)) {
      fs.mkdirSync(this.workspaceRoot, { recursive: true });
    }
    const dirs = fs.readdirSync(this.workspaceRoot, { withFileTypes: true }).filter((d) => d.isDirectory());

    for (const dir of dirs) {
      const slug = dir.name;
      if (slug.startsWith(".")) continue;
      const projectDir = path.join(this.workspaceRoot, slug);
      const existing = this.db.getProjectBySlug(slug);
      const gitInfo = inspectGitIsolation(projectDir);
      const manifestPath = path.join(projectDir, "factory.project.json");
      let meta: Partial<{ name: string; description: string; stack: string; cloudTarget: "self-hosted" | "aws" | "gcp"; verified: boolean; verificationSummary: string }> = {};
      if (fs.existsSync(manifestPath)) {
        try {
          meta = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
        } catch {
          meta = {};
        }
      }

      const dbName = `gs_${slug.replace(/-/g, "_")}`;
      const now = new Date().toISOString();

      if (!existing) {
        const id = crypto.randomUUID();
        const port = this.db.getNextAvailablePort(4101);
        const hasPkg = fs.existsSync(path.join(projectDir, "package.json"));
        const hasDist =
          fs.existsSync(path.join(projectDir, "dist", "frontend", "index.html")) ||
          fs.existsSync(path.join(projectDir, "dist", "client", "index.html")) ||
          fs.existsSync(path.join(projectDir, "dist", "index.html")) ||
          fs.existsSync(path.join(projectDir, "frontend", "dist", "index.html"));
        const status = meta.verified && hasDist ? "completed" : hasPkg ? "running" : "pending";
        const project = this.db.upsertProject({
          id,
          slug,
          name: meta.name || slug.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
          description: meta.description || `Isolated Encore.ts + React full-stack workspace (${slug})`,
          status,
          stack: meta.stack || "react-vite-tailwind-encore-postgres",
          cloudTarget: meta.cloudTarget || "self-hosted",
          workspacePath: projectDir,
          gitBranch: gitInfo.branch !== "uninitialized" ? gitInfo.branch : `feat/${slug}`,
          dbName,
          redisPrefix: `${slug}:`,
          minioBucket: `${slug}-assets`,
          port,
          progress: status === "completed" ? 100 : hasPkg ? 65 : 10,
          previewStatus: "stopped",
          previewUrl: null,
          lastVerifiedAt: meta.verified ? now : null,
          verificationSummary: meta.verificationSummary || null,
          createdAt: now,
          updatedAt: now
        });

        const tasks = this.db.ensureProjectTasks(project.id);
        if (status === "completed") {
          for (const t of tasks) {
            this.db.updateTaskStatus(project.id, t.agentId, "completed", {
              summary: `Verified artifact deliverable for ${t.agentName}`
            });
          }
        }
        this.db.appendLog(project.id, "product-architect", "info", `Synced project workspace ${slug} (branch ${project.gitBranch})`);
      } else if (meta.verified && existing.status !== "completed") {
        const tasks = this.db.ensureProjectTasks(existing.id);
        for (const t of tasks) {
          this.db.updateTaskStatus(existing.id, t.agentId, "completed", {
            summary: `Verified artifact deliverable for ${t.agentName}`
          });
        }
        this.db.updateProjectFields(existing.id, {
          status: "completed",
          progress: 100,
          lastVerifiedAt: now,
          verificationSummary: meta.verificationSummary || existing.verificationSummary
        });
      }
    }

    factoryBus.emitFactoryEvent("ledger.updated", this.db.getTaskLedgerSummary());
    return this.db.listProjects();
  }

  submitBuildRequest(req: CreateBuildRequest): { project: ProjectRecord; queueItem: QueueItemRecord } {
    const existing = this.db.getProjectBySlug(req.slug);
    if (existing) {
      throw new Error(`Project slug '${req.slug}' already exists in registry.`);
    }

    const now = new Date().toISOString();
    const projectId = crypto.randomUUID();
    const port = this.db.getNextAvailablePort(4101);
    const workspacePath = path.join(this.workspaceRoot, req.slug);

    const project = this.db.upsertProject({
      id: projectId,
      slug: req.slug,
      name: req.name,
      description: req.description,
      status: "pending",
      stack: req.stack,
      cloudTarget: req.cloudTarget,
      workspacePath,
      gitBranch: `feat/${req.slug}`,
      dbName: `gs_${req.slug.replace(/-/g, "_")}`,
      redisPrefix: `${req.slug}:`,
      minioBucket: `${req.slug}-assets`,
      port,
      progress: 0,
      previewStatus: "stopped",
      previewUrl: null,
      lastVerifiedAt: null,
      verificationSummary: null,
      createdAt: now,
      updatedAt: now
    });

    this.db.ensureProjectTasks(project.id);
    const queueItem = this.db.enqueueBuild({
      id: crypto.randomUUID(),
      projectId: project.id,
      slug: project.slug,
      priority: req.priority,
      status: "queued",
      resumeToken: crypto.randomBytes(12).toString("hex"),
      attempts: 0,
      lastError: null,
      createdAt: now,
      updatedAt: now
    });

    this.db.appendLog(project.id, "product-architect", "info", `Enqueued build request (${req.priority} priority) with resume token ${queueItem.resumeToken}`);

    if (req.autoRun) {
      void this.pumpQueue();
    }
    return { project, queueItem };
  }

  async pumpQueue(): Promise<void> {
    const queue = this.db.listQueue();
    for (const item of queue) {
      if (item.status !== "queued") continue;
      if (this.activeBuilds.size >= this.maxConcurrent) break;

      this.db.updateQueueStatus(item.id, "dispatched", null, true);
      void this.executeProjectPipeline(item.projectId, item.id);
    }
  }

  async executeProjectPipeline(projectId: string, queueItemId?: string): Promise<void> {
    if (this.activeBuilds.has(projectId)) return;
    this.activeBuilds.add(projectId);
    try {
      let project = this.db.getProjectById(projectId);
      if (!project) return;
      this.db.updateProjectFields(projectId, { status: "running" });

      while (true) {
        project = this.db.getProjectById(projectId);
        if (!project || project.status === "blocked") break;

        const tasks = this.db.getProjectTasks(projectId);
        const runnable = tasks.filter((t) => t.status === "ready");
        if (runnable.length === 0) break;

        await Promise.all(
          runnable.map((t) => runAgentPhase(this.db, project!, t.agentId as AgentRoleId))
        );
      }

      const finalTasks = this.db.getProjectTasks(projectId);
      const allDone = finalTasks.every((t) => t.status === "completed");
      if (queueItemId) {
        this.db.updateQueueStatus(queueItemId, allDone ? "completed" : "failed", allDone ? null : "Pipeline incomplete");
      }
      factoryBus.emitFactoryEvent("ledger.updated", this.db.getTaskLedgerSummary());
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (queueItemId) {
        this.db.updateQueueStatus(queueItemId, "failed", msg);
      }
      factoryBus.emitFactoryEvent("ledger.updated", this.db.getTaskLedgerSummary());
    } finally {
      this.activeBuilds.delete(projectId);
      void this.pumpQueue();
    }
  }

  async retryOrResumeProject(projectId: string): Promise<ProjectRecord | null> {
    const project = this.db.getProjectById(projectId);
    if (!project) return null;

    const tasks = this.db.getProjectTasks(projectId);
    for (const t of tasks) {
      if (t.status === "failed" || t.status === "blocked") {
        this.db.updateTaskStatus(projectId, t.agentId, "ready", { errorMessage: null });
      }
    }
    const updated = this.db.updateProjectFields(projectId, { status: "running" });
    this.db.appendLog(projectId, "product-architect", "warn", "Resuming session / retrying failed tasks...");
    void this.executeProjectPipeline(projectId);
    return updated;
  }

  pauseProject(projectId: string): ProjectRecord | null {
    const updated = this.db.updateProjectFields(projectId, { status: "blocked" });
    this.db.appendLog(projectId, "product-architect", "warn", "Project paused by operator (status=blocked).");
    factoryBus.emitFactoryEvent("ledger.updated", this.db.getTaskLedgerSummary());
    return updated;
  }

  getAgentUtilization(): Array<{
    agentId: AgentRoleId;
    name: string;
    order: number;
    runningCount: number;
    completedCount: number;
    failedCount: number;
  }> {
    const projects = this.db.listProjects();
    return AGENT_ROSTER.map((agent) => {
      let runningCount = 0;
      let completedCount = 0;
      let failedCount = 0;
      for (const p of projects) {
        const task = this.db.getProjectTasks(p.id).find((t) => t.agentId === agent.id);
        if (!task) continue;
        if (task.status === "running") runningCount += 1;
        else if (task.status === "completed") completedCount += 1;
        else if (task.status === "failed") failedCount += 1;
      }
      return {
        agentId: agent.id,
        name: agent.name,
        order: agent.order,
        runningCount,
        completedCount,
        failedCount
      };
    });
  }
}
