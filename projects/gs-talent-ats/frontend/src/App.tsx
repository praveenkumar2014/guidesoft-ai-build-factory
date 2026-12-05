import React, { useEffect, useState } from "react";
import { Briefcase, Plus, Star, Users, Webhook, LogOut, ShieldCheck } from "lucide-react";
import { api, getStoredToken, setStoredToken } from "./lib/api.ts";
import { PIPELINE_STAGES, STAGE_LABELS, type Application, type DashboardMetrics, type Requisition, type Scorecard, type User, type WebhookEvent } from "./types.ts";
import { AuthGate } from "./components/AuthGate.tsx";
import { RequisitionModal } from "./components/RequisitionModal.tsx";
import { CreateCandidateModal, CandidateDetailModal } from "./components/CandidateModal.tsx";
import { ScorecardModal } from "./components/ScorecardModal.tsx";
import { Badge, Button, Card, ThemeToggle } from "./components/ui.tsx";

export default function App() {
  const [dark, setDark] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [tab, setTab] = useState<"pipeline" | "requisitions" | "scorecards" | "webhooks">("pipeline");

  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [requisitions, setRequisitions] = useState<Requisition[]>([]);
  const [applications, setApplications] = useState<Application[]>([]);
  const [scorecards, setScorecards] = useState<Scorecard[]>([]);
  const [webhooks, setWebhooks] = useState<WebhookEvent[]>([]);

  const [reqModalOpen, setReqModalOpen] = useState(false);
  const [editingReq, setEditingReq] = useState<Requisition | null>(null);
  const [candModalOpen, setCandModalOpen] = useState(false);
  const [detailAppId, setDetailAppId] = useState<string | null>(null);
  const [scorecardModalOpen, setScorecardModalOpen] = useState(false);
  const [scorecardAppId, setScorecardAppId] = useState<string | undefined>(undefined);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  async function refreshAll() {
    const [m, r, a, s, w] = await Promise.all([
      api.getMetrics(),
      api.listRequisitions(),
      api.listApplications(),
      api.listScorecards(),
      api.listWebhookEvents().catch(() => ({ events: [] as WebhookEvent[] }))
    ]);
    setMetrics(m);
    setRequisitions(r.requisitions || []);
    setApplications(a.applications || []);
    setScorecards(s.scorecards || []);
    setWebhooks(w.events || []);
  }

  useEffect(() => {
    const token = getStoredToken();
    if (!token) {
      setLoadingAuth(false);
      return;
    }
    api
      .me()
      .then((res) => {
        setUser(res.user);
        return refreshAll();
      })
      .catch(() => setStoredToken(null))
      .finally(() => setLoadingAuth(false));
  }, []);

  if (loadingAuth) {
    return <div className="min-h-screen flex items-center justify-center text-sm text-slate-400">Loading Talent ATS...</div>;
  }

  if (!user) {
    return (
      <AuthGate
        dark={dark}
        onToggleTheme={() => setDark(!dark)}
        onAuthenticated={(u) => {
          setUser(u);
          void refreshAll();
        }}
      />
    );
  }

  const canEdit = user.role === "admin" || user.role === "editor";

  return (
    <div className="min-h-screen p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-sky-500/15 border border-sky-500/30 flex items-center justify-center text-sky-400">
            <Briefcase className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-lg font-bold">GS Talent ATS &amp; Interview Hub</h1>
            <p className="text-xs text-slate-400">Encore.ts + PostgreSQL • {user.email} ({user.role})</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <ThemeToggle dark={dark} onToggle={() => setDark(!dark)} />
          {canEdit && (
            <>
              <Button size="sm" variant="secondary" onClick={() => { setEditingReq(null); setReqModalOpen(true); }}>
                <Plus className="w-3.5 h-3.5" /> Requisition
              </Button>
              <Button size="sm" onClick={() => setCandModalOpen(true)}>
                <Plus className="w-3.5 h-3.5" /> Candidate
              </Button>
            </>
          )}
          <Button size="sm" variant="ghost" onClick={() => { setStoredToken(null); setUser(null); }}>
            <LogOut className="w-3.5 h-3.5" /> Sign out
          </Button>
        </div>
      </header>

      {metrics && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <Card className="p-4"><div className="text-xs text-slate-400">Open Requisitions</div><div className="text-2xl font-bold mt-1">{metrics.open_requisitions}</div></Card>
          <Card className="p-4"><div className="text-xs text-slate-400">Active Candidates</div><div className="text-2xl font-bold mt-1">{metrics.total_active_applications}</div></Card>
          <Card className="p-4"><div className="text-xs text-slate-400">Scorecards Logged</div><div className="text-2xl font-bold mt-1">{metrics.total_scorecards}</div></Card>
          <Card className="p-4"><div className="text-xs text-slate-400">Avg Rubric Score</div><div className="text-2xl font-bold mt-1">{metrics.average_rubric_score.toFixed(1)}</div></Card>
        </div>
      )}

      <div className="flex items-center gap-2 border-b border-slate-200 dark:border-slate-800 pb-2">
        {(
          [
            { id: "pipeline", label: "Candidate Pipeline", icon: Users },
            { id: "requisitions", label: "Job Requisitions", icon: Briefcase },
            { id: "scorecards", label: "Scorecards", icon: Star },
            { id: "webhooks", label: "Job Board Webhooks", icon: Webhook }
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium flex items-center gap-1.5 ${
                tab === t.id ? "bg-sky-500/15 text-sky-400" : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Icon className="w-3.5 h-3.5" /> {t.label}
            </button>
          );
        })}
      </div>

      {tab === "pipeline" && (
        <div className="grid grid-cols-1 md:grid-cols-5 gap-3">
          {PIPELINE_STAGES.map((stage) => {
            const list = applications.filter((a) => a.current_stage === stage);
            return (
              <Card key={stage} className="p-3 space-y-2.5">
                <div className="flex items-center justify-between text-xs font-semibold">
                  <span>{STAGE_LABELS[stage]}</span>
                  <Badge tone="primary">{list.length}</Badge>
                </div>
                <div className="space-y-2">
                  {list.map((app) => (
                    <div
                      key={app.id}
                      onClick={() => setDetailAppId(app.id)}
                      className="cursor-pointer rounded-lg border border-slate-200 dark:border-slate-800 p-2.5 hover:border-sky-500 text-xs space-y-1"
                    >
                      <div className="font-medium">{app.candidate_name}</div>
                      <div className="text-[11px] text-slate-400 truncate">{app.requisition_title || app.candidate_email}</div>
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-amber-400">★ {app.rating_avg.toFixed(1)}</span>
                        <span className="text-slate-400">{app.scorecard_count} reviews</span>
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {tab === "requisitions" && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {requisitions.map((r) => (
            <Card key={r.id} className="p-4 flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-sm">{r.title}</span>
                  <Badge tone={r.status === "open" ? "success" : "neutral"}>{r.status}</Badge>
                </div>
                <div className="text-xs text-slate-400 mt-1">{r.department} • {r.location} • {r.headcount} open</div>
              </div>
              {canEdit && (
                <Button size="sm" variant="secondary" onClick={() => { setEditingReq(r); setReqModalOpen(true); }}>
                  Edit
                </Button>
              )}
            </Card>
          ))}
        </div>
      )}

      {tab === "scorecards" && (
        <div className="space-y-3">
          {canEdit && (
            <Button size="sm" onClick={() => { setScorecardAppId(applications[0]?.id); setScorecardModalOpen(true); }}>
              <Plus className="w-3.5 h-3.5" /> Submit Scorecard
            </Button>
          )}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {scorecards.map((s) => (
              <Card key={s.id} className="p-4 space-y-1.5">
                <div className="flex items-center justify-between text-sm font-medium">
                  <span>{s.candidate_name || s.application_id} — {s.interview_round}</span>
                  <Badge tone="accent">{s.recommendation}</Badge>
                </div>
                <div className="text-xs text-slate-400">Overall: {s.overall_score.toFixed(1)}/5 • Interviewer: {s.interviewer_name}</div>
                <div className="text-xs">{s.summary}</div>
              </Card>
            ))}
          </div>
        </div>
      )}

      {tab === "webhooks" && (
        <Card className="p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <ShieldCheck className="w-4 h-4 text-emerald-400" /> HMAC-SHA256 Webhook Log ({webhooks.length})
            </div>
            {canEdit && (
              <Button size="sm" onClick={() => void api.simulateWebhook({ provider: "LinkedIn", event_type: "application.created", candidate: { name: "Alex Mercer", email: "alex.mercer@example.com" } }).then(() => refreshAll())}>
                Simulate Job-Board Webhook
              </Button>
            )}
          </div>
          <div className="space-y-2 text-xs font-mono">
            {webhooks.map((w) => (
              <div key={w.id} className="p-2.5 rounded-lg border border-slate-800 flex items-center justify-between">
                <span>[{w.direction}] {w.provider} • {w.event_type}</span>
                <Badge tone={w.signature_valid ? "success" : "danger"}>{w.status}</Badge>
              </div>
            ))}
          </div>
        </Card>
      )}

      <RequisitionModal open={reqModalOpen} initial={editingReq} onClose={() => setReqModalOpen(false)} onSaved={() => void refreshAll()} />
      <CreateCandidateModal open={candModalOpen} requisitions={requisitions} onClose={() => setCandModalOpen(false)} onSaved={() => void refreshAll()} />
      <CandidateDetailModal
        applicationId={detailAppId}
        canEdit={canEdit}
        onClose={() => setDetailAppId(null)}
        onOpenScorecard={(appId) => { setDetailAppId(null); setScorecardAppId(appId); setScorecardModalOpen(true); }}
        onUpdated={() => void refreshAll()}
      />
      <ScorecardModal open={scorecardModalOpen} applications={applications} defaultApplicationId={scorecardAppId} onClose={() => setScorecardModalOpen(false)} onSaved={() => void refreshAll()} />
    </div>
  );
}
