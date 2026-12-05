import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Building2,
  Calendar,
  CheckCircle2,
  DollarSign,
  Kanban,
  List,
  LogOut,
  Mail,
  Moon,
  Phone,
  Plus,
  RefreshCw,
  Search,
  Send,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Sun,
  Trash2,
  TrendingUp,
  User as UserIcon,
  Webhook
} from "lucide-react";
import {
  apiClient,
  AuditLog,
  Deal,
  DealActivity,
  getStoredToken,
  PipelineSummary,
  setStoredToken,
  User,
  WebhookEvent
} from "./api/client";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Modal,
  PipelineStage,
  Role,
  RoleBadge,
  Select,
  STAGE_META,
  StageBadge,
  StatCard,
  Textarea
} from "./components/ui";

const STAGES: PipelineStage[] = ["new", "qualified", "proposal", "won", "lost"];

function formatCurrency(cents: number, currency = "USD"): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    maximumFractionDigits: 0
  }).format(cents / 100);
}

function formatDate(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

export function App() {
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    const saved = localStorage.getItem("gs_crm_theme");
    return saved ? saved === "dark" : true;
  });

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add("dark");
    else root.classList.remove("dark");
    localStorage.setItem("gs_crm_theme", darkMode ? "dark" : "light");
  }, [darkMode]);

  const [user, setUser] = useState<User | null>(null);
  const [authChecking, setAuthChecking] = useState(true);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [authForm, setAuthForm] = useState({ email: "", password: "", fullName: "" });
  const [authError, setAuthError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);

  const [activeTab, setActiveTab] = useState<"kanban" | "table" | "webhooks" | "audit">("kanban");
  const [deals, setDeals] = useState<Deal[]>([]);
  const [summary, setSummary] = useState<PipelineSummary | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [stageFilter, setStageFilter] = useState<string>("all");
  const [loadingDeals, setLoadingDeals] = useState(false);

  const [webhookEvents, setWebhookEvents] = useState<WebhookEvent[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [teamUsers, setTeamUsers] = useState<User[]>([]);

  const [toast, setToast] = useState<{ type: "success" | "error"; message: string } | null>(null);
  const showToast = useCallback((type: "success" | "error", message: string) => {
    setToast({ type, message });
    setTimeout(() => setToast(null), 4000);
  }, []);

  // Create Deal Modal
  const [createOpen, setCreateOpen] = useState(false);
  const [newDealForm, setNewDealForm] = useState({
    title: "",
    company: "",
    contactName: "",
    contactEmail: "",
    contactPhone: "",
    stage: "new" as PipelineStage,
    valueDollars: "25000",
    probability: "15",
    source: "manual",
    expectedCloseDate: "",
    notes: ""
  });

  // Deal Detail Modal
  const [selectedDeal, setSelectedDeal] = useState<Deal | null>(null);
  const [dealActivities, setDealActivities] = useState<DealActivity[]>([]);
  const [editDealForm, setEditDealForm] = useState({
    title: "",
    company: "",
    contactName: "",
    contactEmail: "",
    contactPhone: "",
    stage: "new" as PipelineStage,
    valueDollars: "0",
    probability: "15",
    source: "manual",
    expectedCloseDate: "",
    notes: ""
  });
  const [newActivity, setNewActivity] = useState({
    activityType: "note" as "note" | "call" | "email" | "meeting",
    content: ""
  });

  // Drag & Drop state
  const [draggingDealId, setDraggingDealId] = useState<string | null>(null);

  // Webhook simulator state
  const [webhookForm, setWebhookForm] = useState({
    company: "Helios Quantum AI",
    contactName: "Claire Moreau",
    contactEmail: "cmoreau@heliosquantum.ai",
    estimatedValueDollars: "48000",
    source: "landing-page-webhook",
    notes: "Inbound enterprise demo request from pricing page",
    simulateInvalidSignature: false
  });
  const [webhookLastResult, setWebhookLastResult] = useState<{
    status: number;
    body: unknown;
  } | null>(null);

  const canEdit = user?.role === "admin" || user?.role === "editor";
  const isAdmin = user?.role === "admin";

  const loadWorkspaceData = useCallback(async () => {
    if (!user) return;
    setLoadingDeals(true);
    try {
      const [dealsRes, whRes, auditRes] = await Promise.all([
        apiClient.listDeals({ stage: stageFilter, search: searchQuery }),
        apiClient.listWebhookEvents(),
        apiClient.listAuditLogs()
      ]);
      setDeals(dealsRes.deals);
      setSummary(dealsRes.summary);
      setWebhookEvents(whRes.events);
      setAuditLogs(auditRes.logs);

      if (user.role === "admin") {
        const usersRes = await apiClient.listUsers();
        setTeamUsers(usersRes.users);
      }
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "Failed to load CRM data");
    } finally {
      setLoadingDeals(false);
    }
  }, [user, stageFilter, searchQuery, showToast]);

  useEffect(() => {
    const token = getStoredToken();
    if (!token) {
      setAuthChecking(false);
      return;
    }
    apiClient
      .me()
      .then((res) => setUser(res.user))
      .catch(() => {
        setStoredToken(null);
        setUser(null);
      })
      .finally(() => setAuthChecking(false));
  }, []);

  useEffect(() => {
    if (user) {
      loadWorkspaceData();
    }
  }, [user, loadWorkspaceData]);

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      const res =
        authMode === "login"
          ? await apiClient.login({ email: authForm.email, password: authForm.password })
          : await apiClient.register({
              email: authForm.email,
              password: authForm.password,
              fullName: authForm.fullName
            });
      setStoredToken(res.token);
      setUser(res.user);
      showToast("success", `Signed in as ${res.user.fullName}`);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setAuthSubmitting(false);
    }
  }

  async function handleDemoLogin(email: string) {
    setAuthError(null);
    setAuthSubmitting(true);
    try {
      const res = await apiClient.login({ email, password: "Password123!" });
      setStoredToken(res.token);
      setUser(res.user);
      showToast("success", `Signed in as ${res.user.fullName}`);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Demo login failed");
    } finally {
      setAuthSubmitting(false);
    }
  }

  function handleLogout() {
    setStoredToken(null);
    setUser(null);
    setDeals([]);
    setSelectedDeal(null);
  }

  async function openDealDetail(deal: Deal) {
    setSelectedDeal(deal);
    setEditDealForm({
      title: deal.title,
      company: deal.company,
      contactName: deal.contactName,
      contactEmail: deal.contactEmail,
      contactPhone: deal.contactPhone,
      stage: deal.stage,
      valueDollars: String(Math.round(deal.valueCents / 100)),
      probability: String(deal.probability),
      source: deal.source,
      expectedCloseDate: deal.expectedCloseDate,
      notes: deal.notes
    });
    try {
      const res = await apiClient.getDeal(deal.id);
      setDealActivities(res.activities);
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "Failed to load deal activities");
    }
  }

  async function handleCreateDeal(e: React.FormEvent) {
    e.preventDefault();
    try {
      const valueCents = Math.max(0, Math.round(Number(newDealForm.valueDollars || 0) * 100));
      const probability = Math.min(100, Math.max(0, Number(newDealForm.probability || 15)));
      await apiClient.createDeal({
        title: newDealForm.title,
        company: newDealForm.company,
        contactName: newDealForm.contactName,
        contactEmail: newDealForm.contactEmail,
        contactPhone: newDealForm.contactPhone,
        stage: newDealForm.stage,
        valueCents,
        probability,
        source: newDealForm.source,
        expectedCloseDate: newDealForm.expectedCloseDate,
        notes: newDealForm.notes
      });
      setCreateOpen(false);
      setNewDealForm({
        title: "",
        company: "",
        contactName: "",
        contactEmail: "",
        contactPhone: "",
        stage: "new",
        valueDollars: "25000",
        probability: "15",
        source: "manual",
        expectedCloseDate: "",
        notes: ""
      });
      showToast("success", "New lead / deal added to pipeline");
      await loadWorkspaceData();
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "Failed to create deal");
    }
  }

  async function handleMoveDealStage(dealId: string, targetStage: PipelineStage) {
    if (!canEdit) return;
    try {
      await apiClient.updateDeal(dealId, { stage: targetStage });
      showToast("success", `Deal moved to ${STAGE_META[targetStage].label}`);
      await loadWorkspaceData();
      if (selectedDeal?.id === dealId) {
        const refreshed = await apiClient.getDeal(dealId);
        setSelectedDeal(refreshed.deal);
        setEditDealForm((prev) => ({
          ...prev,
          stage: refreshed.deal.stage,
          probability: String(refreshed.deal.probability)
        }));
        setDealActivities(refreshed.activities);
      }
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "Failed to update stage");
    }
  }

  async function handleSaveDealDetail(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedDeal || !canEdit) return;
    try {
      const res = await apiClient.updateDeal(selectedDeal.id, {
        title: editDealForm.title,
        company: editDealForm.company,
        contactName: editDealForm.contactName,
        contactEmail: editDealForm.contactEmail,
        contactPhone: editDealForm.contactPhone,
        stage: editDealForm.stage,
        valueCents: Math.max(0, Math.round(Number(editDealForm.valueDollars || 0) * 100)),
        probability: Math.min(100, Math.max(0, Number(editDealForm.probability || 0))),
        source: editDealForm.source,
        expectedCloseDate: editDealForm.expectedCloseDate,
        notes: editDealForm.notes
      });
      const detail = await apiClient.getDeal(res.deal.id);
      setSelectedDeal(detail.deal);
      setDealActivities(detail.activities);
      showToast("success", "Deal updated");
      await loadWorkspaceData();
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "Failed to update deal");
    }
  }

  async function handleDeleteDeal(dealId: string) {
    if (!isAdmin) return;
    try {
      await apiClient.deleteDeal(dealId);
      if (selectedDeal?.id === dealId) setSelectedDeal(null);
      showToast("success", "Deal removed from pipeline");
      await loadWorkspaceData();
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "Failed to delete deal");
    }
  }

  async function handleAddActivity(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedDeal || !canEdit || !newActivity.content.trim()) return;
    try {
      await apiClient.addActivity(selectedDeal.id, newActivity);
      setNewActivity({ activityType: "note", content: "" });
      const detail = await apiClient.getDeal(selectedDeal.id);
      setDealActivities(detail.activities);
      showToast("success", "Activity note logged");
      await loadWorkspaceData();
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "Failed to log activity");
    }
  }

  async function handleDispatchWebhook(e: React.FormEvent) {
    e.preventDefault();
    if (!canEdit) return;
    try {
      const res = await apiClient.testWebhookDispatch({
        company: webhookForm.company,
        contactName: webhookForm.contactName,
        contactEmail: webhookForm.contactEmail,
        estimatedValueCents: Math.max(0, Math.round(Number(webhookForm.estimatedValueDollars || 0) * 100)),
        source: webhookForm.source,
        notes: webhookForm.notes,
        simulateInvalidSignature: webhookForm.simulateInvalidSignature
      });
      setWebhookLastResult({ status: res.status, body: res.data });
      if (res.ok) {
        showToast("success", "HMAC webhook verified (202) — Lead captured in New Lead column");
      } else {
        showToast("error", `Webhook rejected (${res.status}): HMAC verification failed`);
      }
      await loadWorkspaceData();
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "Webhook test failed");
    }
  }

  async function handleRoleChange(userId: string, role: Role) {
    if (!isAdmin) return;
    try {
      await apiClient.updateUserRole(userId, role);
      showToast("success", `Updated user role to ${role}`);
      await loadWorkspaceData();
    } catch (err) {
      showToast("error", err instanceof Error ? err.message : "Role update failed");
    }
  }

  const dealsByStage = useMemo(() => {
    const grouped: Record<PipelineStage, Deal[]> = {
      new: [],
      qualified: [],
      proposal: [],
      won: [],
      lost: []
    };
    for (const deal of deals) {
      grouped[deal.stage].push(deal);
    }
    return grouped;
  }, [deals]);

  if (authChecking) {
    return (
      <div className="min-h-screen bg-canvas flex items-center justify-center">
        <div className="flex items-center gap-2 text-sm text-muted">
          <RefreshCw className="h-4 w-4 animate-spin" />
          Restoring GS CRM workspace...
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-canvas flex flex-col justify-center items-center p-4">
        <div className="absolute top-4 right-4">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => setDarkMode((d) => !d)}
            aria-label="Toggle theme"
          >
            {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            {darkMode ? "Light" : "Dark"}
          </Button>
        </div>

        <Card className="w-full max-w-md p-6 sm:p-8 space-y-6">
          <div className="space-y-2 text-center">
            <div className="mx-auto h-11 w-11 rounded-xl bg-blue-600 text-white flex items-center justify-center shadow-lg shadow-blue-600/25">
              <TrendingUp className="h-6 w-6" />
            </div>
            <h1 className="text-xl font-bold tracking-tight text-primary">
              GS CRM & Lead Pipeline Suite
            </h1>
            <p className="text-xs text-muted">
              Revenue Kanban, activity timelines, HMAC lead capture, and role-based access control.
            </p>
          </div>

          <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-elevated">
            <button
              type="button"
              onClick={() => {
                setAuthMode("login");
                setAuthError(null);
              }}
              className={`rounded-md py-1.5 text-xs font-medium transition-colors ${
                authMode === "login"
                  ? "bg-surface text-primary shadow-sm"
                  : "text-muted hover:text-primary"
              }`}
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => {
                setAuthMode("register");
                setAuthError(null);
              }}
              className={`rounded-md py-1.5 text-xs font-medium transition-colors ${
                authMode === "register"
                  ? "bg-surface text-primary shadow-sm"
                  : "text-muted hover:text-primary"
              }`}
            >
              Create Account
            </button>
          </div>

          {authError && (
            <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-500">
              {authError}
            </div>
          )}

          <form onSubmit={handleAuthSubmit} className="space-y-4">
            {authMode === "register" && (
              <Input
                label="Full Name"
                placeholder="Alex Rivera"
                value={authForm.fullName}
                onChange={(e) => setAuthForm((f) => ({ ...f, fullName: e.target.value }))}
                required
              />
            )}
            <Input
              label="Work Email"
              type="email"
              placeholder="name@company.com"
              value={authForm.email}
              onChange={(e) => setAuthForm((f) => ({ ...f, email: e.target.value }))}
              required
            />
            <Input
              label="Password"
              type="password"
              placeholder="Minimum 8 characters"
              value={authForm.password}
              onChange={(e) => setAuthForm((f) => ({ ...f, password: e.target.value }))}
              required
            />
            <Button type="submit" className="w-full" disabled={authSubmitting}>
              {authSubmitting
                ? "Authenticating..."
                : authMode === "login"
                ? "Sign In to Pipeline"
                : "Create CRM Account"}
            </Button>
          </form>

          <div className="pt-4 border-t border-theme space-y-2.5">
            <p className="text-[11px] font-medium uppercase tracking-wider text-muted text-center">
              Quick Demo Access (RBAC Roles)
            </p>
            <div className="grid grid-cols-3 gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={authSubmitting}
                onClick={() => handleDemoLogin("admin@gscrm.local")}
              >
                Admin
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={authSubmitting}
                onClick={() => handleDemoLogin("editor@gscrm.local")}
              >
                Editor
              </Button>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                disabled={authSubmitting}
                onClick={() => handleDemoLogin("viewer@gscrm.local")}
              >
                Viewer
              </Button>
            </div>
          </div>
        </Card>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-canvas text-primary flex flex-col">
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 flex items-center gap-2 rounded-xl px-4 py-3 text-sm font-medium shadow-lg border ${
            toast.type === "success"
              ? "bg-emerald-600 text-white border-emerald-500"
              : "bg-red-600 text-white border-red-500"
          }`}
        >
          {toast.type === "success" ? (
            <CheckCircle2 className="h-4 w-4" />
          ) : (
            <ShieldAlert className="h-4 w-4" />
          )}
          <span>{toast.message}</span>
        </div>
      )}

      {/* Top Navigation */}
      <header className="sticky top-0 z-30 border-b border-theme bg-surface/90 backdrop-blur-md">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-9 w-9 rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0">
              <TrendingUp className="h-5 w-5" />
            </div>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-bold tracking-tight truncate">
                GS CRM Pipeline
              </h1>
              <p className="text-[11px] text-muted hidden sm:block">
                Leads, Deals, Activity & HMAC Capture
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-3">
            <div className="hidden md:flex items-center gap-2 px-3 py-1.5 rounded-lg bg-elevated border border-theme">
              <UserIcon className="h-3.5 w-3.5 text-muted" />
              <span className="text-xs font-medium text-primary">{user.fullName}</span>
              <RoleBadge role={user.role} />
            </div>

            {canEdit && (
              <Button size="sm" onClick={() => setCreateOpen(true)}>
                <Plus className="h-4 w-4" />
                <span className="hidden sm:inline">New Deal</span>
              </Button>
            )}

            <Button
              variant="secondary"
              size="sm"
              onClick={() => setDarkMode((d) => !d)}
              aria-label="Toggle dark or light mode"
            >
              {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </Button>

            <Button variant="ghost" size="sm" onClick={handleLogout} title="Sign Out">
              <LogOut className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1440px] w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* KPI Strip */}
        <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <StatCard
            label="Active Pipeline"
            value={formatCurrency(summary?.totalValueCents ?? 0)}
            subtext="Excludes closed-lost deals"
            icon={<DollarSign className="h-5 w-5" />}
          />
          <StatCard
            label="Weighted Forecast"
            value={formatCurrency(summary?.weightedValueCents ?? 0)}
            subtext="Value × stage probability"
            icon={<Sparkles className="h-5 w-5" />}
          />
          <StatCard
            label="Pipeline Deals"
            value={String(summary?.totalDeals ?? 0)}
            subtext={`${summary?.byStage.new.count ?? 0} new · ${summary?.byStage.proposal.count ?? 0} in proposal`}
            icon={<Kanban className="h-5 w-5" />}
          />
          <StatCard
            label="Win Rate"
            value={`${summary?.winRatePercent ?? 0}%`}
            subtext={`${summary?.byStage.won.count ?? 0} won / ${summary?.byStage.lost.count ?? 0} lost`}
            icon={<CheckCircle2 className="h-5 w-5" />}
          />
        </section>

        {/* Controls & Navigation Tabs */}
        <section className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5 p-1 rounded-xl bg-surface border border-theme">
            <button
              onClick={() => setActiveTab("kanban")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                activeTab === "kanban"
                  ? "bg-blue-600 text-white"
                  : "text-secondary hover:text-primary hover:bg-elevated"
              }`}
            >
              <Kanban className="h-3.5 w-3.5" />
              Kanban Board
            </button>
            <button
              onClick={() => setActiveTab("table")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                activeTab === "table"
                  ? "bg-blue-600 text-white"
                  : "text-secondary hover:text-primary hover:bg-elevated"
              }`}
            >
              <List className="h-3.5 w-3.5" />
              Pipeline Table
            </button>
            <button
              onClick={() => setActiveTab("webhooks")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                activeTab === "webhooks"
                  ? "bg-blue-600 text-white"
                  : "text-secondary hover:text-primary hover:bg-elevated"
              }`}
            >
              <Webhook className="h-3.5 w-3.5" />
              Webhooks & Capture
              <Badge tone="neutral" className="ml-0.5">
                {webhookEvents.length}
              </Badge>
            </button>
            <button
              onClick={() => setActiveTab("audit")}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors ${
                activeTab === "audit"
                  ? "bg-blue-600 text-white"
                  : "text-secondary hover:text-primary hover:bg-elevated"
              }`}
            >
              <Shield className="h-3.5 w-3.5" />
              Team & Audit
            </button>
          </div>

          {(activeTab === "kanban" || activeTab === "table") && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1 sm:w-64">
                <Search className="h-4 w-4 text-muted absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="search"
                  placeholder="Search deals, companies, contacts..."
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  className="w-full rounded-lg border border-theme-strong bg-surface pl-9 pr-3 py-1.5 text-xs text-primary placeholder:text-muted focus:border-blue-500 focus:outline-none"
                />
              </div>
              <select
                value={stageFilter}
                onChange={(e) => setStageFilter(e.target.value)}
                aria-label="Filter by stage"
                className="rounded-lg border border-theme-strong bg-surface px-3 py-1.5 text-xs text-primary focus:border-blue-500 focus:outline-none"
              >
                <option value="all">All Stages</option>
                {STAGES.map((st) => (
                  <option key={st} value={st}>
                    {STAGE_META[st].label}
                  </option>
                ))}
              </select>
              <Button variant="secondary" size="sm" onClick={loadWorkspaceData}>
                <RefreshCw className={`h-3.5 w-3.5 ${loadingDeals ? "animate-spin" : ""}`} />
              </Button>
            </div>
          )}
        </section>

        {/* RBAC Read-Only Banner for Viewers */}
        {!canEdit && (
          <div className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-2.5 flex items-center justify-between text-xs">
            <span className="text-amber-700 dark:text-amber-300 font-medium">
              Viewer Mode: You have read-only access to pipeline metrics, deal details, and logs.
            </span>
            <RoleBadge role={user.role} />
          </div>
        )}

        {/* TAB 1: KANBAN BOARD */}
        {activeTab === "kanban" && (
          <section className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-5 gap-4 items-start">
            {STAGES.map((stage, stageIdx) => {
              const stageDeals = dealsByStage[stage];
              const stageSum = stageDeals.reduce((acc, d) => acc + d.valueCents, 0);
              const meta = STAGE_META[stage];

              return (
                <div
                  key={stage}
                  onDragOver={(e) => {
                    if (canEdit) e.preventDefault();
                  }}
                  onDrop={(e) => {
                    e.preventDefault();
                    if (canEdit && draggingDealId) {
                      handleMoveDealStage(draggingDealId, stage);
                      setDraggingDealId(null);
                    }
                  }}
                  className="rounded-xl bg-elevated/60 border border-theme p-3 space-y-3 min-h-[380px]"
                >
                  <div className="flex items-center justify-between gap-2 pb-2 border-b border-theme">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className={`h-2.5 w-2.5 rounded-full ${meta.dot} shrink-0`} />
                      <h3 className="text-xs font-semibold uppercase tracking-wider text-primary truncate">
                        {meta.label}
                      </h3>
                      <span className="rounded-full bg-surface border border-theme px-1.5 py-0.5 text-[11px] font-medium text-muted">
                        {stageDeals.length}
                      </span>
                    </div>
                    <span className="text-xs font-semibold text-secondary">
                      {formatCurrency(stageSum)}
                    </span>
                  </div>

                  <div className="space-y-2.5">
                    {stageDeals.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-theme py-8 px-3 text-center text-xs text-muted">
                        {canEdit ? "Drop deal here" : "No deals in stage"}
                      </div>
                    ) : (
                      stageDeals.map((deal) => (
                        <Card
                          key={deal.id}
                          draggable={canEdit}
                          onDragStart={() => setDraggingDealId(deal.id)}
                          onDragEnd={() => setDraggingDealId(null)}
                          className="p-3.5 space-y-2.5 hover:border-blue-500/50 transition-all cursor-pointer group"
                          onClick={() => openDealDetail(deal)}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <h4 className="text-sm font-semibold text-primary leading-snug group-hover:text-blue-500 transition-colors">
                              {deal.title}
                            </h4>
                          </div>

                          <div className="flex items-center gap-1.5 text-xs text-secondary">
                            <Building2 className="h-3.5 w-3.5 text-muted shrink-0" />
                            <span className="truncate">{deal.company}</span>
                          </div>

                          <div className="flex items-center justify-between pt-1">
                            <span className="text-sm font-bold text-primary">
                              {formatCurrency(deal.valueCents, deal.currency)}
                            </span>
                            <Badge tone="neutral">{deal.probability}% prob</Badge>
                          </div>

                          <div className="w-full h-1.5 rounded-full bg-elevated overflow-hidden">
                            <div
                              className={`h-full rounded-full ${meta.dot}`}
                              style={{ width: `${deal.probability}%` }}
                            />
                          </div>

                          <div className="flex items-center justify-between pt-1 border-t border-theme text-[11px] text-muted">
                            <span className="truncate">{deal.contactName}</span>
                            <span className="px-1.5 py-0.5 rounded bg-elevated text-[10px]">
                              {deal.source}
                            </span>
                          </div>

                          {canEdit && (
                            <div
                              className="flex items-center justify-between pt-1 gap-1"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                disabled={stageIdx === 0}
                                onClick={() => handleMoveDealStage(deal.id, STAGES[stageIdx - 1]!)}
                                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted hover:text-primary hover:bg-elevated disabled:opacity-30"
                                title="Move left"
                              >
                                <ArrowLeft className="h-3 w-3" />
                                Prev
                              </button>
                              <button
                                type="button"
                                disabled={stageIdx === STAGES.length - 1}
                                onClick={() => handleMoveDealStage(deal.id, STAGES[stageIdx + 1]!)}
                                className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted hover:text-primary hover:bg-elevated disabled:opacity-30"
                                title="Move right"
                              >
                                Next
                                <ArrowRight className="h-3 w-3" />
                              </button>
                            </div>
                          )}
                        </Card>
                      ))
                    )}
                  </div>
                </div>
              );
            })}
          </section>
        )}

        {/* TAB 2: PIPELINE TABLE */}
        {activeTab === "table" && (
          <Card className="overflow-hidden">
            {deals.length === 0 ? (
              <div className="p-6">
                <EmptyState
                  icon={<Kanban className="h-6 w-6" />}
                  title="No matching deals found"
                  description="Adjust your stage or search filter, or create a new lead to populate your pipeline."
                  action={
                    canEdit ? (
                      <Button size="sm" onClick={() => setCreateOpen(true)}>
                        <Plus className="h-4 w-4" />
                        Create Lead / Deal
                      </Button>
                    ) : undefined
                  }
                />
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-theme bg-elevated/50 text-[11px] uppercase tracking-wider text-muted">
                      <th className="py-3 px-4 font-semibold">Deal & Company</th>
                      <th className="py-3 px-4 font-semibold">Contact</th>
                      <th className="py-3 px-4 font-semibold">Stage</th>
                      <th className="py-3 px-4 font-semibold text-right">Value</th>
                      <th className="py-3 px-4 font-semibold text-right">Prob</th>
                      <th className="py-3 px-4 font-semibold">Source</th>
                      <th className="py-3 px-4 font-semibold">Target Close</th>
                      <th className="py-3 px-4 font-semibold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-theme text-sm">
                    {deals.map((deal) => (
                      <tr
                        key={deal.id}
                        className="hover:bg-elevated/40 transition-colors cursor-pointer"
                        onClick={() => openDealDetail(deal)}
                      >
                        <td className="py-3 px-4">
                          <div className="font-semibold text-primary">{deal.title}</div>
                          <div className="text-xs text-muted">{deal.company}</div>
                        </td>
                        <td className="py-3 px-4">
                          <div className="text-xs font-medium text-primary">{deal.contactName}</div>
                          <div className="text-xs text-muted">{deal.contactEmail}</div>
                        </td>
                        <td className="py-3 px-4" onClick={(e) => e.stopPropagation()}>
                          {canEdit ? (
                            <select
                              value={deal.stage}
                              onChange={(e) =>
                                handleMoveDealStage(deal.id, e.target.value as PipelineStage)
                              }
                              className="rounded-md border border-theme-strong bg-surface px-2 py-1 text-xs text-primary"
                            >
                              {STAGES.map((st) => (
                                <option key={st} value={st}>
                                  {STAGE_META[st].label}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <StageBadge stage={deal.stage} />
                          )}
                        </td>
                        <td className="py-3 px-4 text-right font-semibold">
                          {formatCurrency(deal.valueCents, deal.currency)}
                        </td>
                        <td className="py-3 px-4 text-right text-xs text-secondary">
                          {deal.probability}%
                        </td>
                        <td className="py-3 px-4">
                          <Badge tone="neutral">{deal.source}</Badge>
                        </td>
                        <td className="py-3 px-4 text-xs text-muted">
                          {deal.expectedCloseDate || "—"}
                        </td>
                        <td
                          className="py-3 px-4 text-right"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => openDealDetail(deal)}
                            >
                              Inspect
                            </Button>
                            {isAdmin && (
                              <Button
                                variant="ghost"
                                size="sm"
                                className="text-red-500 hover:text-red-600"
                                onClick={() => handleDeleteDeal(deal.id)}
                                title="Delete deal (Admin)"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        )}

        {/* TAB 3: WEBHOOK CAPTURE & INSPECTOR */}
        {activeTab === "webhooks" && (
          <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <Card className="lg:col-span-5 p-5 space-y-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-primary flex items-center gap-2">
                    <Webhook className="h-4 w-4 text-blue-500" />
                    Inbound Lead Capture Simulator
                  </h2>
                  <p className="text-xs text-muted mt-0.5">
                    Endpoint: <code className="text-primary">POST /api/webhooks/inbound-lead</code>{" "}
                    protected by <code className="text-primary">X-Webhook-Signature</code> (HMAC-SHA256).
                  </p>
                </div>
              </div>

              <form onSubmit={handleDispatchWebhook} className="space-y-3">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Input
                    label="Company"
                    value={webhookForm.company}
                    onChange={(e) => setWebhookForm((f) => ({ ...f, company: e.target.value }))}
                    required
                  />
                  <Input
                    label="Estimated Value (USD)"
                    type="number"
                    min={0}
                    value={webhookForm.estimatedValueDollars}
                    onChange={(e) =>
                      setWebhookForm((f) => ({ ...f, estimatedValueDollars: e.target.value }))
                    }
                    required
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <Input
                    label="Contact Name"
                    value={webhookForm.contactName}
                    onChange={(e) =>
                      setWebhookForm((f) => ({ ...f, contactName: e.target.value }))
                    }
                    required
                  />
                  <Input
                    label="Contact Email"
                    type="email"
                    value={webhookForm.contactEmail}
                    onChange={(e) =>
                      setWebhookForm((f) => ({ ...f, contactEmail: e.target.value }))
                    }
                    required
                  />
                </div>
                <Input
                  label="Source Tag"
                  value={webhookForm.source}
                  onChange={(e) => setWebhookForm((f) => ({ ...f, source: e.target.value }))}
                />
                <Textarea
                  label="Lead Notes"
                  rows={2}
                  value={webhookForm.notes}
                  onChange={(e) => setWebhookForm((f) => ({ ...f, notes: e.target.value }))}
                />

                <label className="flex items-center gap-2 text-xs text-secondary pt-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={webhookForm.simulateInvalidSignature}
                    onChange={(e) =>
                      setWebhookForm((f) => ({
                        ...f,
                        simulateInvalidSignature: e.target.checked
                      }))
                    }
                    className="rounded border-theme-strong"
                  />
                  Simulate tampered HMAC signature (expects 401 rejection)
                </label>

                <Button type="submit" className="w-full" disabled={!canEdit}>
                  <Send className="h-4 w-4" />
                  {canEdit
                    ? "Dispatch Signed Inbound Lead Webhook"
                    : "Editor/Admin role required to dispatch"}
                </Button>
              </form>

              {webhookLastResult && (
                <div className="rounded-lg border border-theme bg-elevated p-3 space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-medium">
                    <span>Last Dispatch Response</span>
                    <Badge tone={webhookLastResult.status === 202 ? "emerald" : "red"}>
                      HTTP {webhookLastResult.status}
                    </Badge>
                  </div>
                  <pre className="text-[11px] font-mono text-secondary overflow-x-auto max-h-40">
                    {JSON.stringify(webhookLastResult.body, null, 2)}
                  </pre>
                </div>
              )}
            </Card>

            <Card className="lg:col-span-7 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-semibold text-primary">Webhook Delivery Log</h2>
                  <p className="text-xs text-muted">
                    Verified and rejected inbound webhook payloads audited in real time.
                  </p>
                </div>
                <Button variant="secondary" size="sm" onClick={loadWorkspaceData}>
                  <RefreshCw className="h-3.5 w-3.5" />
                </Button>
              </div>

              <div className="space-y-2.5 max-h-[540px] overflow-y-auto pr-1">
                {webhookEvents.length === 0 ? (
                  <EmptyState
                    icon={<Webhook className="h-5 w-5" />}
                    title="No webhook deliveries yet"
                    description="Use the simulator or POST to /api/webhooks/inbound-lead with an HMAC-SHA256 signature."
                  />
                ) : (
                  webhookEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="rounded-lg border border-theme bg-elevated/40 p-3 space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Badge tone={ev.signatureValid ? "emerald" : "red"}>
                            {ev.signatureValid ? "HMAC Verified" : "HMAC Rejected"}
                          </Badge>
                          <span className="text-xs font-semibold text-primary">{ev.eventType}</span>
                          <span className="text-xs text-muted">via {ev.source}</span>
                        </div>
                        <div className="flex items-center gap-2 text-xs text-muted">
                          <Badge tone={ev.httpStatus < 300 ? "blue" : "red"}>
                            {ev.httpStatus} {ev.status}
                          </Badge>
                          <span>{formatDate(ev.createdAt)}</span>
                        </div>
                      </div>
                      {ev.errorMessage && (
                        <p className="text-xs text-red-500">{ev.errorMessage}</p>
                      )}
                      <pre className="text-[11px] font-mono text-secondary bg-surface rounded p-2 border border-theme overflow-x-auto">
                        {ev.payload}
                      </pre>
                    </div>
                  ))
                )}
              </div>
            </Card>
          </section>
        )}

        {/* TAB 4: TEAM RBAC & AUDIT LOG */}
        {activeTab === "audit" && (
          <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {isAdmin && (
              <Card className="lg:col-span-5 p-5 space-y-4">
                <div>
                  <h2 className="text-base font-semibold text-primary flex items-center gap-2">
                    <ShieldCheck className="h-4 w-4 text-violet-500" />
                    Team Role Management (RBAC)
                  </h2>
                  <p className="text-xs text-muted mt-0.5">
                    Admins can assign roles: Admin (full), Editor (create/edit deals), Viewer (read-only).
                  </p>
                </div>

                <div className="divide-y divide-theme">
                  {teamUsers.map((member) => (
                    <div
                      key={member.id}
                      className="py-3 flex items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-primary truncate">
                          {member.fullName}
                        </p>
                        <p className="text-xs text-muted truncate">{member.email}</p>
                      </div>
                      <select
                        value={member.role}
                        disabled={member.id === user.id}
                        onChange={(e) => handleRoleChange(member.id, e.target.value as Role)}
                        className="rounded-lg border border-theme-strong bg-surface px-2.5 py-1 text-xs text-primary disabled:opacity-60"
                      >
                        <option value="admin">Admin</option>
                        <option value="editor">Editor</option>
                        <option value="viewer">Viewer</option>
                      </select>
                    </div>
                  ))}
                </div>
              </Card>
            )}

            <Card className={`${isAdmin ? "lg:col-span-7" : "lg:col-span-12"} p-5 space-y-4`}>
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-semibold text-primary flex items-center gap-2">
                    <Activity className="h-4 w-4 text-blue-500" />
                    Security & Pipeline Audit Log
                  </h2>
                  <p className="text-xs text-muted">
                    Immutable trail of authentication, stage transitions, deletions, and webhook events.
                  </p>
                </div>
                <Button variant="secondary" size="sm" onClick={loadWorkspaceData}>
                  <RefreshCw className="h-3.5 w-3.5" />
                </Button>
              </div>

              <div className="overflow-x-auto max-h-[520px]">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-theme text-muted uppercase tracking-wider">
                      <th className="py-2 px-3">Action</th>
                      <th className="py-2 px-3">Actor</th>
                      <th className="py-2 px-3">Entity</th>
                      <th className="py-2 px-3">Details</th>
                      <th className="py-2 px-3 text-right">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-theme">
                    {auditLogs.map((log) => (
                      <tr key={log.id} className="hover:bg-elevated/40">
                        <td className="py-2.5 px-3 font-mono font-medium text-primary">
                          {log.action}
                        </td>
                        <td className="py-2.5 px-3 text-secondary">{log.actorEmail}</td>
                        <td className="py-2.5 px-3 text-muted">
                          {log.entityType}
                          {log.entityId ? `:${log.entityId.slice(0, 8)}` : ""}
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[11px] text-secondary max-w-xs truncate">
                          {log.details}
                        </td>
                        <td className="py-2.5 px-3 text-right text-muted whitespace-nowrap">
                          {formatDate(log.createdAt)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </section>
        )}
      </main>

      {/* CREATE DEAL MODAL */}
      <Modal
        open={createOpen}
        title="Create Lead / Deal"
        subtitle="Add a qualified opportunity to the revenue pipeline."
        onClose={() => setCreateOpen(false)}
      >
        <form onSubmit={handleCreateDeal} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <Input
              label="Deal Title"
              placeholder="Enterprise Platform Expansion"
              value={newDealForm.title}
              onChange={(e) => setNewDealForm((f) => ({ ...f, title: e.target.value }))}
              required
            />
            <Input
              label="Company"
              placeholder="Acme Corp"
              value={newDealForm.company}
              onChange={(e) => setNewDealForm((f) => ({ ...f, company: e.target.value }))}
              required
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Input
              label="Contact Name"
              placeholder="Jane Doe"
              value={newDealForm.contactName}
              onChange={(e) => setNewDealForm((f) => ({ ...f, contactName: e.target.value }))}
              required
            />
            <Input
              label="Contact Email"
              type="email"
              placeholder="jane@acme.com"
              value={newDealForm.contactEmail}
              onChange={(e) => setNewDealForm((f) => ({ ...f, contactEmail: e.target.value }))}
              required
            />
            <Input
              label="Contact Phone"
              placeholder="+1-415-555-0100"
              value={newDealForm.contactPhone}
              onChange={(e) => setNewDealForm((f) => ({ ...f, contactPhone: e.target.value }))}
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <Select
              label="Stage"
              value={newDealForm.stage}
              onChange={(e) => setNewDealForm((f) => ({ ...f, stage: e.target.value as PipelineStage }))}
            >
              {STAGES.map((st) => (
                <option key={st} value={st}>
                  {STAGE_META[st].label}
                </option>
              ))}
            </Select>
            <Input
              label="Value (USD)"
              type="number"
              min={0}
              value={newDealForm.valueDollars}
              onChange={(e) => setNewDealForm((f) => ({ ...f, valueDollars: e.target.value }))}
              required
            />
            <Input
              label="Probability (%)"
              type="number"
              min={0}
              max={100}
              value={newDealForm.probability}
              onChange={(e) => setNewDealForm((f) => ({ ...f, probability: e.target.value }))}
              required
            />
            <Input
              label="Target Close Date"
              type="date"
              value={newDealForm.expectedCloseDate}
              onChange={(e) => setNewDealForm((f) => ({ ...f, expectedCloseDate: e.target.value }))}
            />
          </div>

          <Textarea
            label="Deal Notes"
            rows={3}
            placeholder="Key pain points, decision criteria, next steps..."
            value={newDealForm.notes}
            onChange={(e) => setNewDealForm((f) => ({ ...f, notes: e.target.value }))}
          />

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">Create Deal</Button>
          </div>
        </form>
      </Modal>

      {/* DEAL DETAIL & ACTIVITY MODAL */}
      <Modal
        open={Boolean(selectedDeal)}
        title={selectedDeal?.title || "Deal Details"}
        subtitle={
          selectedDeal
            ? `${selectedDeal.company} · Created ${formatDate(selectedDeal.createdAt)}`
            : undefined
        }
        onClose={() => setSelectedDeal(null)}
        maxWidth="max-w-4xl"
      >
        {selectedDeal && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Left: Edit Deal Form */}
            <form onSubmit={handleSaveDealDetail} className="lg:col-span-7 space-y-3.5">
              <div className="flex items-center justify-between">
                <StageBadge stage={selectedDeal.stage} />
                {isAdmin && (
                  <Button
                    type="button"
                    variant="danger"
                    size="sm"
                    onClick={() => handleDeleteDeal(selectedDeal.id)}
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete Deal
                  </Button>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  label="Deal Title"
                  disabled={!canEdit}
                  value={editDealForm.title}
                  onChange={(e) => setEditDealForm((f) => ({ ...f, title: e.target.value }))}
                />
                <Input
                  label="Company"
                  disabled={!canEdit}
                  value={editDealForm.company}
                  onChange={(e) => setEditDealForm((f) => ({ ...f, company: e.target.value }))}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  label="Contact Name"
                  disabled={!canEdit}
                  value={editDealForm.contactName}
                  onChange={(e) => setEditDealForm((f) => ({ ...f, contactName: e.target.value }))}
                />
                <Input
                  label="Contact Email"
                  disabled={!canEdit}
                  value={editDealForm.contactEmail}
                  onChange={(e) => setEditDealForm((f) => ({ ...f, contactEmail: e.target.value }))}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <Select
                  label="Pipeline Stage"
                  disabled={!canEdit}
                  value={editDealForm.stage}
                  onChange={(e) =>
                    setEditDealForm((f) => ({ ...f, stage: e.target.value as PipelineStage }))
                  }
                >
                  {STAGES.map((st) => (
                    <option key={st} value={st}>
                      {STAGE_META[st].label}
                    </option>
                  ))}
                </Select>
                <Input
                  label="Deal Value (USD)"
                  type="number"
                  min={0}
                  disabled={!canEdit}
                  value={editDealForm.valueDollars}
                  onChange={(e) => setEditDealForm((f) => ({ ...f, valueDollars: e.target.value }))}
                />
                <Input
                  label="Probability (%)"
                  type="number"
                  min={0}
                  max={100}
                  disabled={!canEdit}
                  value={editDealForm.probability}
                  onChange={(e) => setEditDealForm((f) => ({ ...f, probability: e.target.value }))}
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Input
                  label="Phone"
                  disabled={!canEdit}
                  value={editDealForm.contactPhone}
                  onChange={(e) => setEditDealForm((f) => ({ ...f, contactPhone: e.target.value }))}
                />
                <Input
                  label="Expected Close Date"
                  type="date"
                  disabled={!canEdit}
                  value={editDealForm.expectedCloseDate}
                  onChange={(e) =>
                    setEditDealForm((f) => ({ ...f, expectedCloseDate: e.target.value }))
                  }
                />
              </div>

              <Textarea
                label="Summary Notes"
                rows={3}
                disabled={!canEdit}
                value={editDealForm.notes}
                onChange={(e) => setEditDealForm((f) => ({ ...f, notes: e.target.value }))}
              />

              {canEdit && (
                <div className="flex justify-end pt-1">
                  <Button type="submit">Save Changes</Button>
                </div>
              )}
            </form>

            {/* Right: Activity Notes Timeline */}
            <div className="lg:col-span-5 flex flex-col border-t lg:border-t-0 lg:border-l border-theme pt-4 lg:pt-0 lg:pl-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-primary">Activity Timeline</h3>
                <Badge tone="neutral">{dealActivities.length} events</Badge>
              </div>

              {canEdit && (
                <form onSubmit={handleAddActivity} className="space-y-2 rounded-xl bg-elevated/60 p-3 border border-theme">
                  <div className="flex items-center gap-2">
                    <select
                      value={newActivity.activityType}
                      onChange={(e) =>
                        setNewActivity((a) => ({
                          ...a,
                          activityType: e.target.value as "note" | "call" | "email" | "meeting"
                        }))
                      }
                      className="rounded-lg border border-theme-strong bg-surface px-2.5 py-1 text-xs text-primary"
                    >
                      <option value="note">Note</option>
                      <option value="call">Call</option>
                      <option value="email">Email</option>
                      <option value="meeting">Meeting</option>
                    </select>
                    <span className="text-[11px] text-muted">Log customer touchpoint</span>
                  </div>
                  <textarea
                    rows={2}
                    placeholder="Add call summary, follow-up note, or meeting outcome..."
                    value={newActivity.content}
                    onChange={(e) => setNewActivity((a) => ({ ...a, content: e.target.value }))}
                    className="w-full rounded-lg border border-theme-strong bg-surface px-3 py-2 text-xs text-primary placeholder:text-muted focus:border-blue-500 focus:outline-none"
                    required
                  />
                  <Button type="submit" size="sm" className="w-full">
                    Add Activity Note
                  </Button>
                </form>
              )}

              <div className="space-y-2.5 max-h-[340px] overflow-y-auto pr-1">
                {dealActivities.map((act) => (
                  <div
                    key={act.id}
                    className="rounded-lg border border-theme bg-surface p-3 space-y-1"
                  >
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <div className="flex items-center gap-1.5 font-medium text-primary">
                        {act.activityType === "call" && <Phone className="h-3 w-3 text-blue-500" />}
                        {act.activityType === "email" && <Mail className="h-3 w-3 text-violet-500" />}
                        {act.activityType === "meeting" && (
                          <Calendar className="h-3 w-3 text-amber-500" />
                        )}
                        {act.activityType === "stage_change" && (
                          <TrendingUp className="h-3 w-3 text-emerald-500" />
                        )}
                        <span>{act.authorName}</span>
                        <Badge tone="neutral">{act.activityType}</Badge>
                      </div>
                      <span className="text-muted">{formatDate(act.createdAt)}</span>
                    </div>
                    <p className="text-xs text-secondary leading-relaxed">{act.content}</p>
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

export default App;
