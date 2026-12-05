import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Eye,
  Filter,
  Globe,
  KeyRound,
  Lock,
  LogOut,
  Plus,
  RefreshCw,
  Server,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  Users,
  Webhook,
  Zap,
  Edit3
} from "lucide-react";
import {
  api,
  getStoredToken,
  setStoredToken,
  type Incident,
  type IncidentSeverity,
  type IncidentStatus,
  type MetricsSummary,
  type Monitor,
  type MonitorStatus,
  type PublicStatusSummary,
  type Role,
  type UptimeCheck,
  type User,
  type WebhookDelivery
} from "./lib/api";
import {
  Badge,
  Button,
  Card,
  Input,
  Modal,
  Select,
  StatCard,
  Textarea,
  ThemeToggle,
  cn
} from "./components/ui";

type TabId = "overview" | "monitors" | "incidents" | "webhooks" | "public";

function statusTone(status: MonitorStatus): "success" | "warning" | "danger" {
  if (status === "up") return "success";
  if (status === "degraded") return "warning";
  return "danger";
}

function severityTone(severity: IncidentSeverity): "danger" | "warning" | "primary" | "neutral" {
  if (severity === "critical") return "danger";
  if (severity === "high") return "warning";
  if (severity === "medium") return "primary";
  return "neutral";
}

function incidentStatusTone(status: IncidentStatus): "danger" | "warning" | "success" {
  if (status === "open") return "danger";
  if (status === "acknowledged") return "warning";
  return "success";
}

function roleTone(role: Role): "accent" | "primary" | "neutral" {
  if (role === "admin") return "accent";
  if (role === "editor") return "primary";
  return "neutral";
}

function formatTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  });
}

