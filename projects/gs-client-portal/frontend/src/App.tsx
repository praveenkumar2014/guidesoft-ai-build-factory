import React, { useEffect, useState } from "react";
import { Briefcase, CheckCircle2, DollarSign, FolderKanban, LogOut, Moon, Plus, ShieldCheck, Sun, Webhook } from "lucide-react";
import { api } from "./lib/api";
import type { BudgetEntry, Deliverable, Engagement, Milestone, PortalSummary, User, WebhookEvent } from "./lib/types";

export default function App() {
  const [dark, setDark] = useState(true);
  const [token, setToken] = useState(() => localStorage.getItem("gs_client_portal_token") || "");
  const [user, setUser] = useState<User | null>(null);
  const [email, setEmail] = useState("admin@gsclient.local");
  const [password, setPassword] = useState("ClientPass123!");
  const [fullName, setFullName] = useState("Portal Admin");
  const [company, setCompany] = useState("GuideSoft Solutions");
  const [error, setError] = useState("");

  const [summary, setSummary] = useState<PortalSummary | null>(null);
  const [engagements, setEngagements] = useState<Engagement[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [milestones, setMilestones] = useState<Milestone[]>([]);
  const [deliverables, setDeliverables] = useState<Deliverable[]>([]);
  const [budgetEntries, setBudgetEntries] = useState<BudgetEntry[]>([]);
  const [webhooks, setWebhooks] = useState<WebhookEvent[]>([]);

  const [newTitle, setNewTitle] = useState("");
  const [newClient, setNewClient] = useState("Acme Enterprise");

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  async function loadPortal(tok = token) {
    if (!tok) return;
    const [me, sum, engs, wh] = await Promise.all([
      api.me(tok),
      api.getSummary(tok),
      api.listEngagements(tok),
      api.listWebhookEvents(tok).catch(() => ({ events: [] as WebhookEvent[] }))
    ]);
    setUser(me.user);
    setSummary(sum);
    setEngagements(engs.engagements || []);
    setWebhooks(wh.events || []);
    const targetId = selectedId || engs.engagements?.[0]?.id || "";
    if (targetId) {
      setSelectedId(targetId);
      const detail = await api.getEngagementDetail(tok, targetId);
      setMilestones(detail.milestones || []);
      setDeliverables(detail.deliverables || []);
      setBudgetEntries(detail.budgetEntries || []);
    }
  }

  useEffect(() => {
    if (token) void loadPortal(token).catch(() => { localStorage.removeItem("gs_client_portal_token"); setToken(""); });
  }, [token]);

  async function handleAuth(mode: "login" | "register") {
    setError("");
    try {
      const res = mode === "register"
        ? await api.register({ email, password, fullName, company, role: "admin" })
        : await api.login({ email, password });
      localStorage.setItem("gs_client_portal_token", res.token);
      setToken(res.token);
      setUser(res.user);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Authentication failed");
    }
  }

  async function createEngagement(e: React.FormEvent) {
    e.preventDefault();
    if (!newTitle.trim()) return;
    await api.createEngagement(token, {
      code: `ENG-${Math.floor(100 + Math.random() * 900)}`,
      clientName: newClient,
      title: newTitle,
      description: "Autonomous client delivery engagement",
      status: "active",
      totalBudgetCents: 2500000,
      accountLeadEmail: user?.email || "lead@guidesoft.local",
      startDate: "2026-12-01",
      targetEndDate: "2027-03-01",
      currency: "USD"
    });
    setNewTitle("");
    await loadPortal();
  }

  async function transitionMilestone(id: string, targetStatus: "in_review" | "approved") {
    await api.transitionMilestone(token, id, { targetStatus, reviewerNotes: "Updated from client portal" });
    await loadPortal();
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-[#070b14] text-slate-900 dark:text-slate-100 p-4 sm:p-6 max-w-6xl mx-auto space-y-6">
      <header className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <FolderKanban className="w-7 h-7 text-indigo-400" />
          <div>
            <h1 className="text-lg font-bold">GS IT Solutions Client Portal</h1>
            <p className="text-xs text-slate-400">Engagements, Milestone Sign-Off, Deliverables &amp; Budget Ledger</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={() => setDark(!dark)} className="p-2 rounded-lg border border-slate-700">
            {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
          {user && (
            <button onClick={() => { localStorage.removeItem("gs_client_portal_token"); setToken(""); setUser(null); }} className="px-3 py-1.5 rounded-lg border border-slate-700 text-xs flex items-center gap-1">
              <LogOut className="w-3.5 h-3.5" /> Sign out ({user.role})
            </button>
          )}
        </div>
      </header>

      {!user ? (
        <div className="max-w-md mx-auto rounded-2xl border border-slate-800 bg-[#0d1322] p-6 space-y-3">
          <h2 className="font-semibold">Client Portal Access</h2>
          {error && <div className="text-xs text-rose-400">{error}</div>}
          <input value={fullName} onChange={(e) => setFullName(e.target.value)} placeholder="Full Name" className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-sm" />
          <input value={company} onChange={(e) => setCompany(e.target.value)} placeholder="Company" className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-sm" />
          <input value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email" className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-sm" />
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" className="w-full px-3 py-2 rounded bg-slate-950 border border-slate-800 text-sm" />
          <div className="flex gap-2">
            <button onClick={() => void handleAuth("register")} className="flex-1 py-2 rounded-lg bg-sky-500 text-white text-sm font-medium">Create Admin</button>
            <button onClick={() => void handleAuth("login")} className="flex-1 py-2 rounded-lg border border-slate-700 text-sm font-medium">Login</button>
          </div>
        </div>
      ) : (
        <div className="space-y-5">
          {summary && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div className="rounded-xl border border-slate-800 bg-[#0d1322] p-4"><div className="text-xs text-slate-400">Engagements</div><div className="text-2xl font-bold mt-1">{summary.totalEngagements}</div></div>
              <div className="rounded-xl border border-slate-800 bg-[#0d1322] p-4"><div className="text-xs text-slate-400">Active</div><div className="text-2xl font-bold mt-1">{summary.activeEngagements}</div></div>
              <div className="rounded-xl border border-slate-800 bg-[#0d1322] p-4"><div className="text-xs text-slate-400">Pending Review</div><div className="text-2xl font-bold mt-1">{summary.pendingReviewCount}</div></div>
              <div className="rounded-xl border border-slate-800 bg-[#0d1322] p-4"><div className="text-xs text-slate-400">Budget Allocated</div><div className="text-2xl font-bold mt-1">${(summary.totalBudgetCents / 100).toLocaleString()}</div></div>
            </div>
          )}

          <div className="flex flex-wrap gap-2 items-center">
            <form onSubmit={createEngagement} className="flex-1 flex gap-2">
              <input value={newClient} onChange={(e) => setNewClient(e.target.value)} placeholder="Client" className="w-40 px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-xs" />
              <input value={newTitle} onChange={(e) => setNewTitle(e.target.value)} placeholder="New engagement title..." className="flex-1 px-3 py-2 rounded-lg bg-slate-900 border border-slate-800 text-xs" />
              <button type="submit" className="px-3 py-2 rounded-lg bg-sky-500 text-white text-xs font-medium flex items-center gap-1"><Plus className="w-3.5 h-3.5" /> Create</button>
            </form>
            <button onClick={() => void api.seedSample(token).then(() => loadPortal())} className="px-3 py-2 rounded-lg border border-slate-700 text-xs">
              Seed Sample Engagement
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div className="space-y-2">
              <div className="text-xs font-semibold uppercase text-slate-400">Engagements ({engagements.length})</div>
              {engagements.map((eng) => (
                <div key={eng.id} onClick={() => { setSelectedId(eng.id); void loadPortal(); }} className={`cursor-pointer rounded-xl border p-3 text-xs ${selectedId === eng.id ? "border-sky-500 bg-sky-500/10" : "border-slate-800 bg-[#0d1322]"}`}>
                  <div className="font-semibold">{eng.title}</div>
                  <div className="text-slate-400 mt-1">{eng.clientName} • {eng.status}</div>
                </div>
              ))}
            </div>

            <div className="md:col-span-2 space-y-3">
              <div className="text-xs font-semibold uppercase text-slate-400">Milestones ({milestones.length}) • Deliverables ({deliverables.length}) • Budget Entries ({budgetEntries.length})</div>
              {milestones.map((m) => (
                <div key={m.id} className="rounded-xl border border-slate-800 bg-[#0d1322] p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <div className="font-semibold flex items-center gap-2"><Briefcase className="w-3.5 h-3.5 text-sky-400" /> {m.title}</div>
                    <div className="text-slate-400 mt-0.5">{m.description} • <span className="text-emerald-400">{m.status}</span></div>
                  </div>
                  <div className="flex gap-1.5">
                    <button onClick={() => void transitionMilestone(m.id, "in_review")} className="px-2.5 py-1 rounded border border-slate-700">Submit</button>
                    <button onClick={() => void transitionMilestone(m.id, "approved")} className="px-2.5 py-1 rounded bg-emerald-600 text-white flex items-center gap-1"><CheckCircle2 className="w-3 h-3" /> Approve</button>
                  </div>
                </div>
              ))}
              <div className="rounded-xl border border-slate-800 bg-[#0d1322] p-3.5 text-xs space-y-1.5">
                <div className="font-semibold flex items-center gap-2"><Webhook className="w-3.5 h-3.5 text-indigo-400" /> Signed Webhook Events ({webhooks.length})</div>
                {webhooks.slice(0, 5).map((w) => (
                  <div key={w.id} className="flex justify-between font-mono text-[11px] text-slate-400">
                    <span>{w.eventType}</span>
                    <span className="text-emerald-400">{w.verified ? "verified" : "unverified"}</span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
