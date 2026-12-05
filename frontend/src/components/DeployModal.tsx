import React, { useState } from "react";
import { X, Cloud, ShieldAlert, CheckCircle2, Terminal } from "lucide-react";
import type { ProjectItem } from "../types";

interface Props {
  project: ProjectItem | null;
  onClose: () => void;
}

export function DeployModal({ project, onClose }: Props) {
  const [target, setTarget] = useState<"self-hosted" | "aws" | "gcp">(project?.cloudTarget || "self-hosted");
  const [approvalText, setApprovalText] = useState("");
  const [result, setResult] = useState<{ ok?: boolean; error?: string; commands?: Record<string, string>; artifacts?: Record<string, boolean> } | null>(null);
  const [loading, setLoading] = useState(false);

  if (!project) return null;

  async function runDeployAction(action: "dry-run" | "production-deploy") {
    if (!project) return;
    setLoading(true);
    setResult(null);
    try {
      const res = await fetch(`/api/projects/${project.slug}/deploy`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target, action, confirmApproval: approvalText })
      });
      const data = await res.json();
      setResult(data);
    } catch (err) {
      setResult({ error: err instanceof Error ? err.message : "Failed" });
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
      <div className="w-full max-w-xl rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0d1322] shadow-2xl overflow-hidden">
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200 dark:border-slate-800">
          <div className="flex items-center gap-2">
            <Cloud className="w-5 h-5 text-indigo-400" />
            <h2 className="font-semibold">Deployment Controls — {project.name}</h2>
          </div>
          <button onClick={onClose} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="grid grid-cols-3 gap-2">
            {(["self-hosted", "aws", "gcp"] as const).map((t) => (
              <button
                key={t}
                onClick={() => setTarget(t)}
                className={`px-3 py-2 rounded-lg border text-xs font-medium uppercase tracking-wide ${
                  target === t
                    ? "border-sky-500 bg-sky-500/15 text-sky-400"
                    : "border-slate-200 dark:border-slate-800 text-slate-400"
                }`}
              >
                {t}
              </button>
            ))}
          </div>

          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-200 flex gap-2.5">
            <ShieldAlert className="w-4 h-4 shrink-0 text-amber-400 mt-0.5" />
            <div>
              <div className="font-semibold text-amber-300">Explicit Approval Safety Gate</div>
              <div>
                Dry-run verification inspects Dockerfile, Compose, Encore config, and IaC manifests safely.
                Production deployment requires typing <code className="px-1 py-0.5 bg-black/30 rounded">DEPLOY_APPROVED</code>.
              </div>
            </div>
          </div>

          <div>
            <label className="block text-xs text-slate-400 mb-1">Approval Confirmation Token (only for production deploy)</label>
            <input
              value={approvalText}
              onChange={(e) => setApprovalText(e.target.value)}
              placeholder="Type DEPLOY_APPROVED to unlock production preflight"
              className="w-full px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-sm font-mono"
            />
          </div>

          <div className="flex gap-2">
            <button
              disabled={loading}
              onClick={() => void runDeployAction("dry-run")}
              className="flex-1 py-2 px-3 rounded-lg border border-sky-500/50 bg-sky-500/10 hover:bg-sky-500/20 text-sky-400 text-sm font-medium"
            >
              Run Deployment Dry-Run
            </button>
            <button
              disabled={loading}
              onClick={() => void runDeployAction("production-deploy")}
              className="flex-1 py-2 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-sm font-medium"
            >
              Validate & Approve Release
            </button>
          </div>

          {result && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-950 p-4 text-xs space-y-2">
              {result.error ? (
                <div className="text-rose-400 font-medium">{result.error}</div>
              ) : (
                <>
                  <div className="flex items-center gap-2 text-emerald-400 font-medium">
                    <CheckCircle2 className="w-4 h-4" />
                    Artifacts verified ({JSON.stringify(result.artifacts)})
                  </div>
                  {result.commands && (
                    <div className="space-y-1 pt-1 font-mono text-slate-300">
                      <div className="flex items-center gap-1 text-slate-400">
                        <Terminal className="w-3.5 h-3.5" /> Portable Build Commands:
                      </div>
                      {Object.entries(result.commands).map(([k, v]) => (
                        <div key={k} className="bg-slate-900 px-2 py-1 rounded">
                          <span className="text-sky-400">{k}:</span> {v}
                        </div>
                      ))}
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