export function App() {
  const [dark, setDark] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [authForm, setAuthForm] = useState({ email: "", name: "", password: "" });

  const [activeTab, setActiveTab] = useState<TabId>("overview");
  const [toast, setToast] = useState<{ type: "ok" | "err"; message: string } | null>(null);

  // Domain state
  const [publicStatus, setPublicStatus] = useState<PublicStatusSummary | null>(null);
  const [monitors, setMonitors] = useState<Monitor[]>([]);
  const [metrics, setMetrics] = useState<MetricsSummary | null>(null);
  const [incidents, setIncidents] = useState<Incident[]>([]);
  const [deliveries, setDeliveries] = useState<WebhookDelivery[]>([]);
  const [teamUsers, setTeamUsers] = useState<User[]>([]);
  const [busy, setBusy] = useState(false);

  // Filters
  const [monitorSearch, setMonitorSearch] = useState("");
  const [monitorStatusFilter, setMonitorStatusFilter] = useState("");
  const [monitorRegionFilter, setMonitorRegionFilter] = useState("");
  const [incidentStatusFilter, setIncidentStatusFilter] = useState("");
  const [incidentSeverityFilter, setIncidentSeverityFilter] = useState("");

  // Modals & Drawers
  const [monitorModalOpen, setMonitorModalOpen] = useState(false);
  const [editingMonitor, setEditingMonitor] = useState<Monitor | null>(null);
  const [monitorForm, setMonitorForm] = useState({
    name: "",
    url: "https://",
    method: "GET" as "GET" | "POST" | "HEAD",
    region: "us-east" as "us-east" | "us-west" | "eu-west" | "ap-south",
    intervalSeconds: 60,
    timeoutMs: 5000,
    expectedStatus: 200,
    isPublic: true
  });

  const [checksModalMonitor, setChecksModalMonitor] = useState<Monitor | null>(null);
  const [checksData, setChecksData] = useState<{
    metrics: { avg: number; p50: number; p95: number };
    checks: UptimeCheck[];
  } | null>(null);

  const [incidentModalOpen, setIncidentModalOpen] = useState(false);
  const [incidentForm, setIncidentForm] = useState({
    monitorId: "",
    title: "",
    description: "",
    severity: "high" as IncidentSeverity
  });

  const [actionIncident, setActionIncident] = useState<{
    incident: Incident;
    mode: "acknowledge" | "resolve";
  } | null>(null);
  const [actionNote, setActionNote] = useState("");

  const [webhookForm, setWebhookForm] = useState({
    eventType: "alert.fired" as "monitor.down" | "monitor.degraded" | "monitor.recovered" | "alert.fired",
    monitorId: "",
    severity: "high" as IncidentSeverity,
    title: "Synthetic Edge Latency Spike",
    description: "Tail latency crossed 500ms SLA threshold in us-east edge PoP"
  });
  const [lastWebhookDispatch, setLastWebhookDispatch] = useState<{
    deliveryId: string;
    timestamp: string;
    signature: string;
    incidentId: string;
  } | null>(null);

  const [newUserForm, setNewUserForm] = useState({
    email: "",
    name: "",
    password: "",
    role: "editor" as Role
  });

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  const notify = useCallback((type: "ok" | "err", message: string) => {
    setToast({ type, message });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toast]);

  const loadPublicStatus = useCallback(async () => {
    try {
      const data = await api.getPublicStatus();
      setPublicStatus(data);
    } catch {
      // ignore initial transient error
    }
  }, []);

  const loadAuthenticatedWorkspace = useCallback(
    async (currentUser: User) => {
      setBusy(true);
      try {
        const [monRes, metRes, incRes, delRes, pubRes] = await Promise.all([
          api.listMonitors({
            status: monitorStatusFilter || undefined,
            region: monitorRegionFilter || undefined,
            search: monitorSearch || undefined
          }),
          api.getMetricsSummary(),
          api.listIncidents({
            status: incidentStatusFilter || undefined,
            severity: incidentSeverityFilter || undefined
          }),
          api.listWebhookDeliveries(),
          api.getPublicStatus()
        ]);
        setMonitors(monRes.monitors);
        setMetrics(metRes);
        setIncidents(incRes.incidents);
        setDeliveries(delRes.deliveries);
        setPublicStatus(pubRes);

        if (currentUser.role === "admin") {
          const usrRes = await api.listUsers();
          setTeamUsers(usrRes.users);
        } else {
          setTeamUsers([]);
        }
      } catch (err) {
        notify("err", err instanceof Error ? err.message : "Failed to load telemetry workspace");
      } finally {
        setBusy(false);
      }
    },
    [
      monitorStatusFilter,
      monitorRegionFilter,
      monitorSearch,
      incidentStatusFilter,
      incidentSeverityFilter,
      notify
    ]
  );

  useEffect(() => {
    void loadPublicStatus();
    const token = getStoredToken();
    if (!token) {
      setAuthLoading(false);
      return;
    }
    api
      .me()
      .then((res) => {
        setUser(res.user);
      })
      .catch(() => {
        setStoredToken(null);
      })
      .finally(() => {
        setAuthLoading(false);
      });
  }, [loadPublicStatus]);

  useEffect(() => {
    if (user) {
      void loadAuthenticatedWorkspace(user);
    }
  }, [user, loadAuthenticatedWorkspace]);

  const canEdit = user?.role === "admin" || user?.role === "editor";
  const isAdmin = user?.role === "admin";

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res =
        authMode === "login"
          ? await api.login({ email: authForm.email, password: authForm.password })
          : await api.register({ email: authForm.email, name: authForm.name, password: authForm.password });
      setStoredToken(res.token);
      setUser(res.user);
      setAuthForm({ email: "", name: "", password: "" });
      notify("ok", `Authenticated as ${res.user.name} (${res.user.role})`);
    } catch (err) {
      notify("err", err instanceof Error ? err.message : "Authentication failed");
    }
  };

  const handleLogout = () => {
    setStoredToken(null);
    setUser(null);
    setMonitors([]);
    setIncidents([]);
    setDeliveries([]);
    setTeamUsers([]);
    void loadPublicStatus();
  };

  const openCreateMonitor = () => {
    setEditingMonitor(null);
    setMonitorForm({
      name: "",
      url: "https://",
      method: "GET",
      region: "us-east",
      intervalSeconds: 60,
      timeoutMs: 5000,
      expectedStatus: 200,
      isPublic: true
    });
    setMonitorModalOpen(true);
  };

  const openEditMonitor = (m: Monitor) => {
    setEditingMonitor(m);
    setMonitorForm({
      name: m.name,
      url: m.url,
      method: m.method,
      region: m.region,
      intervalSeconds: m.intervalSeconds,
      timeoutMs: m.timeoutMs,
      expectedStatus: m.expectedStatus,
      isPublic: m.isPublic
    });
    setMonitorModalOpen(true);
  };

  const handleSaveMonitor = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingMonitor) {
        await api.updateMonitor(editingMonitor.id, monitorForm);
        notify("ok", `Updated monitor "${monitorForm.name}"`);
      } else {
        await api.createMonitor(monitorForm);
        notify("ok", `Created monitor "${monitorForm.name}"`);
      }
      setMonitorModalOpen(false);
      if (user) await loadAuthenticatedWorkspace(user);
    } catch (err) {
      notify("err", err instanceof Error ? err.message : "Failed to save monitor");
    }
  };

  const handleDeleteMonitor = async (m: Monitor) => {
    try {
      await api.deleteMonitor(m.id);
      notify("ok", `Deleted monitor "${m.name}"`);
      if (user) await loadAuthenticatedWorkspace(user);
    } catch (err) {
      notify("err", err instanceof Error ? err.message : "Delete failed");
    }
  };

  const handleSimulateProbe = async (m: Monitor, simulateStatus: MonitorStatus) => {
    try {
      const res = await api.runCheck(m.id, { simulateStatus });
      const incMsg = res.autoIncidentId ? " — Auto-incident opened!" : "";
      notify("ok", `Probe ${m.name}: ${simulateStatus.toUpperCase()} (${res.check.latencyMs}ms)${incMsg}`);
      if (user) await loadAuthenticatedWorkspace(user);
    } catch (err) {
      notify("err", err instanceof Error ? err.message : "Probe simulation failed");
    }
  };

  const handleOpenChecks = async (m: Monitor) => {
    setChecksModalMonitor(m);
    setChecksData(null);
    try {
      const data = await api.getMonitorChecks(m.id);
      setChecksData({ metrics: data.metrics, checks: data.checks });
    } catch (err) {
      notify("err", err instanceof Error ? err.message : "Failed to load check history");
    }
  };

  const handleCreateIncident = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.createIncident({
        monitorId: incidentForm.monitorId || null,
        title: incidentForm.title,
        description: incidentForm.description,
        severity: incidentForm.severity
      });
      setIncidentModalOpen(false);
      setIncidentForm({ monitorId: "", title: "", description: "", severity: "high" });
      notify("ok", "Incident opened");
      if (user) await loadAuthenticatedWorkspace(user);
    } catch (err) {
      notify("err", err instanceof Error ? err.message : "Failed to open incident");
    }
  };

  const handleIncidentAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!actionIncident) return;
    try {
      if (actionIncident.mode === "acknowledge") {
        await api.acknowledgeIncident(actionIncident.incident.id, actionNote || undefined);
        notify("ok", "Incident acknowledged");
      } else {
        await api.resolveIncident(actionIncident.incident.id, actionNote || undefined);
        notify("ok", "Incident resolved");
      }
      setActionIncident(null);
      setActionNote("");
      if (user) await loadAuthenticatedWorkspace(user);
    } catch (err) {
      notify("err", err instanceof Error ? err.message : "Incident transition failed");
    }
  };

  const handleDispatchWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await api.dispatchTestWebhook({
        eventType: webhookForm.eventType,
        monitorId: webhookForm.monitorId || undefined,
        severity: webhookForm.severity,
        title: webhookForm.title,
        description: webhookForm.description
      });
      setLastWebhookDispatch(res);
      notify("ok", `Signed HMAC-SHA256 alert accepted (${res.deliveryId})`);
      if (user) await loadAuthenticatedWorkspace(user);
    } catch (err) {
      notify("err", err instanceof Error ? err.message : "Webhook dispatch failed");
    }
  };

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await api.createUser(newUserForm);
      setNewUserForm({ email: "", name: "", password: "", role: "editor" });
      notify("ok", "Team member provisioned");
      if (user) await loadAuthenticatedWorkspace(user);
    } catch (err) {
      notify("err", err instanceof Error ? err.message : "Failed to create user");
    }
  };

  const handleRoleChange = async (userId: string, role: Role) => {
    try {
      await api.updateUserRole(userId, role);
      notify("ok", `Updated role to ${role}`);
      if (user) await loadAuthenticatedWorkspace(user);
    } catch (err) {
      notify("err", err instanceof Error ? err.message : "Failed to update role");
    }
  };

  const handleSeedDemo = async () => {
    try {
      const res = await api.seedDemo();
      notify("ok", res.seeded ? "Demo monitors & incidents seeded" : "Monitors already present");
      if (user) await loadAuthenticatedWorkspace(user);
    } catch (err) {
      notify("err", err instanceof Error ? err.message : "Failed to seed demo data");
    }
  };

  const maxLatency = useMemo(() => {
    const list = metrics?.recentChecks.map((c) => c.latencyMs) ?? [];
    return Math.max(100, ...list);
  }, [metrics]);

  if (authLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gs-bg text-gs-text">
        <div className="flex items-center gap-3 text-sm text-gs-subtle">
          <RefreshCw className="h-4 w-4 animate-spin text-gs-primary" />
          Initializing GS DevOps Pulse...
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gs-bg text-gs-text pulse-grid-bg">
      {/* Top Navigation */}
      <header className="sticky top-0 z-30 border-b border-gs-border bg-gs-surface/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-gs-primary to-gs-accent text-slate-950 shadow-md">
              <Activity className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-sm font-bold tracking-tight sm:text-base">GS DevOps Pulse</h1>
                <Badge tone="primary" className="hidden sm:inline-flex">
                  v1.0
                </Badge>
              </div>
              <p className="text-xs text-gs-subtle">Uptime Telemetry, Incident Command &amp; HMAC Webhooks</p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            {user && (
              <>
                <div className="hidden items-center gap-2 rounded-lg border border-gs-border bg-gs-muted/60 px-3 py-1.5 md:flex">
                  <span className="text-xs font-medium text-gs-text">{user.name}</span>
                  <Badge tone={roleTone(user.role)}>{user.role}</Badge>
                </div>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => void loadAuthenticatedWorkspace(user)}
                  disabled={busy}
                  title="Refresh Telemetry"
                >
                  <RefreshCw className={cn("h-3.5 w-3.5", busy && "animate-spin")} />
                  <span className="hidden sm:inline">Sync</span>
                </Button>
                <Button variant="ghost" size="sm" onClick={handleLogout} title="Sign Out">
                  <LogOut className="h-4 w-4" />
                </Button>
              </>
            )}
            <ThemeToggle dark={dark} onToggle={() => setDark((d) => !d)} />
          </div>
        </div>
      </header>

      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-4 right-4 z-50 max-w-sm">
          <div
            className={cn(
              "flex items-center gap-2.5 rounded-xl border px-4 py-3 text-sm shadow-xl backdrop-blur-md",
              toast.type === "ok"
                ? "border-gs-success/40 bg-gs-surface text-gs-success"
                : "border-gs-danger/40 bg-gs-surface text-gs-danger"
            )}
          >
            {toast.type === "ok" ? <CheckCircle2 className="h-4 w-4 shrink-0" /> : <AlertTriangle className="h-4 w-4 shrink-0" />}
            <span className="text-gs-text">{toast.message}</span>
          </div>
        </div>
      )}

      {/* Unauthenticated Gate + Live Public Status Page */}
      {!user ? (
        <main className="mx-auto grid max-w-6xl gap-6 px-4 py-8 sm:px-6 lg:grid-cols-12">
          {/* Left: Public Status Summary */}
          <div className="space-y-5 lg:col-span-7">
            <Card className="p-6">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-gs-border pb-4">
                <div>
                  <Badge tone="neutral">Public Status Summary</Badge>
                  <h2 className="mt-2 text-xl font-bold text-gs-text">System Operational Telemetry</h2>
                </div>
                <Badge
                  tone={
                    publicStatus?.overallStatus === "operational"
                      ? "success"
                      : publicStatus?.overallStatus === "degraded"
                        ? "warning"
                        : "danger"
                  }
                  className="px-3 py-1 text-xs uppercase"
                >
                  {publicStatus?.overallStatus?.replace("_", " ") ?? "operational"}
                </Badge>
              </div>

              <div className="mt-4 grid grid-cols-3 gap-3">
                <div className="rounded-lg border border-gs-border bg-gs-muted/50 p-3">
                  <p className="text-xs text-gs-subtle">Public Monitors</p>
                  <p className="mt-1 font-mono text-lg font-bold">{publicStatus?.totalPublicMonitors ?? 0}</p>
                </div>
                <div className="rounded-lg border border-gs-border bg-gs-muted/50 p-3">
                  <p className="text-xs text-gs-subtle">Global Uptime</p>
                  <p className="mt-1 font-mono text-lg font-bold text-gs-success">
                    {publicStatus?.avgUptimePct ?? 100}%
                  </p>
                </div>
                <div className="rounded-lg border border-gs-border bg-gs-muted/50 p-3">
                  <p className="text-xs text-gs-subtle">Active Incidents</p>
                  <p className="mt-1 font-mono text-lg font-bold">{publicStatus?.activeIncidentCount ?? 0}</p>
                </div>
              </div>

              <div className="mt-5 space-y-2.5">
                {publicStatus && publicStatus.monitors.length > 0 ? (
                  publicStatus.monitors.map((m) => (
                    <div
                      key={m.id}
                      className="flex items-center justify-between rounded-lg border border-gs-border bg-gs-bg/50 px-3.5 py-2.5"
                    >
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium text-gs-text">{m.name}</p>
                        <p className="truncate font-mono text-xs text-gs-subtle">
                          {m.region} · {m.lastLatencyMs}ms
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs text-gs-subtle">{m.uptimePct}%</span>
                        <Badge tone={statusTone(m.status)}>{m.status}</Badge>
                      </div>
                    </div>
                  ))
                ) : (
                  <p className="rounded-lg border border-dashed border-gs-border p-4 text-center text-xs text-gs-subtle">
                    No public monitors registered yet. Sign in to create endpoint monitors or seed demo telemetry.
                  </p>
                )}
              </div>
            </Card>
          </div>

          {/* Right: Sign In / Register */}
          <div className="lg:col-span-5">
            <Card className="p-6">
              <div className="mb-5 flex rounded-xl border border-gs-border bg-gs-muted p-1">
                <button
                  type="button"
                  onClick={() => setAuthMode("login")}
                  className={cn(
                    "flex-1 rounded-lg py-2 text-xs font-semibold transition-all",
                    authMode === "login" ? "bg-gs-surface text-gs-text shadow-sm" : "text-gs-subtle"
                  )}
                >
                  Operator Sign In
                </button>
                <button
                  type="button"
                  onClick={() => setAuthMode("register")}
                  className={cn(
                    "flex-1 rounded-lg py-2 text-xs font-semibold transition-all",
                    authMode === "register" ? "bg-gs-surface text-gs-text shadow-sm" : "text-gs-subtle"
                  )}
                >
                  Create Account
                </button>
              </div>

              <form onSubmit={handleAuthSubmit} className="space-y-4">
                {authMode === "register" && (
                  <Input
                    label="Full Name"
                    placeholder="Alex Rivera"
                    required
                    value={authForm.name}
                    onChange={(e) => setAuthForm({ ...authForm, name: e.target.value })}
                  />
                )}
                <Input
                  label="Work Email"
                  type="email"
                  placeholder="sre@company.dev"
                  required
                  value={authForm.email}
                  onChange={(e) => setAuthForm({ ...authForm, email: e.target.value })}
                />
                <Input
                  label="Password"
                  type="password"
                  placeholder="Minimum 8 characters"
                  required
                  minLength={8}
                  value={authForm.password}
                  onChange={(e) => setAuthForm({ ...authForm, password: e.target.value })}
                />
                <Button type="submit" className="w-full">
                  <KeyRound className="h-4 w-4" />
                  {authMode === "login" ? "Sign In to Pulse Console" : "Register Account"}
                </Button>
              </form>

              <div className="mt-5 rounded-xl border border-gs-border bg-gs-muted/40 p-3.5 text-xs text-gs-subtle">
                <p className="font-semibold text-gs-text">RBAC Bootstrap Security</p>
                <p className="mt-1">
                  In a fresh database, the first registered account receives <code className="text-gs-primary">admin</code>{" "}
                  privileges; subsequent public signups receive least-privilege <code className="text-gs-text">viewer</code>.
                </p>
                <p className="mt-2 font-mono text-[11px] text-gs-subtle">
                  If started with SEED_DEMO=true: admin@guidesoft.dev / PulseAdmin!2026
                </p>
              </div>
            </Card>
          </div>
        </main>
      ) : (
        /* Authenticated Operations Console */
        <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
          {/* Navigation Tabs + Quick Actions */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <nav className="flex flex-wrap gap-1.5 rounded-xl border border-gs-border bg-gs-surface p-1">
              {[
                { id: "overview" as const, label: "Pulse Overview", icon: <Activity className="h-4 w-4" /> },
                { id: "monitors" as const, label: `Monitors (${monitors.length})`, icon: <Server className="h-4 w-4" /> },
                { id: "incidents" as const, label: `Incidents (${incidents.length})`, icon: <ShieldAlert className="h-4 w-4" /> },
                { id: "webhooks" as const, label: "Webhooks & RBAC", icon: <Webhook className="h-4 w-4" /> },
                { id: "public" as const, label: "Public Status", icon: <Globe className="h-4 w-4" /> }
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(
                    "inline-flex items-center gap-2 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all sm:text-sm",
                    activeTab === tab.id
                      ? "bg-gs-primary text-slate-950 shadow-sm"
                      : "text-gs-subtle hover:bg-gs-muted hover:text-gs-text"
                  )}
                >
                  {tab.icon}
                  {tab.label}
                </button>
              ))}
            </nav>

            <div className="flex items-center gap-2">
              {isAdmin && monitors.length === 0 && (
                <Button variant="secondary" size="sm" onClick={() => void handleSeedDemo()}>
                  <Zap className="h-3.5 w-3.5 text-gs-warning" />
                  Seed Demo Fleet
                </Button>
              )}
              {canEdit && (
                <>
                  <Button size="sm" variant="secondary" onClick={() => setIncidentModalOpen(true)}>
                    <AlertTriangle className="h-3.5 w-3.5 text-gs-warning" />
                    Report Incident
                  </Button>
                  <Button size="sm" onClick={openCreateMonitor}>
                    <Plus className="h-3.5 w-3.5" />
                    New Monitor
                  </Button>
                </>
              )}
            </div>
          </div>

          {/* TAB 1: OVERVIEW */}
          {activeTab === "overview" && (
            <div className="space-y-6">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <StatCard
                  label="Active Monitors"
                  value={metrics?.totalMonitors ?? 0}
                  subtext={`${metrics?.upMonitors ?? 0} up · ${metrics?.degradedMonitors ?? 0} degraded · ${metrics?.downMonitors ?? 0} down`}
                  icon={<Server className="h-5 w-5" />}
                  tone="primary"
                />
                <StatCard
                  label="Fleet Uptime"
                  value={`${metrics?.avgUptimePct ?? 100}%`}
                  subtext="Rolling 50-probe SLA"
                  icon={<ShieldCheck className="h-5 w-5" />}
                  tone="success"
                />
                <StatCard
                  label="P95 Latency"
                  value={`${metrics?.p95LatencyMs ?? 0}ms`}
                  subtext={`Avg ${metrics?.avgLatencyMs ?? 0}ms · P50 ${metrics?.p50LatencyMs ?? 0}ms`}
                  icon={<Clock className="h-5 w-5" />}
                  tone="accent"
                />
                <StatCard
                  label="Open Incidents"
                  value={(metrics?.openIncidents ?? 0) + (metrics?.acknowledgedIncidents ?? 0)}
                  subtext={`${metrics?.openIncidents ?? 0} open · ${metrics?.acknowledgedIncidents ?? 0} acked · ${metrics?.resolvedIncidents ?? 0} resolved`}
                  icon={<ShieldAlert className="h-5 w-5" />}
                  tone={(metrics?.openIncidents ?? 0) > 0 ? "danger" : "success"}
                />
              </div>

              <div className="grid gap-6 lg:grid-cols-12">
                {/* Latency Telemetry Chart */}
                <Card className="p-5 lg:col-span-7">
                  <div className="mb-4 flex items-center justify-between">
                    <div>
                      <h2 className="text-sm font-semibold text-gs-text">Recent Probe Latency Telemetry</h2>
                      <p className="text-xs text-gs-subtle">Last 24 probe samples across monitored endpoints</p>
                    </div>
                    <Badge tone="primary">Max {maxLatency}ms</Badge>
                  </div>

                  {metrics && metrics.recentChecks.length > 0 ? (
                    <div className="flex h-44 items-end gap-1.5 rounded-xl border border-gs-border bg-gs-bg/50 p-4">
                      {metrics.recentChecks.map((c) => {
                        const heightPct = Math.max(8, Math.round((c.latencyMs / maxLatency) * 100));
                        return (
                          <div key={c.id} className="group relative flex h-full flex-1 flex-col justify-end">
                            <div
                              style={{ height: `${heightPct}%` }}
                              className={cn(
                                "w-full rounded-t transition-all group-hover:opacity-80",
                                !c.ok ? "bg-gs-danger" : c.latencyMs > 300 ? "bg-gs-warning" : "bg-gs-primary"
                              )}
                              title={`${c.monitorName}: ${c.latencyMs}ms (HTTP ${c.statusCode})`}
                            />
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="flex h-44 items-center justify-center rounded-xl border border-dashed border-gs-border text-xs text-gs-subtle">
                      No probe telemetry yet. Create a monitor or trigger a probe check.
                    </div>
                  )}
                </Card>

                {/* Active Incident Feed */}
                <Card className="p-5 lg:col-span-5">
                  <div className="mb-4 flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-gs-text">Active Incident Queue</h2>
                    <button
                      type="button"
                      onClick={() => setActiveTab("incidents")}
                      className="text-xs font-medium text-gs-primary hover:underline"
                    >
                      View All
                    </button>
                  </div>
                  <div className="space-y-2.5">
                    {incidents.filter((i) => i.status !== "resolved").slice(0, 4).length > 0 ? (
                      incidents
                        .filter((i) => i.status !== "resolved")
                        .slice(0, 4)
                        .map((inc) => (
                          <div key={inc.id} className="rounded-xl border border-gs-border bg-gs-bg/60 p-3">
                            <div className="flex items-start justify-between gap-2">
                              <p className="text-xs font-semibold text-gs-text">{inc.title}</p>
                              <Badge tone={severityTone(inc.severity)}>{inc.severity}</Badge>
                            </div>
                            <div className="mt-2 flex items-center justify-between text-[11px] text-gs-subtle">
                              <span>
                                {inc.source.toUpperCase()} · {inc.status}
                              </span>
                              {canEdit && (
                                <div className="flex gap-1.5">
                                  {inc.status === "open" && (
                                    <button
                                      type="button"
                                      onClick={() => setActionIncident({ incident: inc, mode: "acknowledge" })}
                                      className="font-semibold text-gs-warning hover:underline"
                                    >
                                      Ack
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => setActionIncident({ incident: inc, mode: "resolve" })}
                                    className="font-semibold text-gs-success hover:underline"
                                  >
                                    Resolve
                                  </button>
                                </div>
                              )}
                            </div>
                          </div>
                        ))
                    ) : (
                      <div className="flex h-40 flex-col items-center justify-center gap-2 rounded-xl border border-dashed border-gs-border text-xs text-gs-subtle">
                        <CheckCircle2 className="h-6 w-6 text-gs-success" />
                        Zero active incidents. All endpoints healthy.
                      </div>
                    )}
                  </div>
                </Card>
              </div>

              {/* Endpoint Health & Probe Simulation Table */}
              <Card className="overflow-hidden">
                <div className="flex items-center justify-between border-b border-gs-border px-5 py-3.5">
                  <h2 className="text-sm font-semibold text-gs-text">Endpoint Probe Matrix</h2>
                  {!canEdit && (
                    <Badge tone="neutral">
                      <Lock className="h-3 w-3" /> Read-only viewer mode
                    </Badge>
                  )}
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-sm">
                    <thead className="border-b border-gs-border bg-gs-muted/50 text-xs uppercase text-gs-subtle">
                      <tr>
                        <th className="px-4 py-3">Endpoint</th>
                        <th className="px-4 py-3">Region</th>
                        <th className="px-4 py-3">Status</th>
                        <th className="px-4 py-3">Latency</th>
                        <th className="px-4 py-3">Uptime</th>
                        <th className="px-4 py-3 text-right">Probe Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gs-border">
                      {monitors.map((m) => (
                        <tr key={m.id} className="hover:bg-gs-muted/30">
                          <td className="px-4 py-3">
                            <p className="font-medium text-gs-text">{m.name}</p>
                            <p className="font-mono text-xs text-gs-subtle">
                              {m.method} {m.url}
                            </p>
                          </td>
                          <td className="px-4 py-3 font-mono text-xs text-gs-subtle">{m.region}</td>
                          <td className="px-4 py-3">
                            <Badge tone={statusTone(m.status)}>{m.status}</Badge>
                          </td>
                          <td className="px-4 py-3 font-mono text-xs">{m.lastLatencyMs}ms</td>
                          <td className="px-4 py-3 font-mono text-xs text-gs-success">{m.uptimePct}%</td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex flex-wrap justify-end gap-1.5">
                              <Button size="sm" variant="ghost" onClick={() => void handleOpenChecks(m)}>
                                <Eye className="h-3.5 w-3.5" />
                                History
                              </Button>
                              {canEdit && (
                                <>
                                  <Button
                                    size="sm"
                                    variant="success"
                                    onClick={() => void handleSimulateProbe(m, "up")}
                                  >
                                    Probe Up
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => void handleSimulateProbe(m, "degraded")}
                                  >
                                    Degrade
                                  </Button>
                                  <Button
                                    size="sm"
                                    variant="danger"
                                    onClick={() => void handleSimulateProbe(m, "down")}
                                  >
                                    Fail
                                  </Button>
                                </>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                      {monitors.length === 0 && (
                        <tr>
                          <td colSpan={6} className="px-4 py-8 text-center text-xs text-gs-subtle">
                            No monitors found. Add an endpoint monitor to begin uptime telemetry.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </Card>
            </div>
          )}

          {/* TAB 2: MONITORS CRUD */}
          {activeTab === "monitors" && (
            <div className="space-y-4">
              <Card className="p-4">
                <div className="grid gap-3 sm:grid-cols-4">
                  <div className="sm:col-span-2">
                    <Input
                      placeholder="Search monitors by name or URL..."
                      value={monitorSearch}
                      onChange={(e) => setMonitorSearch(e.target.value)}
                    />
                  </div>
                  <Select value={monitorStatusFilter} onChange={(e) => setMonitorStatusFilter(e.target.value)}>
                    <option value="">All Statuses</option>
                    <option value="up">Up</option>
                    <option value="degraded">Degraded</option>
                    <option value="down">Down</option>
                  </Select>
                  <Select value={monitorRegionFilter} onChange={(e) => setMonitorRegionFilter(e.target.value)}>
                    <option value="">All Regions</option>
                    <option value="us-east">us-east</option>
                    <option value="us-west">us-west</option>
                    <option value="eu-west">eu-west</option>
                    <option value="ap-south">ap-south</option>
                  </Select>
                </div>
              </Card>

              <div className="grid gap-4 md:grid-cols-2">
                {monitors.map((m) => (
                  <Card key={m.id} className="p-5">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <h3 className="truncate font-semibold text-gs-text">{m.name}</h3>
                          <Badge tone={statusTone(m.status)}>{m.status}</Badge>
                          {m.isPublic && <Badge tone="neutral">Public</Badge>}
                        </div>
                        <p className="mt-1 truncate font-mono text-xs text-gs-subtle">
                          {m.method} {m.url}
                        </p>
                      </div>
                      {canEdit && (
                        <div className="flex items-center gap-1">
                          <Button size="sm" variant="ghost" onClick={() => openEditMonitor(m)} title="Edit monitor">
                            <Edit3 className="h-3.5 w-3.5" />
                          </Button>
                          {isAdmin && (
                            <Button
                              size="sm"
                              variant="danger"
                              onClick={() => void handleDeleteMonitor(m)}
                              title="Delete monitor (Admin)"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="mt-4 grid grid-cols-4 gap-2 rounded-xl border border-gs-border bg-gs-bg/50 p-3 text-center">
                      <div>
                        <p className="text-[11px] text-gs-subtle">Region</p>
                        <p className="font-mono text-xs font-semibold">{m.region}</p>
                      </div>
                      <div>
                        <p className="text-[11px] text-gs-subtle">Latency</p>
                        <p className="font-mono text-xs font-semibold">{m.lastLatencyMs}ms</p>
                      </div>
                      <div>
                        <p className="text-[11px] text-gs-subtle">Uptime</p>
                        <p className="font-mono text-xs font-semibold text-gs-success">{m.uptimePct}%</p>
                      </div>
                      <div>
                        <p className="text-[11px] text-gs-subtle">Interval</p>
                        <p className="font-mono text-xs font-semibold">{m.intervalSeconds}s</p>
                      </div>
                    </div>

                    <div className="mt-3 flex items-center justify-between">
                      <Button size="sm" variant="secondary" onClick={() => void handleOpenChecks(m)}>
                        <Clock className="h-3.5 w-3.5" />
                        Checks &amp; P95
                      </Button>
                      {canEdit && (
                        <div className="flex gap-1.5">
                          <Button size="sm" variant="success" onClick={() => void handleSimulateProbe(m, "up")}>
                            Run Probe
                          </Button>
                          <Button size="sm" variant="danger" onClick={() => void handleSimulateProbe(m, "down")}>
                            Simulate Down
                          </Button>
                        </div>
                      )}
                    </div>
                  </Card>
                ))}
              </div>
            </div>
          )}

          {/* TAB 3: INCIDENTS */}
          {activeTab === "incidents" && (
            <div className="space-y-4">
              <Card className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div className="flex items-center gap-2 text-xs font-medium text-gs-subtle">
                  <Filter className="h-4 w-4" /> Filter Incident Lifecycle
                </div>
                <div className="flex flex-wrap gap-2">
                  <Select value={incidentStatusFilter} onChange={(e) => setIncidentStatusFilter(e.target.value)}>
                    <option value="">All Statuses</option>
                    <option value="open">Open</option>
                    <option value="acknowledged">Acknowledged</option>
                    <option value="resolved">Resolved</option>
                  </Select>
                  <Select value={incidentSeverityFilter} onChange={(e) => setIncidentSeverityFilter(e.target.value)}>
                    <option value="">All Severities</option>
                    <option value="critical">Critical</option>
                    <option value="high">High</option>
                    <option value="medium">Medium</option>
                    <option value="low">Low</option>
                  </Select>
                </div>
              </Card>

              <div className="space-y-3">
                {incidents.map((inc) => (
                  <Card key={inc.id} className="p-5">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <h3 className="text-base font-semibold text-gs-text">{inc.title}</h3>
                          <Badge tone={severityTone(inc.severity)}>{inc.severity}</Badge>
                          <Badge tone={incidentStatusTone(inc.status)}>{inc.status}</Badge>
                          <Badge tone="neutral">{inc.source}</Badge>
                        </div>
                        <p className="text-sm text-gs-subtle">{inc.description}</p>
                        <p className="font-mono text-xs text-gs-subtle">
                          Opened {formatTime(inc.createdAt)}
                          {inc.monitorName ? ` · Monitor: ${inc.monitorName}` : ""}
                        </p>
                      </div>

                      {canEdit && inc.status !== "resolved" && (
                        <div className="flex gap-2">
                          {inc.status === "open" && (
                            <Button
                              size="sm"
                              variant="secondary"
                              onClick={() => setActionIncident({ incident: inc, mode: "acknowledge" })}
                            >
                              Acknowledge
                            </Button>
                          )}
                          <Button
                            size="sm"
                            variant="success"
                            onClick={() => setActionIncident({ incident: inc, mode: "resolve" })}
                          >
                            Resolve
                          </Button>
                        </div>
                      )}
                    </div>

                    {inc.events.length > 0 && (
                      <div className="mt-4 space-y-2 border-t border-gs-border pt-3">
                        <p className="text-xs font-semibold uppercase tracking-wider text-gs-subtle">Audit Timeline</p>
                        {inc.events.map((ev) => (
                          <div key={ev.id} className="flex items-start justify-between gap-3 text-xs">
                            <div>
                              <span className="font-mono font-semibold text-gs-primary">[{ev.eventType}]</span>{" "}
                              <span className="text-gs-text">{ev.message}</span>{" "}
                              <span className="text-gs-subtle">by {ev.actorEmail}</span>
                            </div>
                            <span className="shrink-0 font-mono text-[11px] text-gs-subtle">{formatTime(ev.createdAt)}</span>
                          </div>
                        ))}
                      </div>
                    )}
                  </Card>
                ))}
                {incidents.length === 0 && (
                  <Card className="p-8 text-center text-xs text-gs-subtle">
                    No incidents match the selected filters.
                  </Card>
                )}
              </div>
            </div>
          )}

          {/* TAB 4: WEBHOOKS & RBAC */}
          {activeTab === "webhooks" && (
            <div className="grid gap-6 lg:grid-cols-12">
              {/* HMAC Alert Webhook Simulator & Audit */}
              <div className="space-y-6 lg:col-span-7">
                <Card className="p-5">
                  <div className="mb-4 flex items-center justify-between">
                    <div>
                      <h2 className="text-sm font-semibold text-gs-text">HMAC-SHA256 Alert Webhook Tester</h2>
                      <p className="text-xs text-gs-subtle">
                        Signs payload with <code className="font-mono">X-GS-Signature</code> &amp;{" "}
                        <code className="font-mono">X-GS-Timestamp</code> and verifies via timingSafeEqual
                      </p>
                    </div>
                    <Badge tone="accent">SHA-256</Badge>
                  </div>

                  {canEdit ? (
                    <form onSubmit={handleDispatchWebhook} className="space-y-3">
                      <div className="grid gap-3 sm:grid-cols-3">
                        <Select
                          label="Event Type"
                          value={webhookForm.eventType}
                          onChange={(e) =>
                            setWebhookForm({
                              ...webhookForm,
                              eventType: e.target.value as typeof webhookForm.eventType
                            })
                          }
                        >
                          <option value="alert.fired">alert.fired</option>
                          <option value="monitor.down">monitor.down</option>
                          <option value="monitor.degraded">monitor.degraded</option>
                          <option value="monitor.recovered">monitor.recovered</option>
                        </Select>
                        <Select
                          label="Severity"
                          value={webhookForm.severity}
                          onChange={(e) =>
                            setWebhookForm({ ...webhookForm, severity: e.target.value as IncidentSeverity })
                          }
                        >
                          <option value="critical">critical</option>
                          <option value="high">high</option>
                          <option value="medium">medium</option>
                          <option value="low">low</option>
                        </Select>
                        <Select
                          label="Target Monitor"
                          value={webhookForm.monitorId}
                          onChange={(e) => setWebhookForm({ ...webhookForm, monitorId: e.target.value })}
                        >
                          <option value="">(Unlinked Alert)</option>
                          {monitors.map((m) => (
                            <option key={m.id} value={m.id}>
                              {m.name}
                            </option>
                          ))}
                        </Select>
                      </div>
                      <Input
                        label="Alert Title"
                        required
                        value={webhookForm.title}
                        onChange={(e) => setWebhookForm({ ...webhookForm, title: e.target.value })}
                      />
                      <Textarea
                        label="Alert Description"
                        rows={2}
                        required
                        value={webhookForm.description}
                        onChange={(e) => setWebhookForm({ ...webhookForm, description: e.target.value })}
                      />
                      <Button type="submit">
                        <Terminal className="h-4 w-4" />
                        Sign &amp; Ingest Webhook Alert
                      </Button>
                    </form>
                  ) : (
                    <p className="rounded-lg border border-dashed border-gs-border p-3 text-xs text-gs-subtle">
                      Viewer role cannot dispatch synthetic webhook alerts.
                    </p>
                  )}

                  {lastWebhookDispatch && (
                    <div className="mt-4 rounded-xl border border-gs-success/30 bg-gs-success/10 p-3 font-mono text-xs">
                      <p className="font-semibold text-gs-success">
                        Accepted (202) · Delivery {lastWebhookDispatch.deliveryId}
                      </p>
                      <p className="mt-1 truncate text-gs-text">X-GS-Timestamp: {lastWebhookDispatch.timestamp}</p>
                      <p className="truncate text-gs-text">X-GS-Signature: {lastWebhookDispatch.signature}</p>
                    </div>
                  )}
                </Card>

                <Card className="overflow-hidden">
                  <div className="border-b border-gs-border px-5 py-3.5">
                    <h3 className="text-sm font-semibold text-gs-text">Webhook Delivery Audit Log</h3>
                  </div>
                  <div className="divide-y divide-gs-border">
                    {deliveries.map((d) => (
                      <div key={d.id} className="space-y-1.5 p-4 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Badge tone={d.verified ? "success" : "danger"}>
                              {d.verified ? "HMAC Verified" : "Rejected"}
                            </Badge>
                            <Badge tone="neutral">{d.direction}</Badge>
                            <span className="font-mono font-semibold text-gs-text">{d.eventType}</span>
                          </div>
                          <span className="font-mono text-gs-subtle">
                            HTTP {d.httpStatus} · {formatTime(d.createdAt)}
                          </span>
                        </div>
                        <p className="truncate font-mono text-[11px] text-gs-subtle">
                          ID: {d.deliveryId ?? "—"} · Sig: {d.signature}
                        </p>
                      </div>
                    ))}
                    {deliveries.length === 0 && (
                      <p className="p-6 text-center text-xs text-gs-subtle">No webhook deliveries recorded yet.</p>
                    )}
                  </div>
                </Card>
              </div>

              {/* Team & RBAC Panel */}
              <div className="space-y-6 lg:col-span-5">
                <Card className="p-5">
                  <div className="mb-4 flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Users className="h-4 w-4 text-gs-primary" />
                      <h2 className="text-sm font-semibold text-gs-text">Team &amp; RBAC Access</h2>
                    </div>
                    <Badge tone={roleTone(user.role)}>{user.role}</Badge>
                  </div>

                  {!isAdmin ? (
                    <div className="rounded-xl border border-gs-border bg-gs-muted/40 p-4 text-xs text-gs-subtle">
                      <Shield className="mb-2 h-5 w-5 text-gs-primary" />
                      Only <strong className="text-gs-text">admin</strong> operators can enumerate accounts, provision
                      new team members, or modify RBAC roles.
                    </div>
                  ) : (
                    <div className="space-y-5">
                      <div className="space-y-2">
                        {teamUsers.map((u) => (
                          <div
                            key={u.id}
                            className="flex items-center justify-between gap-2 rounded-lg border border-gs-border bg-gs-bg/50 px-3 py-2"
                          >
                            <div className="min-w-0">
                              <p className="truncate text-xs font-semibold text-gs-text">{u.name}</p>
                              <p className="truncate font-mono text-[11px] text-gs-subtle">{u.email}</p>
                            </div>
                            <select
                              aria-label={`Role for ${u.email}`}
                              value={u.role}
                              onChange={(e) => void handleRoleChange(u.id, e.target.value as Role)}
                              className="rounded-md border border-gs-border bg-gs-surface px-2 py-1 text-xs text-gs-text"
                            >
                              <option value="admin">admin</option>
                              <option value="editor">editor</option>
                              <option value="viewer">viewer</option>
                            </select>
                          </div>
                        ))}
                      </div>

                      <form onSubmit={handleCreateUser} className="space-y-3 border-t border-gs-border pt-4">
                        <p className="text-xs font-semibold text-gs-text">Provision New Operator</p>
                        <Input
                          label="Name"
                          required
                          value={newUserForm.name}
                          onChange={(e) => setNewUserForm({ ...newUserForm, name: e.target.value })}
                        />
                        <Input
                          label="Email"
                          type="email"
                          required
                          value={newUserForm.email}
                          onChange={(e) => setNewUserForm({ ...newUserForm, email: e.target.value })}
                        />
                        <div className="grid grid-cols-2 gap-2">
                          <Input
                            label="Password"
                            type="password"
                            minLength={8}
                            required
                            value={newUserForm.password}
                            onChange={(e) => setNewUserForm({ ...newUserForm, password: e.target.value })}
                          />
                          <Select
                            label="Role"
                            value={newUserForm.role}
                            onChange={(e) => setNewUserForm({ ...newUserForm, role: e.target.value as Role })}
                          >
                            <option value="viewer">viewer</option>
                            <option value="editor">editor</option>
                            <option value="admin">admin</option>
                          </Select>
                        </div>
                        <Button type="submit" size="sm" className="w-full">
                          Add Team Member
                        </Button>
                      </form>
                    </div>
                  )}
                </Card>
              </div>
            </div>
          )}

          {/* TAB 5: PUBLIC STATUS */}
          {activeTab === "public" && publicStatus && (
            <Card className="p-6">
              <div className="flex flex-wrap items-center justify-between gap-4 border-b border-gs-border pb-4">
                <div>
                  <h2 className="text-lg font-bold text-gs-text">Public Status Page Preview (/api/status/public)</h2>
                  <p className="text-xs text-gs-subtle">Unauthenticated status feed exposed for external customers</p>
                </div>
                <Badge
                  tone={
                    publicStatus.overallStatus === "operational"
                      ? "success"
                      : publicStatus.overallStatus === "degraded"
                        ? "warning"
                        : "danger"
                  }
                  className="px-3 py-1 uppercase"
                >
                  {publicStatus.overallStatus.replace("_", " ")}
                </Badge>
              </div>

              <div className="mt-5 grid gap-3 sm:grid-cols-2">
                {publicStatus.monitors.map((m) => (
                  <div
                    key={m.id}
                    className="flex items-center justify-between rounded-xl border border-gs-border bg-gs-bg/60 p-4"
                  >
                    <div>
                      <p className="font-semibold text-gs-text">{m.name}</p>
                      <p className="font-mono text-xs text-gs-subtle">
                        {m.region} · {m.lastLatencyMs}ms · {m.uptimePct}% uptime
                      </p>
                    </div>
                    <Badge tone={statusTone(m.status)}>{m.status}</Badge>
                  </div>
                ))}
              </div>
            </Card>
          )}
        </main>
      )}

      {/* Modal: Create / Edit Monitor */}
      <Modal
        open={monitorModalOpen}
        title={editingMonitor ? `Edit Monitor: ${editingMonitor.name}` : "Create Endpoint Monitor"}
        onClose={() => setMonitorModalOpen(false)}
      >
        <form onSubmit={handleSaveMonitor} className="space-y-3.5">
          <Input
            label="Monitor Name"
            required
            placeholder="Core Checkout API"
            value={monitorForm.name}
            onChange={(e) => setMonitorForm({ ...monitorForm, name: e.target.value })}
          />
          <Input
            label="Endpoint URL"
            required
            placeholder="https://api.example.com/health"
            value={monitorForm.url}
            onChange={(e) => setMonitorForm({ ...monitorForm, url: e.target.value })}
          />
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="HTTP Method"
              value={monitorForm.method}
              onChange={(e) =>
                setMonitorForm({ ...monitorForm, method: e.target.value as "GET" | "POST" | "HEAD" })
              }
            >
              <option value="GET">GET</option>
              <option value="POST">POST</option>
              <option value="HEAD">HEAD</option>
            </Select>
            <Select
              label="Probe Region"
              value={monitorForm.region}
              onChange={(e) =>
                setMonitorForm({
                  ...monitorForm,
                  region: e.target.value as "us-east" | "us-west" | "eu-west" | "ap-south"
                })
              }
            >
              <option value="us-east">us-east</option>
              <option value="us-west">us-west</option>
              <option value="eu-west">eu-west</option>
              <option value="ap-south">ap-south</option>
            </Select>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <Input
              label="Interval (s)"
              type="number"
              min={10}
              max={3600}
              value={monitorForm.intervalSeconds}
              onChange={(e) => setMonitorForm({ ...monitorForm, intervalSeconds: Number(e.target.value) })}
            />
            <Input
              label="Timeout (ms)"
              type="number"
              min={200}
              max={30000}
              value={monitorForm.timeoutMs}
              onChange={(e) => setMonitorForm({ ...monitorForm, timeoutMs: Number(e.target.value) })}
            />
            <Input
              label="Expected HTTP"
              type="number"
              min={100}
              max={599}
              value={monitorForm.expectedStatus}
              onChange={(e) => setMonitorForm({ ...monitorForm, expectedStatus: Number(e.target.value) })}
            />
          </div>
          <label className="flex items-center gap-2 text-xs text-gs-text">
            <input
              type="checkbox"
              checked={monitorForm.isPublic}
              onChange={(e) => setMonitorForm({ ...monitorForm, isPublic: e.target.checked })}
            />
            Expose on Public Status Summary
          </label>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => setMonitorModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">{editingMonitor ? "Save Changes" : "Create Monitor"}</Button>
          </div>
        </form>
      </Modal>

      {/* Modal: Probe Check History */}
      <Modal
        open={Boolean(checksModalMonitor)}
        title={`Probe History: ${checksModalMonitor?.name ?? ""}`}
        onClose={() => setChecksModalMonitor(null)}
      >
        {checksData ? (
          <div className="space-y-4">
            <div className="grid grid-cols-3 gap-2 rounded-xl border border-gs-border bg-gs-muted/50 p-3 text-center">
              <div>
                <p className="text-[11px] text-gs-subtle">AVG</p>
                <p className="font-mono text-sm font-bold">{checksData.metrics.avg}ms</p>
              </div>
              <div>
                <p className="text-[11px] text-gs-subtle">P50</p>
                <p className="font-mono text-sm font-bold">{checksData.metrics.p50}ms</p>
              </div>
              <div>
                <p className="text-[11px] text-gs-subtle">P95</p>
                <p className="font-mono text-sm font-bold text-gs-accent">{checksData.metrics.p95}ms</p>
              </div>
            </div>
            <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
              {checksData.checks.map((c) => (
                <div
                  key={c.id}
                  className="flex items-center justify-between rounded-lg border border-gs-border bg-gs-bg/50 px-3 py-2 text-xs"
                >
                  <div>
                    <Badge tone={c.ok ? "success" : "danger"}>HTTP {c.statusCode}</Badge>{" "}
                    <span className="ml-1 font-mono text-gs-subtle">{c.region}</span>
                    {c.errorMessage && <p className="mt-1 text-[11px] text-gs-danger">{c.errorMessage}</p>}
                  </div>
                  <div className="text-right font-mono">
                    <p className="font-semibold text-gs-text">{c.latencyMs}ms</p>
                    <p className="text-[11px] text-gs-subtle">{formatTime(c.checkedAt)}</p>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <p className="py-6 text-center text-xs text-gs-subtle">Loading probe history...</p>
        )}
      </Modal>

      {/* Modal: Create Incident */}
      <Modal open={incidentModalOpen} title="Open New Incident" onClose={() => setIncidentModalOpen(false)}>
        <form onSubmit={handleCreateIncident} className="space-y-3.5">
          <Input
            label="Incident Title"
            required
            placeholder="Primary DB read replica lag spike"
            value={incidentForm.title}
            onChange={(e) => setIncidentForm({ ...incidentForm, title: e.target.value })}
          />
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="Severity"
              value={incidentForm.severity}
              onChange={(e) => setIncidentForm({ ...incidentForm, severity: e.target.value as IncidentSeverity })}
            >
              <option value="critical">critical</option>
              <option value="high">high</option>
              <option value="medium">medium</option>
              <option value="low">low</option>
            </Select>
            <Select
              label="Affected Monitor"
              value={incidentForm.monitorId}
              onChange={(e) => setIncidentForm({ ...incidentForm, monitorId: e.target.value })}
            >
              <option value="">(None / Fleet-wide)</option>
              {monitors.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </Select>
          </div>
          <Textarea
            label="Impact & Diagnostics"
            rows={3}
            required
            value={incidentForm.description}
            onChange={(e) => setIncidentForm({ ...incidentForm, description: e.target.value })}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => setIncidentModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">Open Incident</Button>
          </div>
        </form>
      </Modal>

      {/* Modal: Acknowledge / Resolve Incident */}
      <Modal
        open={Boolean(actionIncident)}
        title={actionIncident?.mode === "acknowledge" ? "Acknowledge Incident" : "Resolve Incident"}
        onClose={() => setActionIncident(null)}
      >
        <form onSubmit={handleIncidentAction} className="space-y-3.5">
          <p className="text-xs text-gs-subtle">{actionIncident?.incident.title}</p>
          <Textarea
            label="Responder Note"
            rows={3}
            placeholder={
              actionIncident?.mode === "acknowledge"
                ? "Investigating upstream latency spike..."
                : "Root cause mitigated and endpoint verified healthy."
            }
            value={actionNote}
            onChange={(e) => setActionNote(e.target.value)}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => setActionIncident(null)}>
              Cancel
            </Button>
            <Button type="submit" variant={actionIncident?.mode === "resolve" ? "success" : "primary"}>
              {actionIncident?.mode === "acknowledge" ? "Confirm Acknowledge" : "Confirm Resolve"}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

export default App;
