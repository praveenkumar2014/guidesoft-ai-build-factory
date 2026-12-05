import React, { useEffect, useState } from "react";
import {
  Activity,
  Bot,
  CheckCircle2,
  Clock,
  Cpu,
  Database,
  FolderGit2,
  GitBranch,
  Layers,
  Moon,
  PauseCircle,
  Plus,
  RefreshCw,
  Rocket,
  Server,
  ShieldCheck,
  Sun,
  Zap
} from "lucide-react";
import { StudioWorkspace } from "./components/StudioWorkspace";
import { NewBuildModal } from "./components/NewBuildModal";
import { DeployModal } from "./components/DeployModal";
import type { AgentUtilization, LedgerSummary, ProjectItem, QueueItem } from "./types";

export default function App() {
  const [dark, setDark] = useState(true);
  const [projects, setProjects] = useState<ProjectItem[]>([]);
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [ledger, setLedger] = useState<LedgerSummary | null>(null);
  const [agents, setAgents] = useState<AgentUtilization[]>([]);
  const [concurrency, setConcurrency] = useState<{ maxConcurrent: number; activeCount: number }>({
    maxConcurrent: 12,
    activeCount: 0
  });

  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [newBuildOpen, setNewBuildOpen] = useState(false);
  const [deployProject, setDeployProject] = useState<ProjectItem | null>(null);
  const [sseConnected, setSseConnected] = useState(false);
  const [statusFilter, setStatusFilter] = useState<string>("all");

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  async function fetchState() {
    const res = await fetch("/api/projects");
    if (!res.ok) return;
    const data = await res.json();
    setProjects(data.projects || []);
    setQueue(data.queue || []);
    setLedger(data.ledger || null);
    setConcurrency(data.concurrency || { maxConcurrent: 12, activeCount: 0 });
    setAgents(data.agents || []);
  }

  useEffect(() => {
    void fetchState();
    const es = new EventSource("/api/events");
    es.onopen = () => setSseConnected(true);
    es.onerror = () => setSseConnected(false);
    es.onmessage = () => {
      void fetchState();
    };
    const poll = setInterval(() => void fetchState(), 5000);
    return () => {
      es.close();
      clearInterval(poll);
    };
  }, []);

  async function syncWorkspaces() {
    await fetch("/api/projects/sync", { method: "POST" });
    await fetchState();
  }

  const activeProject = selectedSlug ? projects.find((p) => p.slug === selectedSlug) || null : null;
  const filteredProjects = statusFilter === "all" ? projects : projects.filter((p) => p.status === statusFilter);

  return (
    <div className="min-h-screen flex flex-col">
      {/* Global Studio Topbar */}
      <header className="h-14 px-4 border-b border-slate-200 dark:border-slate-800 bg-white/90 dark:bg-[#0b101d]/95 backdrop-blur flex items-center justify-between sticky top-0 z-30">
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-sky-500 to-indigo-600 flex items-center justify-center text-white shadow">
            <Rocket className="w-4 h-4" />
          </div>
          <div>
            <div className="font-bold text-sm tracking-tight flex items-center gap-2">
              GUIDESOFT AI BUILD FACTORY
              <span className="text-[10px] px-2 py-0.5 rounded-full bg-indigo-500/15 text-indigo-400 font-semibold">
                Encore.ts + Leap Studio
              </span>
            </div>
            <div className="text-[11px] text-slate-400 hidden sm:block">
              Autonomous Multi-Project Orchestrator • 9-Agent Pipeline • Self-Hosted OSS Stack
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="hidden md:flex items-center gap-2 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 text-xs">
            <span className={`w-2 h-2 rounded-full ${sseConnected ? "bg-emerald-400 animate-pulse" : "bg-amber-400"}`} />
            <span className="text-slate-400">Concurrency:</span>
            <span className="font-mono font-semibold text-sky-400">
              {concurrency.activeCount}/{concurrency.maxConcurrent} workers
            </span>
          </div>

          <button
            onClick={() => void syncWorkspaces()}
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-800 text-xs flex items-center gap-1.5 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="Sync isolated workspaces"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Sync</span>
          </button>

          <button
            onClick={() => setDark(!dark)}
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-800 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="Toggle Dark/Light Theme"
          >
            {dark ? <Sun className="w-4 h-4 text-amber-400" /> : <Moon className="w-4 h-4 text-slate-700" />}
          </button>

          <button
            onClick={() => setNewBuildOpen(true)}
            className="px-3 py-1.5 rounded-lg bg-sky-500 hover:bg-sky-600 text-white text-xs font-semibold flex items-center gap-1.5 shadow-sm"
          >
            <Plus className="w-4 h-4" /> New Build Request
          </button>
        </div>
      </header>

      {activeProject ? (
        <StudioWorkspace
          project={activeProject}
          onBack={() => setSelectedSlug(null)}
          onRefresh={() => void fetchState()}
          onOpenDeploy={() => setDeployProject(activeProject)}
        />
      ) : (
        <main className="flex-1 max-w-7xl w-full mx-auto p-4 sm:p-6 space-y-6">
          {/* Task Ledger KPIs */}
          <section className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            {[
              { label: "Total Projects", val: ledger?.total ?? projects.length, icon: Layers, tone: "text-sky-400", key: "all" },
              { label: "Completed", val: ledger?.counts.completed ?? 0, icon: CheckCircle2, tone: "text-emerald-400", key: "completed" },
              { label: "Running", val: ledger?.counts.running ?? 0, icon: Zap, tone: "text-indigo-400", key: "running" },
              { label: "Blocked / Paused", val: (ledger?.counts.blocked ?? 0) + (ledger?.counts.failed ?? 0), icon: PauseCircle, tone: "text-amber-400", key: "blocked" },
              { label: "Pending / Queued", val: (ledger?.counts.pending ?? 0) + (ledger?.queueDepth ?? 0), icon: Clock, tone: "text-slate-400", key: "pending" }
            ].map((kpi) => {
              const Icon = kpi.icon;
              const active = statusFilter === kpi.key;
              return (
                <button
                  key={kpi.label}
                  onClick={() => setStatusFilter(kpi.key)}
                  className={`text-left rounded-xl border p-4 transition-all ${
                    active
                      ? "border-sky-500 bg-sky-500/10"
                      : "border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1322] hover:border-slate-700"
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-slate-400">{kpi.label}</span>
                    <Icon className={`w-4 h-4 ${kpi.tone}`} />
                  </div>
                  <div className="text-2xl font-bold mt-1">{kpi.val}</div>
                </button>
              );
            })}
          </section>

          {/* 9-Agent Fleet Utilization + Request Queue */}
          <section className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-8 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1322] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 font-semibold text-sm">
                  <Bot className="w-4 h-4 text-sky-400" /> Specialized 9-Agent Fleet
                </div>
                <span className="text-xs text-slate-400">DAG Dependency Orchestration</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                {agents.map((a) => (
                  <div key={a.agentId} className="rounded-xl border border-slate-200 dark:border-slate-800/80 bg-slate-50 dark:bg-[#080d19] p-3">
                    <div className="flex items-center justify-between text-xs font-medium">
                      <span>{a.order}. {a.name}</span>
                      {a.runningCount > 0 && <span className="w-2 h-2 rounded-full bg-sky-400 animate-ping" />}
                    </div>
                    <div className="flex items-center gap-3 mt-2 text-[11px] text-slate-400">
                      <span className="text-emerald-400">{a.completedCount} done</span>
                      <span className="text-sky-400">{a.runningCount} active</span>
                      {a.failedCount > 0 && <span className="text-rose-400">{a.failedCount} err</span>}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="lg:col-span-4 rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1322] p-4 flex flex-col">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-2 font-semibold text-sm">
                  <Cpu className="w-4 h-4 text-indigo-400" /> Build Request Queue
                </div>
                <span className="text-xs font-mono text-slate-400">{queue.length} items</span>
              </div>
              <div className="flex-1 space-y-2 overflow-y-auto max-h-56">
                {queue.length === 0 ? (
                  <div className="text-xs text-slate-500 py-6 text-center">
                    All active workspaces synced. Click &ldquo;New Build Request&rdquo; to enqueue another autonomous app.
                  </div>
                ) : (
                  queue.map((q) => (
                    <div
                      key={q.id}
                      onClick={() => setSelectedSlug(q.slug)}
                      className="cursor-pointer rounded-lg border border-slate-200 dark:border-slate-800 p-2.5 text-xs hover:border-sky-500"
                    >
                      <div className="flex items-center justify-between font-medium">
                        <span className="font-mono text-sky-400">{q.slug}</span>
                        <span className="uppercase text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">{q.status}</span>
                      </div>
                      <div className="text-[11px] text-slate-400 mt-1">
                        Priority: {q.priority} • Attempts: {q.attempts} • Token: {q.resumeToken.slice(0, 8)}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </section>

          {/* Isolated Projects Grid */}
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-semibold text-base flex items-center gap-2">
                <FolderGit2 className="w-5 h-5 text-emerald-400" />
                Isolated Project Workspaces ({filteredProjects.length})
              </h2>
              <div className="text-xs text-slate-400">
                Zero shared files, Git branches, env vars, credentials, or databases
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {filteredProjects.map((p) => (
                <div
                  key={p.id}
                  onClick={() => setSelectedSlug(p.slug)}
                  className="cursor-pointer group rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1322] p-4 hover:border-sky-500/70 transition-all space-y-3 shadow-sm"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="font-semibold text-sm group-hover:text-sky-400 transition-colors">{p.name}</h3>
                      <div className="text-xs font-mono text-slate-400">{p.slug}</div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[11px] font-medium ${
                        p.status === "completed"
                          ? "bg-emerald-500/15 text-emerald-400"
                          : p.status === "running"
                            ? "bg-sky-500/15 text-sky-400"
                            : p.status === "failed"
                              ? "bg-rose-500/15 text-rose-400"
                              : "bg-amber-500/15 text-amber-400"
                      }`}
                    >
                      {p.status}
                    </span>
                  </div>

                  <p className="text-xs text-slate-500 dark:text-slate-400 line-clamp-2">{p.description}</p>

                  {/* Progress bar */}
                  <div className="space-y-1">
                    <div className="flex justify-between text-[11px] text-slate-400">
                      <span>9-Agent Pipeline</span>
                      <span className="font-mono">{p.progress}%</span>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                      <div
                        className={`h-full transition-all ${p.status === "completed" ? "bg-emerald-500" : "bg-sky-500"}`}
                        style={{ width: `${p.progress}%` }}
                      />
                    </div>
                  </div>

                  <div className="pt-2 border-t border-slate-100 dark:border-slate-800/80 grid grid-cols-2 gap-1.5 text-[11px] font-mono text-slate-400">
                    <div className="flex items-center gap-1 truncate"><GitBranch className="w-3 h-3 text-emerald-400 shrink-0" /> {p.gitBranch}</div>
                    <div className="flex items-center gap-1 truncate"><Database className="w-3 h-3 text-indigo-400 shrink-0" /> {p.dbName}</div>
                    <div className="flex items-center gap-1 truncate"><Server className="w-3 h-3 text-sky-400 shrink-0" /> port:{p.port}</div>
                    <div className="flex items-center gap-1 truncate">
                      <ShieldCheck className="w-3 h-3 text-amber-400 shrink-0" />
                      {p.lastVerifiedAt ? "verified" : "pending check"}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </section>
        </main>
      )}

      <NewBuildModal
        open={newBuildOpen}
        onClose={() => setNewBuildOpen(false)}
        onCreated={(slug) => {
          void fetchState();
          setSelectedSlug(slug);
        }}
      />

      <DeployModal project={deployProject} onClose={() => setDeployProject(null)} />
    </div>
  );
}
