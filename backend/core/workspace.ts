import fs from "node:fs";
import path from "node:path";
import { spawn, execSync, type ChildProcess } from "node:child_process";
import type { ProjectRecord } from "./types.ts";
import type { FactoryDatabase } from "./db.ts";

export interface FileTreeNode {
  name: string;
  path: string;
  type: "file" | "directory";
  size?: number;
  children?: FileTreeNode[];
}

export interface TerminalResult {
  command: string;
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
}

export interface VerificationResult {
  passed: boolean;
  checks: Array<{
    name: string;
    passed: boolean;
    exitCode: number;
    output: string;
    durationMs: number;
  }>;
}

const IGNORED_DIRS = new Set(["node_modules", ".git", "dist", ".next", "encore.gen", ".encore"]);
const activePreviews = new Map<string, ChildProcess>();

export function resolveSafeProjectPath(workspaceRoot: string, relativePath: string): string {
  const rootResolved = path.resolve(workspaceRoot);
  const cleaned = relativePath.replace(/^\/+/, "");
  const target = path.resolve(rootResolved, cleaned);
  if (target !== rootResolved && !target.startsWith(rootResolved + path.sep)) {
    throw new Error(`Security violation: path traversal outside project workspace (${relativePath})`);
  }
  return target;
}

export function buildFileTree(workspaceRoot: string, rel = "", depth = 0): FileTreeNode[] {
  if (depth > 6) return [];
  const absDir = resolveSafeProjectPath(workspaceRoot, rel);
  if (!fs.existsSync(absDir)) return [];

  const entries = fs.readdirSync(absDir, { withFileTypes: true }).sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  const nodes: FileTreeNode[] = [];
  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name)) continue;
    const childRel = rel ? `${rel}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      nodes.push({
        name: entry.name,
        path: childRel,
        type: "directory",
        children: buildFileTree(workspaceRoot, childRel, depth + 1)
      });
    } else {
      let size = 0;
      try {
        size = fs.statSync(path.join(absDir, entry.name)).size;
      } catch {
        size = 0;
      }
      nodes.push({
        name: entry.name,
        path: childRel,
        type: "file",
        size
      });
    }
  }
  return nodes;
}

export function readProjectFile(workspaceRoot: string, relativePath: string): { path: string; content: string; size: number } {
  const target = resolveSafeProjectPath(workspaceRoot, relativePath);
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    throw new Error(`File not found: ${relativePath}`);
  }
  const content = fs.readFileSync(target, "utf8");
  return { path: relativePath, content, size: Buffer.byteLength(content, "utf8") };
}

export function writeProjectFile(workspaceRoot: string, relativePath: string, content: string): { path: string; size: number } {
  const target = resolveSafeProjectPath(workspaceRoot, relativePath);
  const baseName = path.basename(target);
  if (baseName === ".env" || baseName === ".env.production") {
    throw new Error("Modifying live secret .env files is blocked without explicit approval.");
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, "utf8");
  return { path: relativePath, size: Buffer.byteLength(content, "utf8") };
}

export function getSanitizedProjectEnv(project: ProjectRecord): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH || "/usr/local/bin:/usr/bin:/bin",
    HOME: process.env.HOME || "/Users/mac",
    NODE_ENV: "development",
    PROJECT_SLUG: project.slug,
    PROJECT_PORT: String(project.port),
    PROJECT_DB_NAME: project.dbName,
    REDIS_KEY_PREFIX: project.redisPrefix,
    MINIO_BUCKET: project.minioBucket
  };
}

export function runIsolatedCommand(
  project: ProjectRecord,
  command: string,
  timeoutMs = 120_000
): Promise<TerminalResult> {
  return new Promise((resolve) => {
    const start = Date.now();
    const blockedPatterns = [
      /\brm\s+-rf\s+\/(\s|$)/,
      /\bsudo\b/,
      /\bmkfs\b/,
      /\bdd\s+if=/,
      /\.env\.master/
    ];
    for (const pat of blockedPatterns) {
      if (pat.test(command)) {
        resolve({
          command,
          exitCode: 126,
          stdout: "",
          stderr: "Command blocked by factory security policy.",
          durationMs: Date.now() - start
        });
        return;
      }
    }

    const child = spawn("/bin/zsh", ["-lc", command], {
      cwd: project.workspacePath,
      env: getSanitizedProjectEnv(project)
    });

    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      stderr += `\n[Timeout after ${timeoutMs}ms]`;
    }, timeoutMs);

    child.stdout.on("data", (d) => {
      if (stdout.length < 100_000) stdout += d.toString();
    });
    child.stderr.on("data", (d) => {
      if (stderr.length < 100_000) stderr += d.toString();
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        command,
        exitCode: code ?? 1,
        stdout,
        stderr,
        durationMs: Date.now() - start
      });
    });
  });
}

export async function verifyProjectWorkspace(
  db: FactoryDatabase,
  project: ProjectRecord
): Promise<VerificationResult> {
  const commands = [
    { name: "TypeScript Strict Check", cmd: "npx tsc --noEmit" },
    { name: "Vitest Suite", cmd: "npx vitest run" },
    { name: "Production Frontend Build", cmd: "npm run build" }
  ];

  const checks: VerificationResult["checks"] = [];
  for (const item of commands) {
    db.appendLog(project.id, "qa-engineer", "info", `Running ${item.name}: ${item.cmd}`);
    const res = await runIsolatedCommand(project, item.cmd, 120_000);
    const passed = res.exitCode === 0;
    const output = (res.stdout + "\n" + res.stderr).trim().slice(0, 4000);
    checks.push({
      name: item.name,
      passed,
      exitCode: res.exitCode,
      output,
      durationMs: res.durationMs
    });
    db.appendLog(
      project.id,
      "qa-engineer",
      passed ? "success" : "error",
      `${item.name} ${passed ? "PASSED" : "FAILED"} (exit ${res.exitCode}, ${res.durationMs}ms)`
    );
  }

  const allPassed = checks.every((c) => c.passed);
  const summary = checks.map((c) => `${c.name}: ${c.passed ? "PASS" : "FAIL"}`).join(" | ");
  db.updateProjectFields(project.id, {
    lastVerifiedAt: new Date().toISOString(),
    verificationSummary: summary
  });

  return { passed: allPassed, checks };
}

export function inspectGitIsolation(workspacePath: string): { branch: string; clean: boolean; commitCount: number } {
  try {
    const branch = execSync("git rev-parse --abbrev-ref HEAD", { cwd: workspacePath, encoding: "utf8" }).trim();
    const status = execSync("git status --porcelain", { cwd: workspacePath, encoding: "utf8" }).trim();
    let commitCount = 0;
    try {
      commitCount = Number(execSync("git rev-list --count HEAD", { cwd: workspacePath, encoding: "utf8" }).trim());
    } catch {
      commitCount = 0;
    }
    return { branch, clean: status.length === 0, commitCount };
  } catch {
    return { branch: "uninitialized", clean: false, commitCount: 0 };
  }
}

export async function startProjectPreview(db: FactoryDatabase, project: ProjectRecord): Promise<{ previewUrl: string }> {
  const existing = activePreviews.get(project.id);
  if (existing && !existing.killed) {
    const url = `http://127.0.0.1:${project.port}`;
    db.updateProjectFields(project.id, { previewStatus: "running", previewUrl: url });
    return { previewUrl: url };
  }

  const entryServer = path.join(project.workspacePath, "backend", "server.ts");
  if (!fs.existsSync(entryServer)) {
    throw new Error(`Preview entrypoint not found: ${entryServer}`);
  }

  const child = spawn("node", ["--experimental-strip-types", entryServer], {
    cwd: project.workspacePath,
    env: {
      ...getSanitizedProjectEnv(project),
      PORT: String(project.port)
    },
    stdio: ["ignore", "pipe", "pipe"]
  });

  activePreviews.set(project.id, child);
  const url = `http://127.0.0.1:${project.port}`;

  child.stdout?.on("data", (d) => {
    db.appendLog(project.id, "devops-engineer", "info", `[preview] ${d.toString().trim()}`);
  });
  child.stderr?.on("data", (d) => {
    db.appendLog(project.id, "devops-engineer", "warn", `[preview] ${d.toString().trim()}`);
  });
  child.on("exit", (code) => {
    activePreviews.delete(project.id);
    db.updateProjectFields(project.id, { previewStatus: "stopped", previewUrl: null });
    db.appendLog(project.id, "devops-engineer", "info", `Preview server exited (code ${code ?? 0})`);
  });

  await new Promise((r) => setTimeout(r, 700));
  db.updateProjectFields(project.id, { previewStatus: "running", previewUrl: url });
  db.appendLog(project.id, "devops-engineer", "success", `Live preview started at ${url}`);
  return { previewUrl: url };
}

export function stopProjectPreview(db: FactoryDatabase, project: ProjectRecord): void {
  const child = activePreviews.get(project.id);
  if (child && !child.killed) {
    child.kill("SIGTERM");
  }
  activePreviews.delete(project.id);
  db.updateProjectFields(project.id, { previewStatus: "stopped", previewUrl: null });
  db.appendLog(project.id, "devops-engineer", "info", "Preview server stopped.");
}

export function stopAllPreviews(): void {
  for (const [, child] of activePreviews) {
    if (!child.killed) child.kill("SIGTERM");
  }
  activePreviews.clear();
}
