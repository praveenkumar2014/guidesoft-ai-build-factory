import React, { useEffect, useState } from "react";
import {
  ArrowLeft,
  CheckCircle2,
  CircleDashed,
  Clock,
  Cloud,
  Code2,
  Database,
  ExternalLink,
  FileCode,
  Folder,
  FolderOpen,
  GitBranch,
  Globe,
  Pause,
  Play,
  RefreshCw,
  Save,
  ShieldCheck,
  Square,
  Terminal as TerminalIcon,
  XCircle,
  AlertTriangle,
  Activity
} from "lucide-react";
import type { AgentTask, BuildLog, FileTreeNode, ProjectItem } from "../types";

interface Props {
  project: ProjectItem;
  onBack: () => void;
  onRefresh: () => void;
  onOpenDeploy: () => void;
}

type CenterTab = "code" | "preview" | "pipeline" | "isolation";
type BottomTab = "terminal" | "logs";

export function StudioWorkspace({ project, onBack, onRefresh, onOpenDeploy }: Props) {
  const [tasks, setTasks] = useState<AgentTask[]>(project.tasks || []);
  const [logs, setLogs] = useState<BuildLog[]>([]);
  const [tree, setTree] = useState<FileTreeNode[]>([]);
  const [expandedDirs, setExpandedDirs] = useState<Set<string>>(new Set(["backend", "frontend", "frontend/src", "tests", "docs"]));
  const [selectedFilePath, setSelectedFilePath] = useState<string>("");
  const [fileContent, setFileContent] = useState<string>("");
  const [fileDirty, setFileDirty] = useState(false);
  const [savingFile, setSavingFile] = useState(false);

  const [centerTab, setCenterTab] = useState<CenterTab>("pipeline");
  const [bottomTab, setBottomTab] = useState<BottomTab>("logs");

  const [termCmd, setTermCmd] = useState("git status && npx tsc --noEmit");
  const [termOutput, setTermOutput] = useState<string>("$ Ready in isolated workspace: " + project.workspacePath + "\n");
  const [termRunning, setTermRunning] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [previewUrl, setPreviewUrl] = useState<string | null>(project.previewUrl);

  async function loadProjectDetails() {
    const [detailRes, filesRes] = await Promise.all([
      fetch(`/api/projects/${project.slug}`),
      fetch(`/api/projects/${project.slug}/files`)
    ]);
    if (detailRes.ok) {
      const d = await detailRes.json();
      setTasks(d.tasks || []);
      setLogs(d.logs || []);
      setPreviewUrl(d.project?.previewUrl || null);
    }
    if (filesRes.ok) {
      const f = await filesRes.json();
      setTree(f.tree || []);
    }
  }

  useEffect(() => {
    void loadProjectDetails();
    const timer = setInterval(() => {
      void loadProjectDetails();
    }, 3000);
    return () => clearInterval(timer);
  }, [project.slug]);

  async function openFile(relPath: string) {
    const res = await fetch(`/api/projects/${project.slug}/file?path=${encodeURIComponent(relPath)}`);
    if (res.ok) {
      const data = await res.json();
      setSelectedFilePath(relPath);
      setFileContent(data.content || "");
      setFileDirty(false);
      setCenterTab("code");
    }
  }

  async function saveFile() {
    if (!selectedFilePath) return;
    setSavingFile(true);
    try {
      const res = await fetch(`/api/projects/${project.slug}/file`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ path: selectedFilePath, content: fileContent })
      });
      if (res.ok) setFileDirty(false);
    } finally {
      setSavingFile(false);
    }
  }

  async function runTerminal(cmdOverride?: string) {
    const cmd = (cmdOverride ?? termCmd).trim();
    if (!cmd) return;
    setBottomTab("terminal");
    setTermRunning(true);
    setTermOutput((prev) => `${prev}\n$ ${cmd}\n`);
    try {
      const res = await fetch(`/api/projects/${project.slug}/terminal`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ command: cmd })
      });
      const data = await res.json();
      const combined = [data.stdout, data.stderr].filter(Boolean).join("\n");
      setTermOutput((prev) => `${prev}${combined}\n[exit ${data.exitCode} in ${data.durationMs}ms]\n`);
    } finally {
      setTermRunning(false);
      void loadProjectDetails();
    }
  }

  async function runVerify() {
    setVerifying(true);
    setBottomTab("logs");
    try {
      await fetch(`/api/projects/${project.slug}/verify`, { method: "POST" });
      await loadProjectDetails();
      onRefresh();
    } finally {
      setVerifying(false);
    }
  }

  async function togglePreview() {
    if (previewUrl) {
      await fetch(`/api/projects/${project.slug}/preview/stop`, { method: "POST" });
      setPreviewUrl(null);
    } else {
      const res = await fetch(`/api/projects/${project.slug}/preview/start`, { method: "POST" });
      const data = await res.json();
      if (data.previewUrl) {
        setPreviewUrl(data.previewUrl);
        setCenterTab("preview");
      }
    }
    onRefresh();
  }

  async function resumeOrPause(action: "resume" | "pause") {
    await fetch(`/api/projects/${project.slug}/${action}`, { method: "POST" });
    await loadProjectDetails();
    onRefresh();
  }

  function renderStatusIcon(status: AgentTask["status"]) {
    if (status === "completed") return <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />;
    if (status === "running") return <RefreshCw className="w-4 h-4 text-sky-400 animate-spin shrink-0" />;
    if (status === "failed") return <XCircle className="w-4 h-4 text-rose-400 shrink-0" />;
    if (status === "blocked") return <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />;
    if (status === "ready") return <Clock className="w-4 h-4 text-indigo-400 shrink-0" />;
    return <CircleDashed className="w-4 h-4 text-slate-500 shrink-0" />;
  }

  function renderTree(nodes: FileTreeNode[], depth = 0) {
    return nodes.map((node) => {
      if (node.type === "directory") {
        const isOpen = expandedDirs.has(node.path);
        return (
          <div key={node.path}>
            <button
              onClick={() => {
                const next = new Set(expandedDirs);
                if (isOpen) next.delete(node.path);
                else next.add(node.path);
                setExpandedDirs(next);
              }}
              style={{ paddingLeft: `${depth * 12 + 8}px` }}
              className="w-full flex items-center gap-1.5 py-1 pr-2 text-xs text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800/60 rounded text-left"
            >
              {isOpen ? <FolderOpen className="w-3.5 h-3.5 text-sky-400 shrink-0" /> : <Folder className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
              <span className="truncate">{node.name}</span>
            </button>
            {isOpen && node.children && renderTree(node.children, depth + 1)}
          </div>
        );
      }
      const active = selectedFilePath === node.path;
      return (
        <button
          key={node.path}
          onClick={() => void openFile(node.path)}
          style={{ paddingLeft: `${depth * 12 + 8}px` }}
          className={`w-full flex items-center gap-1.5 py-1 pr-2 text-xs rounded text-left ${
            active
              ? "bg-sky-500/15 text-sky-400 font-medium"
              : "text-slate-600 dark:text-slate-400 hover:bg-slate-200/60 dark:hover:bg-slate-800/60"
          }`}
        >
          <FileCode className="w-3.5 h-3.5 shrink-0" />
          <span className="truncate">{node.name}</span>
        </button>
      );
    });
  }

  return (
    <div className="flex flex-col h-[calc(100vh-57px)]">
      {/* Studio Sub-Header */}
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1322]">
        <div className="flex items-center gap-3">
          <button
            onClick={onBack}
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800 text-xs flex items-center gap-1.5"
          >
            <ArrowLeft className="w-3.5 h-3.5" /> Dashboard
          </button>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="font-semibold text-sm">{project.name}</h2>
              <span className="px-2 py-0.5 rounded-full text-[11px] font-medium bg-sky-500/15 text-sky-400">
                {project.status} ({project.progress}%)
              </span>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-slate-400 font-mono">
              <span className="flex items-center gap-1"><GitBranch className="w-3 h-3 text-emerald-400" /> {project.gitBranch}</span>
              <span className="flex items-center gap-1"><Database className="w-3 h-3 text-indigo-400" /> {project.dbName}</span>
              <span>:{project.port}</span>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => void resumeOrPause(project.status === "blocked" || project.status === "failed" ? "resume" : "pause")}
            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs flex items-center gap-1.5 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            {project.status === "blocked" || project.status === "failed" ? (
              <><Play className="w-3.5 h-3.5 text-emerald-400" /> Resume / Retry</>
            ) : (
              <><Pause className="w-3.5 h-3.5 text-amber-400" /> Pause</>
            )}
          </button>

          <button
            disabled={verifying}
            onClick={() => void runVerify()}
            className="px-3 py-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-400 text-xs font-medium flex items-center gap-1.5"
          >
            <ShieldCheck className={`w-3.5 h-3.5 ${verifying ? "animate-pulse" : ""}`} />
            {verifying ? "Verifying..." : "Run QA & Build Checks"}
          </button>

          <button
            onClick={() => void togglePreview()}
            className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 ${
              previewUrl
                ? "bg-rose-500/15 text-rose-400 border border-rose-500/40"
                : "bg-sky-500 hover:bg-sky-600 text-white"
            }`}
          >
            {previewUrl ? <><Square className="w-3.5 h-3.5" /> Stop Preview</> : <><Globe className="w-3.5 h-3.5" /> Launch Preview</>}
          </button>

          <button
            onClick={onOpenDeploy}
            className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium flex items-center gap-1.5"
          >
            <Cloud className="w-3.5 h-3.5" /> Deploy Controls
          </button>
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0">
        {/* Left Sidebar: File Explorer + 9-Agent Pipeline */}
        <aside className="lg:col-span-3 border-r border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b101d] flex flex-col min-h-0 overflow-hidden">
          <div className="px-3 py-2 border-b border-slate-200 dark:border-slate-800 text-xs font-semibold uppercase tracking-wider text-slate-400">
            Isolated File Explorer
          </div>
          <div className="flex-1 overflow-y-auto p-2 space-y-0.5">
            {tree.length === 0 ? (
              <div className="text-xs text-slate-500 p-2">Workspace files provisioning...</div>
            ) : (
              renderTree(tree)
            )}
          </div>
        </aside>

        {/* Center + Bottom Dock */}
        <div className="lg:col-span-9 flex flex-col min-h-0">
          {/* Center Tabs */}
          <div className="flex items-center justify-between px-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0d1322]">
            <div className="flex items-center gap-1">
              {(
                [
                  { id: "pipeline", label: "9-Agent DAG & Activity", icon: Activity },
                  { id: "code", label: selectedFilePath ? selectedFilePath : "Code Editor", icon: Code2 },
                  { id: "preview", label: "Live Preview", icon: Globe },
                  { id: "isolation", label: "Isolation & Contracts", icon: ShieldCheck }
                ] as const
              ).map((tab) => {
                const Icon = tab.icon;
                return (
                  <button
                    key={tab.id}
                    onClick={() => setCenterTab(tab.id)}
                    className={`px-3 py-2.5 text-xs font-medium flex items-center gap-1.5 border-b-2 transition-colors ${
                      centerTab === tab.id
                        ? "border-sky-500 text-sky-400"
                        : "border-transparent text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span className="max-w-[180px] truncate">{tab.label}</span>
                  </button>
                );
              })}
            </div>

            {centerTab === "code" && selectedFilePath && (
              <button
                disabled={!fileDirty || savingFile}
                onClick={() => void saveFile()}
                className="px-2.5 py-1 rounded bg-sky-500 disabled:opacity-40 text-white text-xs flex items-center gap-1"
              >
                <Save className="w-3.5 h-3.5" /> {savingFile ? "Saving..." : "Save"}
              </button>
            )}
          </div>

          {/* Center Viewport */}
          <div className="flex-1 min-h-0 overflow-y-auto bg-white dark:bg-[#070b14]">
            {centerTab === "pipeline" && (
              <div className="p-4 grid grid-cols-1 md:grid-cols-3 gap-3">
                {tasks.map((t) => (
                  <div
                    key={t.id}
                    className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0d1322] p-3.5 space-y-2"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        {renderStatusIcon(t.status)}
                        <span className="font-semibold text-xs">{t.phaseOrder}. {t.agentName}</span>
                      </div>
                      <span className="text-[10px] uppercase px-2 py-0.5 rounded bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-300">
                        {t.status}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-400">
                      Depends on: {t.dependsOn.length ? t.dependsOn.join(", ") : "root"}
                    </div>
                    {t.summary && <div className="text-xs text-emerald-400/90">{t.summary}</div>}
                    {t.errorMessage && <div className="text-xs text-rose-400">{t.errorMessage}</div>}
                  </div>
                ))}
              </div>
            )}

            {centerTab === "code" && (
              selectedFilePath ? (
                <textarea
                  value={fileContent}
                  onChange={(e) => {
                    setFileContent(e.target.value);
                    setFileDirty(true);
                  }}
                  spellCheck={false}
                  className="w-full h-full p-4 bg-[#070b14] text-slate-200 font-mono text-xs leading-relaxed focus:outline-none resize-none"
                />
              ) : (
                <div className="h-full flex items-center justify-center text-sm text-slate-500">
                  Select any file in the Isolated File Explorer to inspect or edit.
                </div>
              )
            )}

            {centerTab === "preview" && (
              previewUrl ? (
                <div className="h-full flex flex-col">
                  <div className="px-3 py-1.5 border-b border-slate-800 bg-slate-900 flex items-center justify-between text-xs">
                    <span className="font-mono text-emerald-400">{previewUrl}</span>
                    <a
                      href={previewUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-sky-400 flex items-center gap-1 hover:underline"
                    >
                      Open external <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                  <iframe title={`${project.slug} preview`} src={previewUrl} className="flex-1 w-full bg-white" />
                </div>
              ) : (
                <div className="h-full flex flex-col items-center justify-center gap-3 p-6 text-center">
                  <Globe className="w-10 h-10 text-slate-500" />
                  <div className="text-sm font-medium">Preview server is stopped</div>
                  <p className="text-xs text-slate-400 max-w-md">
                    Click &ldquo;Launch Preview&rdquo; to boot this project&apos;s isolated Node + Encore server on port {project.port} and render the live app here.
                  </p>
                  <button
                    onClick={() => void togglePreview()}
                    className="px-4 py-2 rounded-lg bg-sky-500 hover:bg-sky-600 text-white text-xs font-medium"
                  >
                    Launch Preview on :{project.port}
                  </button>
                </div>
              )
            )}

            {centerTab === "isolation" && (
              <div className="p-5 space-y-4 max-w-3xl">
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0d1322] p-4 space-y-2 text-xs">
                  <div className="font-semibold text-sm mb-2">Strict Isolation Boundaries</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 font-mono">
                    <div>Workspace: <span className="text-sky-400">{project.workspacePath}</span></div>
                    <div>Git Branch: <span className="text-emerald-400">{project.gitBranch}</span></div>
                    <div>Postgres DB: <span className="text-indigo-400">{project.dbName}</span></div>
                    <div>Redis Prefix: <span className="text-amber-400">{project.redisPrefix}</span></div>
                    <div>MinIO Bucket: <span className="text-purple-400">{project.minioBucket}</span></div>
                    <div>Isolated Port: <span className="text-cyan-400">{project.port}</span></div>
                  </div>
                  {project.verificationSummary && (
                    <div className="pt-2 text-emerald-400">Last Verification: {project.verificationSummary}</div>
                  )}
                </div>

                <div className="flex flex-wrap gap-2">
                  {["README.md", "API_CONTRACTS.md", "DEPLOYMENT.md", ".env.example", "Dockerfile", "docker-compose.yml", "docs/SECURITY_AUDIT.md"].map((f) => (
                    <button
                      key={f}
                      onClick={() => void openFile(f)}
                      className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 text-xs font-mono hover:border-sky-500"
                    >
                      Open {f}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Bottom Dock: Terminal & Build Logs */}
          <div className="h-56 border-t border-slate-200 dark:border-slate-800 bg-[#070b14] flex flex-col">
            <div className="flex items-center justify-between px-3 py-1.5 border-b border-slate-800 bg-[#0b101d]">
              <div className="flex items-center gap-2">
                <button
                  onClick={() => setBottomTab("logs")}
                  className={`px-2.5 py-1 rounded text-xs font-medium ${bottomTab === "logs" ? "bg-sky-500/20 text-sky-400" : "text-slate-400"}`}
                >
                  Build Logs ({logs.length})
                </button>
                <button
                  onClick={() => setBottomTab("terminal")}
                  className={`px-2.5 py-1 rounded text-xs font-medium flex items-center gap-1 ${bottomTab === "terminal" ? "bg-sky-500/20 text-sky-400" : "text-slate-400"}`}
                >
                  <TerminalIcon className="w-3 h-3" /> Terminal
                </button>
              </div>
              {bottomTab === "terminal" && (
                <div className="flex items-center gap-1.5">
                  {[
                    { label: "tsc", cmd: "npx tsc --noEmit" },
                    { label: "vitest", cmd: "npx vitest run" },
                    { label: "build", cmd: "npm run build" },
                    { label: "git", cmd: "git status -sb" }
                  ].map((q) => (
                    <button
                      key={q.label}
                      disabled={termRunning}
                      onClick={() => void runTerminal(q.cmd)}
                      className="px-2 py-0.5 rounded bg-slate-800 hover:bg-slate-700 text-[11px] font-mono text-slate-300"
                    >
                      {q.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {bottomTab === "logs" ? (
              <div className="flex-1 overflow-y-auto p-3 font-mono text-xs space-y-1">
                {logs.map((l) => (
                  <div key={l.id} className="flex gap-2">
                    <span className="text-slate-500 shrink-0">{l.createdAt.slice(11, 19)}</span>
                    <span className="text-indigo-400 shrink-0">[{l.agentId}]</span>
                    <span
                      className={
                        l.level === "error"
                          ? "text-rose-400"
                          : l.level === "success"
                            ? "text-emerald-400"
                            : l.level === "warn"
                              ? "text-amber-400"
                              : "text-slate-300"
                      }
                    >
                      {l.message}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="flex-1 flex flex-col min-h-0">
                <pre className="flex-1 overflow-y-auto p-3 font-mono text-xs text-slate-200 whitespace-pre-wrap">
                  {termOutput}
                </pre>
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void runTerminal();
                  }}
                  className="flex items-center gap-2 px-3 py-1.5 border-t border-slate-800 bg-[#0b101d]"
                >
                  <span className="font-mono text-xs text-emerald-400">$</span>
                  <input
                    value={termCmd}
                    onChange={(e) => setTermCmd(e.target.value)}
                    placeholder="Run command inside isolated project directory..."
                    className="flex-1 bg-transparent font-mono text-xs text-slate-200 focus:outline-none"
                  />
                  <button
                    type="submit"
                    disabled={termRunning}
                    className="px-3 py-1 rounded bg-sky-500 hover:bg-sky-600 text-white text-xs font-medium disabled:opacity-50"
                  >
                    {termRunning ? "Running..." : "Run"}
                  </button>
                </form>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
