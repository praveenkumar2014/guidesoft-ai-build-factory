import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  AGENT_ROSTER,
  type AgentRoleId,
  type AgentTaskRecord,
  type BuildLogRecord,
  type ProjectRecord,
  type ProjectStatus,
  type QueueItemRecord,
  type QueueStatus,
  type TaskStatus
} from "./types.ts";
import { factoryBus } from "./events.ts";

export class FactoryDatabase {
  private readonly db: DatabaseSync;

  constructor(dbPath: string) {
    const dir = path.dirname(dbPath);
    fs.mkdirSync(dir, { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        slug TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        status TEXT NOT NULL,
        stack TEXT NOT NULL,
        cloud_target TEXT NOT NULL,
        workspace_path TEXT UNIQUE NOT NULL,
        git_branch TEXT UNIQUE NOT NULL,
        db_name TEXT UNIQUE NOT NULL,
        redis_prefix TEXT NOT NULL,
        minio_bucket TEXT NOT NULL,
        port INTEGER UNIQUE NOT NULL,
        progress INTEGER NOT NULL DEFAULT 0,
        preview_status TEXT NOT NULL DEFAULT 'stopped',
        preview_url TEXT,
        last_verified_at TEXT,
        verification_summary TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS queue_items (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        slug TEXT NOT NULL,
        priority TEXT NOT NULL,
        status TEXT NOT NULL,
        resume_token TEXT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        agent_id TEXT NOT NULL,
        agent_name TEXT NOT NULL,
        phase_order INTEGER NOT NULL,
        depends_on TEXT NOT NULL,
        status TEXT NOT NULL,
        attempt INTEGER NOT NULL DEFAULT 0,
        summary TEXT,
        error_message TEXT,
        started_at TEXT,
        completed_at TEXT,
        updated_at TEXT NOT NULL,
        UNIQUE(project_id, agent_id)
      );

      CREATE TABLE IF NOT EXISTS logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        agent_id TEXT NOT NULL,
        level TEXT NOT NULL,
        message TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS deployment_approvals (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        target TEXT NOT NULL,
        action TEXT NOT NULL,
        status TEXT NOT NULL,
        approved_by TEXT,
        notes TEXT,
        created_at TEXT NOT NULL
      );
    `);
  }

  close(): void {
    this.db.close();
  }

  getNextAvailablePort(startPort = 4101): number {
    const rows = this.db.prepare("SELECT port FROM projects ORDER BY port ASC").all() as Array<{ port: number }>;
    const used = new Set(rows.map((r) => r.port));
    let port = startPort;
    while (used.has(port)) {
      port += 1;
    }
    return port;
  }

  listProjects(): ProjectRecord[] {
    const rows = this.db.prepare("SELECT * FROM projects ORDER BY port ASC, created_at DESC").all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapProject(r));
  }

  getProjectBySlug(slug: string): ProjectRecord | null {
    const row = this.db.prepare("SELECT * FROM projects WHERE slug = ?").get(slug) as Record<string, unknown> | undefined;
    return row ? this.mapProject(row) : null;
  }

  getProjectById(id: string): ProjectRecord | null {
    const row = this.db.prepare("SELECT * FROM projects WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    return row ? this.mapProject(row) : null;
  }

  upsertProject(project: ProjectRecord): ProjectRecord {
    this.db.prepare(`
      INSERT INTO projects (
        id, slug, name, description, status, stack, cloud_target,
        workspace_path, git_branch, db_name, redis_prefix, minio_bucket,
        port, progress, preview_status, preview_url, last_verified_at,
        verification_summary, created_at, updated_at
      ) VALUES (
        @id, @slug, @name, @description, @status, @stack, @cloudTarget,
        @workspacePath, @gitBranch, @dbName, @redisPrefix, @minioBucket,
        @port, @progress, @previewStatus, @previewUrl, @lastVerifiedAt,
        @verificationSummary, @createdAt, @updatedAt
      )
      ON CONFLICT(slug) DO UPDATE SET
        name = excluded.name,
        description = excluded.description,
        status = excluded.status,
        stack = excluded.stack,
        cloud_target = excluded.cloud_target,
        progress = excluded.progress,
        preview_status = excluded.preview_status,
        preview_url = excluded.preview_url,
        last_verified_at = excluded.last_verified_at,
        verification_summary = excluded.verification_summary,
        updated_at = excluded.updated_at
    `).run({
      id: project.id,
      slug: project.slug,
      name: project.name,
      description: project.description,
      status: project.status,
      stack: project.stack,
      cloudTarget: project.cloudTarget,
      workspacePath: project.workspacePath,
      gitBranch: project.gitBranch,
      dbName: project.dbName,
      redisPrefix: project.redisPrefix,
      minioBucket: project.minioBucket,
      port: project.port,
      progress: project.progress,
      previewStatus: project.previewStatus,
      previewUrl: project.previewUrl,
      lastVerifiedAt: project.lastVerifiedAt,
      verificationSummary: project.verificationSummary,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt
    });

    const saved = this.getProjectBySlug(project.slug)!;
    factoryBus.emitFactoryEvent("project.updated", saved, saved.id);
    return saved;
  }

  updateProjectFields(
    projectId: string,
    patch: Partial<Pick<ProjectRecord, "status" | "progress" | "previewStatus" | "previewUrl" | "lastVerifiedAt" | "verificationSummary">>
  ): ProjectRecord | null {
    const existing = this.getProjectById(projectId);
    if (!existing) return null;
    const updated: ProjectRecord = {
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString()
    };
    return this.upsertProject(updated);
  }

  ensureProjectTasks(projectId: string): AgentTaskRecord[] {
    const now = new Date().toISOString();
    const insert = this.db.prepare(`
      INSERT OR IGNORE INTO tasks (
        id, project_id, agent_id, agent_name, phase_order, depends_on,
        status, attempt, summary, error_message, started_at, completed_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, NULL, NULL, NULL, NULL, ?)
    `);

    for (const agent of AGENT_ROSTER) {
      const initialStatus: TaskStatus = agent.dependsOn.length === 0 ? "ready" : "pending";
      insert.run(
        `${projectId}:${agent.id}`,
        projectId,
        agent.id,
        agent.name,
        agent.order,
        JSON.stringify(agent.dependsOn),
        initialStatus,
        now
      );
    }
    return this.getProjectTasks(projectId);
  }

  getProjectTasks(projectId: string): AgentTaskRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM tasks WHERE project_id = ? ORDER BY phase_order ASC")
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapTask(r));
  }

  updateTaskStatus(
    projectId: string,
    agentId: AgentRoleId,
    status: TaskStatus,
    details?: { summary?: string | null; errorMessage?: string | null; incrementAttempt?: boolean }
  ): AgentTaskRecord | null {
    const now = new Date().toISOString();
    const current = this.db
      .prepare("SELECT * FROM tasks WHERE project_id = ? AND agent_id = ?")
      .get(projectId, agentId) as Record<string, unknown> | undefined;
    if (!current) return null;

    const attempt = (current.attempt as number) + (details?.incrementAttempt ? 1 : 0);
    const startedAt = status === "running" ? (current.started_at as string | null) ?? now : (current.started_at as string | null);
    const completedAt = status === "completed" ? now : (status === "running" || status === "ready" ? null : (current.completed_at as string | null));

    this.db.prepare(`
      UPDATE tasks
      SET status = ?, attempt = ?, summary = COALESCE(?, summary),
          error_message = ?, started_at = ?, completed_at = ?, updated_at = ?
      WHERE project_id = ? AND agent_id = ?
    `).run(
      status,
      attempt,
      details?.summary ?? null,
      details?.errorMessage ?? null,
      startedAt,
      completedAt,
      now,
      projectId,
      agentId
    );

    // Recompute ready dependencies and project progress
    const tasks = this.getProjectTasks(projectId);
    const completedSet = new Set(tasks.filter((t) => t.status === "completed").map((t) => t.agentId));
    for (const t of tasks) {
      if (t.status === "pending" && t.dependsOn.every((dep) => completedSet.has(dep))) {
        this.db.prepare("UPDATE tasks SET status = 'ready', updated_at = ? WHERE id = ?").run(now, t.id);
      }
    }

    const refreshed = this.getProjectTasks(projectId);
    const doneCount = refreshed.filter((t) => t.status === "completed").length;
    const progress = Math.round((doneCount / refreshed.length) * 100);
    let projectStatus: ProjectStatus | undefined;
    if (refreshed.some((t) => t.status === "failed")) projectStatus = "failed";
    else if (refreshed.some((t) => t.status === "blocked")) projectStatus = "blocked";
    else if (doneCount === refreshed.length) projectStatus = "completed";
    else if (refreshed.some((t) => t.status === "running") || doneCount > 0) projectStatus = "running";

    this.updateProjectFields(projectId, {
      progress,
      ...(projectStatus ? { status: projectStatus } : {})
    });

    const updatedTask = refreshed.find((t) => t.agentId === agentId) ?? null;
    if (updatedTask) {
      factoryBus.emitFactoryEvent("task.updated", updatedTask, projectId);
    }
    return updatedTask;
  }

  enqueueBuild(item: QueueItemRecord): QueueItemRecord {
    this.db.prepare(`
      INSERT INTO queue_items (
        id, project_id, slug, priority, status, resume_token, attempts, last_error, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      item.id,
      item.projectId,
      item.slug,
      item.priority,
      item.status,
      item.resumeToken,
      item.attempts,
      item.lastError,
      item.createdAt,
      item.updatedAt
    );
    factoryBus.emitFactoryEvent("queue.updated", item, item.projectId);
    return item;
  }

  listQueue(): QueueItemRecord[] {
    const rows = this.db
      .prepare(`
        SELECT * FROM queue_items
        ORDER BY
          CASE status WHEN 'dispatched' THEN 1 WHEN 'queued' THEN 2 WHEN 'failed' THEN 3 ELSE 4 END,
          CASE priority WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
          created_at ASC
      `)
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapQueue(r));
  }

  updateQueueStatus(id: string, status: QueueStatus, lastError: string | null = null, incrementAttempts = false): QueueItemRecord | null {
    const existing = this.db.prepare("SELECT * FROM queue_items WHERE id = ?").get(id) as Record<string, unknown> | undefined;
    if (!existing) return null;
    const now = new Date().toISOString();
    const attempts = (existing.attempts as number) + (incrementAttempts ? 1 : 0);
    this.db
      .prepare("UPDATE queue_items SET status = ?, last_error = ?, attempts = ?, updated_at = ? WHERE id = ?")
      .run(status, lastError, attempts, now, id);
    const updated = this.mapQueue(this.db.prepare("SELECT * FROM queue_items WHERE id = ?").get(id) as Record<string, unknown>);
    factoryBus.emitFactoryEvent("queue.updated", updated, updated.projectId);
    return updated;
  }

  appendLog(projectId: string, agentId: string, level: BuildLogRecord["level"], message: string): BuildLogRecord {
    const now = new Date().toISOString();
    const res = this.db
      .prepare("INSERT INTO logs (project_id, agent_id, level, message, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(projectId, agentId, level, message, now);
    const record: BuildLogRecord = {
      id: Number(res.lastInsertRowid),
      projectId,
      agentId,
      level,
      message,
      createdAt: now
    };
    factoryBus.emitFactoryEvent("log.appended", record, projectId);
    return record;
  }

  getLogs(projectId: string, limit = 200): BuildLogRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM logs WHERE project_id = ? ORDER BY id DESC LIMIT ?")
      .all(projectId, limit) as Array<Record<string, unknown>>;
    return rows.reverse().map((r) => ({
      id: Number(r.id),
      projectId: String(r.project_id),
      agentId: String(r.agent_id),
      level: r.level as BuildLogRecord["level"],
      message: String(r.message),
      createdAt: String(r.created_at)
    }));
  }

  recordDeploymentApproval(params: {
    id: string;
    projectId: string;
    target: string;
    action: string;
    status: string;
    approvedBy: string | null;
    notes: string | null;
  }): void {
    this.db
      .prepare(
        "INSERT INTO deployment_approvals (id, project_id, target, action, status, approved_by, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
      )
      .run(params.id, params.projectId, params.target, params.action, params.status, params.approvedBy, params.notes, new Date().toISOString());
  }

  listDeploymentApprovals(projectId: string): Array<Record<string, unknown>> {
    return this.db
      .prepare("SELECT * FROM deployment_approvals WHERE project_id = ? ORDER BY created_at DESC LIMIT 25")
      .all(projectId) as Array<Record<string, unknown>>;
  }

  getTaskLedgerSummary(): {
    counts: Record<ProjectStatus, number>;
    total: number;
    queueDepth: number;
    runningProjects: number;
    projects: Array<{
      slug: string;
      name: string;
      status: ProjectStatus;
      progress: number;
      gitBranch: string;
      dbName: string;
      port: number;
      lastVerifiedAt: string | null;
    }>;
  } {
    const projects = this.listProjects();
    const counts: Record<ProjectStatus, number> = {
      completed: 0,
      running: 0,
      blocked: 0,
      pending: 0,
      failed: 0
    };
    for (const p of projects) {
      counts[p.status] = (counts[p.status] || 0) + 1;
    }
    const queue = this.listQueue();
    const queueDepth = queue.filter((q) => q.status === "queued" || q.status === "dispatched").length;
    return {
      counts,
      total: projects.length,
      queueDepth,
      runningProjects: counts.running,
      projects: projects.map((p) => ({
        slug: p.slug,
        name: p.name,
        status: p.status,
        progress: p.progress,
        gitBranch: p.gitBranch,
        dbName: p.dbName,
        port: p.port,
        lastVerifiedAt: p.lastVerifiedAt
      }))
    };
  }

  private mapProject(r: Record<string, unknown>): ProjectRecord {
    return {
      id: String(r.id),
      slug: String(r.slug),
      name: String(r.name),
      description: String(r.description),
      status: r.status as ProjectStatus,
      stack: String(r.stack),
      cloudTarget: r.cloud_target as ProjectRecord["cloudTarget"],
      workspacePath: String(r.workspace_path),
      gitBranch: String(r.git_branch),
      dbName: String(r.db_name),
      redisPrefix: String(r.redis_prefix),
      minioBucket: String(r.minio_bucket),
      port: Number(r.port),
      progress: Number(r.progress),
      previewStatus: r.preview_status as ProjectRecord["previewStatus"],
      previewUrl: r.preview_url ? String(r.preview_url) : null,
      lastVerifiedAt: r.last_verified_at ? String(r.last_verified_at) : null,
      verificationSummary: r.verification_summary ? String(r.verification_summary) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at)
    };
  }

  private mapTask(r: Record<string, unknown>): AgentTaskRecord {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      agentId: r.agent_id as AgentRoleId,
      agentName: String(r.agent_name),
      phaseOrder: Number(r.phase_order),
      dependsOn: JSON.parse(String(r.depends_on)) as AgentRoleId[],
      status: r.status as TaskStatus,
      attempt: Number(r.attempt),
      summary: r.summary ? String(r.summary) : null,
      errorMessage: r.error_message ? String(r.error_message) : null,
      startedAt: r.started_at ? String(r.started_at) : null,
      completedAt: r.completed_at ? String(r.completed_at) : null,
      updatedAt: String(r.updated_at)
    };
  }

  private mapQueue(r: Record<string, unknown>): QueueItemRecord {
    return {
      id: String(r.id),
      projectId: String(r.project_id),
      slug: String(r.slug),
      priority: r.priority as QueueItemRecord["priority"],
      status: r.status as QueueStatus,
      resumeToken: String(r.resume_token),
      attempts: Number(r.attempts),
      lastError: r.last_error ? String(r.last_error) : null,
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at)
    };
  }
}
