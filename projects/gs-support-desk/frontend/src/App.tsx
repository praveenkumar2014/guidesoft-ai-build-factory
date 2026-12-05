import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertOctagon,
  CheckCircle2,
  Clock,
  Eye,
  EyeOff,
  FileText,
  Filter,
  Flame,
  Headset,
  KeyRound,
  Lock,
  LogOut,
  MessageSquare,
  Plus,
  RefreshCw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Trash2,
  UserCheck,
  Webhook,
  Zap
} from "lucide-react";
import {
  apiClient,
  getStoredToken,
  setStoredToken,
  type AuditLog,
  type AuthUser,
  type CommentVisibility,
  type Role,
  type SlaPolicy,
  type Ticket,
  type TicketComment,
  type TicketPriority,
  type TicketStatus,
  type TicketSummary,
  type WebhookEvent
} from "./lib/api";
import {
  Badge,
  Button,
  Card,
  Input,
  Modal,
  PriorityBadge,
  RoleBadge,
  Select,
  SlaTimerBadge,
  StatusPill,
  Tabs,
  Textarea,
  ThemeToggle
} from "./components/ui";

type WorkspaceTab = "tickets" | "sla" | "webhooks" | "audit";

const STATUS_TRANSITIONS: Record<TicketStatus, TicketStatus[]> = {
  open: ["pending", "resolved", "closed"],
  pending: ["open", "resolved", "closed"],
  resolved: ["open", "closed"],
  closed: ["open"]
};

const DEMO_ACCOUNTS = [
  { label: "Admin", email: "admin@gs-support.local", pass: "AdminPass123!", role: "admin" as Role },
  { label: "Agent (Editor)", email: "agent@gs-support.local", pass: "AgentPass123!", role: "editor" as Role },
  { label: "Customer (Viewer)", email: "viewer@gs-support.local", pass: "ViewerPass123!", role: "viewer" as Role }
];

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - Date.parse(iso);
  const mins = Math.round(diffMs / 60_000);
  if (Math.abs(mins) < 1) return "just now";
  if (mins > 0 && mins < 60) return `${mins}m ago`;
  if (mins >= 60 && mins < 1440) return `${Math.floor(mins / 60)}h ago`;
  if (mins >= 1440) return `${Math.floor(mins / 1440)}d ago`;
  return new Date(iso).toLocaleString();
}

export default function App() {
  const [theme, setTheme] = useState<"dark" | "light">(() => {
    const saved = localStorage.getItem("gs_theme");
    return saved === "light" ? "light" : "dark";
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === "dark") root.classList.add("dark");
    else root.classList.remove("dark");
    localStorage.setItem("gs_theme", theme);
  }, [theme]);

  const [user, setUser] = useState<AuthUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [authEmail, setAuthEmail] = useState("");
  const [authName, setAuthName] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const [activeTab, setActiveTab] = useState<WorkspaceTab>("tickets");
  const [toast, setToast] = useState<{ tone: "success" | "danger" | "info"; text: string } | null>(null);

  // Domain State
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [summary, setSummary] = useState<TicketSummary>({
    total: 0,
    open: 0,
    pending: 0,
    resolved: 0,
    closed: 0,
    breached: 0,
    atRisk: 0
  });
  const [selectedTicketId, setSelectedTicketId] = useState<string | null>(null);
  const [selectedTicket, setSelectedTicket] = useState<Ticket | null>(null);
  const [comments, setComments] = useState<TicketComment[]>([]);
  const [users, setUsers] = useState<AuthUser[]>([]);
  const [policies, setPolicies] = useState<SlaPolicy[]>([]);
  const [webhookEvents, setWebhookEvents] = useState<WebhookEvent[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);

  // Filters
  const [statusFilter, setStatusFilter] = useState<string>("all");
  const [priorityFilter, setPriorityFilter] = useState<string>("all");
  const [slaFilter, setSlaFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");

  // Modals & Forms
  const [createOpen, setCreateOpen] = useState(false);
  const [newSubject, setNewSubject] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newPriority, setNewPriority] = useState<TicketPriority>("normal");
  const [newCategory, setNewCategory] = useState("infrastructure");
  const [commentBody, setCommentBody] = useState("");
  const [commentVisibility, setCommentVisibility] = useState<CommentVisibility>("public");
  const [escalateReason, setEscalateReason] = useState("SLA resolution risk — escalating to on-call");

  // SLA Policy editing state
  const [editingPolicy, setEditingPolicy] = useState<SlaPolicy | null>(null);

  // Webhook Tester state
  const [testerEvent, setTesterEvent] = useState<"sla.escalate" | "sla.breach_ack" | "ticket.priority_bump">(
    "sla.escalate"
  );
  const [testerTicketId, setTesterTicketId] = useState<string>("");
  const [testerReason, setTesterReason] = useState("External PagerDuty escalation trigger");
  const [testerResult, setTesterResult] = useState<{ status: number; body: unknown } | null>(null);

  const notify = useCallback((tone: "success" | "danger" | "info", text: string) => {
    setToast({ tone, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  const canEdit = user?.role === "admin" || user?.role === "editor";
  const isAdmin = user?.role === "admin";

  const loadWorkspaceData = useCallback(async () => {
    if (!user) return;
    try {
      const [ticketRes, policyRes, usersRes] = await Promise.all([
        apiClient.listTickets({
          status: statusFilter,
          priority: priorityFilter,
          slaState: slaFilter,
          search: searchQuery
        }),
        apiClient.listSlaPolicies(),
        apiClient.listUsers()
      ]);
      setTickets(ticketRes.tickets);
      setSummary(ticketRes.summary);
      setPolicies(policyRes.policies);
      setUsers(usersRes.users);

      if (!testerTicketId && ticketRes.tickets[0]) {
        setTesterTicketId(ticketRes.tickets[0].id);
      }

      if (ticketRes.tickets.length > 0) {
        const currentExists = selectedTicketId && ticketRes.tickets.some((t) => t.id === selectedTicketId);
        const nextId = currentExists ? selectedTicketId : ticketRes.tickets[0]!.id;
        setSelectedTicketId(nextId);
      } else {
        setSelectedTicketId(null);
        setSelectedTicket(null);
        setComments([]);
      }

      if (user.role === "admin" || user.role === "editor") {
        const [whRes, audRes] = await Promise.all([
          apiClient.listWebhookEvents(),
          apiClient.listAuditLogs()
        ]);
        setWebhookEvents(whRes.events);
        setAuditLogs(audRes.logs);
      }
    } catch (err) {
      notify("danger", err instanceof Error ? err.message : "Failed to load workspace data");
    }
  }, [user, statusFilter, priorityFilter, slaFilter, searchQuery, selectedTicketId, testerTicketId, notify]);

  const loadSelectedTicketDetail = useCallback(async (id: string) => {
    try {
      const detail = await apiClient.getTicket(id);
      setSelectedTicket(detail.ticket);
      setComments(detail.comments);
    } catch (err) {
      notify("danger", err instanceof Error ? err.message : "Failed to load ticket detail");
    }
  }, [notify]);

  useEffect(() => {
    const token = getStoredToken();
    if (!token) {
      setAuthLoading(false);
      return;
    }
    apiClient
      .me()
      .then((res) => setUser(res.user))
      .catch(() => setStoredToken(null))
      .finally(() => setAuthLoading(false));
  }, []);

  useEffect(() => {
    if (user) {
      void loadWorkspaceData();
    }
  }, [user, loadWorkspaceData]);

  useEffect(() => {
    if (user && selectedTicketId) {
      void loadSelectedTicketDetail(selectedTicketId);
    }
  }, [user, selectedTicketId, loadSelectedTicketDetail]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthBusy(true);
    try {
      const res =
        authMode === "login"
          ? await apiClient.login({ email: authEmail, password: authPassword })
          : await apiClient.register({ email: authEmail, name: authName, password: authPassword });
      setStoredToken(res.token);
      setUser(res.user);
      notify("success", `Signed in as ${res.user.name} (${res.user.role})`);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setAuthBusy(false);
    }
  };

  const handleLogout = () => {
    setStoredToken(null);
    setUser(null);
    setTickets([]);
    setSelectedTicket(null);
    setSelectedTicketId(null);
    setActiveTab("tickets");
  };

  const handleCreateTicket = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiClient.createTicket({
        subject: newSubject,
        description: newDescription,
        priority: newPriority,
        category: newCategory
      });
      setCreateOpen(false);
      setNewSubject("");
      setNewDescription("");
      setSelectedTicketId(res.ticket.id);
      notify("success", `Created ticket ${res.ticket.ticketNumber}`);
      await loadWorkspaceData();
    } catch (err) {
      notify("danger", err instanceof Error ? err.message : "Could not create ticket");
    }
  };

  const handleTransitionStatus = async (ticketId: string, status: TicketStatus) => {
    try {
      const res = await apiClient.updateTicket(ticketId, { status });
      setSelectedTicket(res.ticket);
      notify("success", `Ticket ${res.ticket.ticketNumber} moved to ${status}`);
      await loadWorkspaceData();
      await loadSelectedTicketDetail(ticketId);
    } catch (err) {
      notify("danger", err instanceof Error ? err.message : "Status update failed");
    }
  };

  const handleUpdateTicketField = async (
    ticketId: string,
    patch: { priority?: TicketPriority; assigneeId?: string | null }
  ) => {
    try {
      const res = await apiClient.updateTicket(ticketId, patch);
      setSelectedTicket(res.ticket);
      notify("success", `Updated ${res.ticket.ticketNumber}`);
      await loadWorkspaceData();
      await loadSelectedTicketDetail(ticketId);
    } catch (err) {
      notify("danger", err instanceof Error ? err.message : "Update failed");
    }
  };

  const handleDeleteTicket = async (ticket: Ticket) => {
    try {
      await apiClient.deleteTicket(ticket.id);
      notify("info", `Deleted ${ticket.ticketNumber}`);
      setSelectedTicketId(null);
      setSelectedTicket(null);
      await loadWorkspaceData();
    } catch (err) {
      notify("danger", err instanceof Error ? err.message : "Delete failed");
    }
  };

  const handleAddComment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedTicket || !commentBody.trim()) return;
    try {
      await apiClient.addComment(selectedTicket.id, {
        body: commentBody.trim(),
        visibility: canEdit ? commentVisibility : "public"
      });
      setCommentBody("");
      notify("success", commentVisibility === "internal" ? "Internal note added" : "Public reply posted");
      await loadSelectedTicketDetail(selectedTicket.id);
      await loadWorkspaceData();
    } catch (err) {
      notify("danger", err instanceof Error ? err.message : "Failed to post comment");
    }
  };

  const handleEscalateTicket = async (ticket: Ticket) => {
    try {
      const res = await apiClient.escalateTicket(ticket.id, escalateReason);
      notify("success", `HMAC escalation dispatched (${res.delivery.deliveryId.slice(0, 8)}...)`);
      await loadSelectedTicketDetail(ticket.id);
      await loadWorkspaceData();
    } catch (err) {
      notify("danger", err instanceof Error ? err.message : "Escalation failed");
    }
  };

  const handleRunSlaScan = async () => {
    try {
      const res = await apiClient.runSlaScan();
      notify(
        res.escalatedCount > 0 ? "info" : "success",
        `SLA scan complete: ${res.escalatedCount} breached ticket(s) escalated`
      );
      await loadWorkspaceData();
    } catch (err) {
      notify("danger", err instanceof Error ? err.message : "SLA scan failed");
    }
  };

  const handleSavePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPolicy) return;
    try {
      await apiClient.updateSlaPolicy(editingPolicy.priority, {
        label: editingPolicy.label,
        firstResponseMinutes: editingPolicy.firstResponseMinutes,
        resolutionMinutes: editingPolicy.resolutionMinutes,
        escalationAfterMinutes: editingPolicy.escalationAfterMinutes
      });
      setEditingPolicy(null);
      notify("success", `Updated ${editingPolicy.priority.toUpperCase()} SLA targets`);
      await loadWorkspaceData();
    } catch (err) {
      notify("danger", err instanceof Error ? err.message : "Failed to update SLA policy");
    }
  };

  const handleRoleChange = async (userId: string, role: Role) => {
    try {
      await apiClient.updateUserRole(userId, role);
      notify("success", `Updated role to ${role}`);
      await loadWorkspaceData();
    } catch (err) {
      notify("danger", err instanceof Error ? err.message : "Failed to update role");
    }
  };

  const handleTestInboundWebhook = async (tamperSignature: boolean) => {
    const targetId = testerTicketId || selectedTicket?.id || tickets[0]?.id;
    if (!targetId) {
      notify("danger", "Select or create a ticket first");
      return;
    }
    const rawBody = JSON.stringify({
      event: testerEvent,
      ticketId: targetId,
      reason: testerReason,
      escalatedBy: user?.email ?? "inspector",
      bumpPriority: testerEvent === "ticket.priority_bump"
    });
    try {
      const signed = await apiClient.signWebhookPreview(rawBody);
      const signatureToSend = tamperSignature
        ? "sha256=0000000000000000000000000000000000000000000000000000000000000000"
        : signed.signature;

      const result = await apiClient.sendInboundWebhook({
        rawBody,
        signature: signatureToSend,
        timestamp: signed.timestamp,
        deliveryId: signed.deliveryId
      });
      setTesterResult({ status: result.status, body: result.data });
      if (result.status === 202) {
        notify("success", "Inbound HMAC webhook verified & accepted (202)");
        await loadWorkspaceData();
        if (selectedTicketId) await loadSelectedTicketDetail(selectedTicketId);
      } else {
        notify("info", `Rejected invalid signature as expected (HTTP ${result.status})`);
      }
    } catch (err) {
      notify("danger", err instanceof Error ? err.message : "Webhook test failed");
    }
  };

  const agents = useMemo(() => users.filter((u) => u.role === "admin" || u.role === "editor"), [users]);

  if (authLoading) {
    return (
      <div className="min-h-screen bg-gs-bg flex items-center justify-center">
        <div className="flex items-center gap-3 text-gs-subtle text-sm">
          <RefreshCw className="w-4 h-4 animate-spin text-gs-primary" />
          Initializing GS Support Desk...
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="min-h-screen bg-gs-bg flex flex-col justify-center items-center p-4 relative overflow-hidden">
        <div className="absolute top-4 right-4">
          <ThemeToggle theme={theme} onToggle={() => setTheme(theme === "dark" ? "light" : "dark")} />
        </div>

        <div className="w-full max-w-md space-y-6">
          <div className="text-center space-y-2">
            <div className="inline-flex items-center justify-center w-12 h-12 rounded-2xl bg-gs-primary/15 border border-gs-primary/30 text-gs-primary mx-auto">
              <Headset className="w-6 h-6" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-gs-text">GS Support Desk & SLA</h1>
            <p className="text-sm text-gs-subtle">
              Priority SLA tracking, internal triage notes, and HMAC-SHA256 escalation pipelines
            </p>
          </div>

          <Card className="p-6 space-y-5">
            <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-gs-muted border border-gs-border">
              <button
                type="button"
                onClick={() => {
                  setAuthMode("login");
                  setAuthError(null);
                }}
                className={`py-1.5 text-sm font-medium rounded-md transition ${
                  authMode === "login"
                    ? "bg-gs-surface text-gs-text shadow-sm"
                    : "text-gs-subtle hover:text-gs-text"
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
                className={`py-1.5 text-sm font-medium rounded-md transition ${
                  authMode === "register"
                    ? "bg-gs-surface text-gs-text shadow-sm"
                    : "text-gs-subtle hover:text-gs-text"
                }`}
              >
                Create Account
              </button>
            </div>

            {authError && (
              <div className="p-3 rounded-lg bg-gs-danger/10 border border-gs-danger/30 text-xs text-gs-danger">
                {authError}
              </div>
            )}

            <form onSubmit={handleAuthSubmit} className="space-y-4">
              {authMode === "register" && (
                <Input
                  label="Full Name"
                  placeholder="Alex Rivera"
                  value={authName}
                  onChange={(e) => setAuthName(e.target.value)}
                  required
                />
              )}
              <Input
                label="Work Email"
                type="email"
                placeholder="name@company.com"
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
                required
              />
              <Input
                label="Password"
                type="password"
                placeholder="Minimum 8 characters"
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
                required
              />
              <Button type="submit" className="w-full" size="lg" disabled={authBusy}>
                <KeyRound className="w-4 h-4" />
                {authBusy ? "Authenticating..." : authMode === "login" ? "Sign In to Desk" : "Register as Viewer"}
              </Button>
            </form>

            {authMode === "login" && (
              <div className="pt-4 border-t border-gs-border space-y-2.5">
                <p className="text-[11px] font-medium uppercase tracking-wider text-gs-subtle">
                  Quick-Fill Seeded RBAC Personas
                </p>
                <div className="grid grid-cols-3 gap-2">
                  {DEMO_ACCOUNTS.map((acc) => (
                    <button
                      key={acc.email}
                      type="button"
                      onClick={() => {
                        setAuthEmail(acc.email);
                        setAuthPassword(acc.pass);
                      }}
                      className="px-2 py-2 rounded-lg border border-gs-border bg-gs-muted hover:border-gs-primary/60 text-left transition"
                    >
                      <div className="text-xs font-semibold text-gs-text">{acc.label}</div>
                      <div className="text-[10px] text-gs-subtle truncate">{acc.role}</div>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gs-bg text-gs-text flex flex-col">
      {/* Toast Notification */}
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 max-w-sm">
          <div
            className={`px-4 py-3 rounded-xl border shadow-lg text-sm font-medium flex items-center gap-2.5 ${
              toast.tone === "success"
                ? "bg-gs-surface border-gs-success/40 text-gs-success"
                : toast.tone === "danger"
                  ? "bg-gs-surface border-gs-danger/40 text-gs-danger"
                  : "bg-gs-surface border-gs-primary/40 text-gs-primary"
            }`}
          >
            {toast.tone === "success" ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertOctagon className="w-4 h-4 shrink-0" />
            )}
            <span>{toast.text}</span>
          </div>
        </div>
      )}

      {/* Header */}
      <header className="sticky top-0 z-30 gs-glass border-b border-gs-border">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-gs-primary/15 border border-gs-primary/30 flex items-center justify-center text-gs-primary shrink-0">
              <Headset className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="font-bold text-sm sm:text-base tracking-tight truncate">
                  GS Support Desk
                </span>
                <Badge tone={summary.breached > 0 ? "danger" : "success"} className="hidden sm:inline-flex">
                  {summary.breached > 0 ? `${summary.breached} SLA Breached` : "SLA Healthy"}
                </Badge>
              </div>
              <p className="text-[11px] text-gs-subtle hidden md:block">
                Encore.ts · PostgreSQL / SQLite · HMAC-SHA256 Escalation Engine
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <RoleBadge role={user.role} />
            <div className="hidden md:flex flex-col items-end text-xs">
              <span className="font-medium text-gs-text">{user.name}</span>
              <span className="text-[11px] text-gs-subtle">{user.email}</span>
            </div>
            <ThemeToggle theme={theme} onToggle={() => setTheme(theme === "dark" ? "light" : "dark")} />
            <Button variant="ghost" size="sm" onClick={handleLogout} title="Sign out">
              <LogOut className="w-4 h-4" />
              <span className="hidden sm:inline">Logout</span>
            </Button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 space-y-6">
        {/* Top Action & Tabs Bar */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <Tabs
            active={activeTab}
            onChange={setActiveTab}
            tabs={[
              {
                id: "tickets",
                label: "Ticket Queue",
                icon: <MessageSquare className="w-4 h-4" />,
                badge: summary.total
              },
              {
                id: "sla",
                label: "SLA Policies",
                icon: <Sliders className="w-4 h-4" />,
                badge: policies.length
              },
              ...(canEdit
                ? [
                    {
                      id: "webhooks" as WorkspaceTab,
                      label: "Escalation & Webhooks",
                      icon: <Webhook className="w-4 h-4" />,
                      badge: webhookEvents.length
                    },
                    {
                      id: "audit" as WorkspaceTab,
                      label: "Audit & RBAC",
                      icon: <ShieldCheck className="w-4 h-4" />,
                      badge: auditLogs.length
                    }
                  ]
                : [])
            ]}
          />

          <div className="flex items-center gap-2">
            {canEdit && (
              <Button variant="secondary" size="sm" onClick={handleRunSlaScan}>
                <Activity className="w-4 h-4 text-gs-warning" />
                Run SLA Scan
              </Button>
            )}
            <Button size="sm" onClick={() => setCreateOpen(true)}>
              <Plus className="w-4 h-4" />
              New Ticket
            </Button>
          </div>
        </div>

        {/* TAB 1: TICKET QUEUE */}
        {activeTab === "tickets" && (
          <div className="space-y-5">
            {/* KPI Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              {[
                { label: "Total Tickets", value: summary.total, tone: "text-gs-text" },
                { label: "Open", value: summary.open, tone: "text-gs-primary" },
                { label: "Pending", value: summary.pending, tone: "text-gs-warning" },
                { label: "SLA Breached", value: summary.breached, tone: "text-gs-danger" },
                { label: "At Risk", value: summary.atRisk, tone: "text-gs-warning" },
                { label: "Resolved", value: summary.resolved, tone: "text-gs-success" }
              ].map((stat) => (
                <Card key={stat.label} className="p-3.5">
                  <div className="text-[11px] font-medium text-gs-subtle">{stat.label}</div>
                  <div className={`text-2xl font-bold mt-1 font-mono ${stat.tone}`}>{stat.value}</div>
                </Card>
              ))}
            </div>

            {/* Filter Toolbar */}
            <Card className="p-3.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="relative">
                  <Search className="w-4 h-4 text-gs-subtle absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="Search GS-#, subject, requester..."
                    className="w-full rounded-lg bg-gs-bg border border-gs-border pl-9 pr-3 py-2 text-sm text-gs-text placeholder:text-gs-subtle/70 focus:outline-none focus:ring-2 focus:ring-gs-primary/40"
                  />
                </div>
                <Select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                  <option value="all">All Statuses</option>
                  <option value="open">Open</option>
                  <option value="pending">Pending</option>
                  <option value="resolved">Resolved</option>
                  <option value="closed">Closed</option>
                </Select>
                <Select value={priorityFilter} onChange={(e) => setPriorityFilter(e.target.value)}>
                  <option value="all">All Priorities</option>
                  <option value="urgent">P1 · Urgent</option>
                  <option value="high">P2 · High</option>
                  <option value="normal">P3 · Normal</option>
                  <option value="low">P4 · Low</option>
                </Select>
                <Select value={slaFilter} onChange={(e) => setSlaFilter(e.target.value)}>
                  <option value="all">All SLA States</option>
                  <option value="breached">SLA Breached</option>
                  <option value="at_risk">SLA At Risk</option>
                  <option value="healthy">SLA Healthy</option>
                  <option value="met">SLA Met</option>
                </Select>
              </div>
            </Card>

            {/* Split Queue + Inspector */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
              {/* Ticket List */}
              <div className="lg:col-span-5 space-y-2.5">
                {tickets.length === 0 ? (
                  <Card className="p-8 text-center space-y-2">
                    <Filter className="w-6 h-6 text-gs-subtle mx-auto" />
                    <div className="text-sm font-medium text-gs-text">No matching tickets</div>
                    <p className="text-xs text-gs-subtle">Adjust filters or create a new support ticket.</p>
                  </Card>
                ) : (
                  tickets.map((t) => {
                    const isSelected = t.id === selectedTicketId;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        onClick={() => setSelectedTicketId(t.id)}
                        className={`w-full text-left p-4 rounded-xl border transition-all ${
                          isSelected
                            ? "bg-gs-surface border-gs-primary ring-1 ring-gs-primary/40 shadow-md"
                            : "bg-gs-surface border-gs-border hover:border-gs-primary/40"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 mb-1.5">
                          <span className="font-mono text-xs font-semibold text-gs-primary">{t.ticketNumber}</span>
                          <div className="flex items-center gap-1.5">
                            <PriorityBadge priority={t.priority} />
                            <StatusPill status={t.status} />
                          </div>
                        </div>
                        <h3 className="text-sm font-semibold text-gs-text line-clamp-1">{t.subject}</h3>
                        <p className="text-xs text-gs-subtle line-clamp-2 mt-1">{t.description}</p>
                        <div className="flex items-center justify-between gap-2 mt-3 pt-2.5 border-t border-gs-border/60">
                          <SlaTimerBadge
                            state={t.slaHealth.overallState}
                            remainingMinutes={t.slaHealth.remainingResolutionMinutes}
                          />
                          <span className="text-[11px] text-gs-subtle">{formatRelativeTime(t.updatedAt)}</span>
                        </div>
                      </button>
                    );
                  })
                )}
              </div>

              {/* Ticket Detail Inspector */}
              <div className="lg:col-span-7">
                {!selectedTicket ? (
                  <Card className="p-10 text-center space-y-2">
                    <FileText className="w-7 h-7 text-gs-subtle mx-auto" />
                    <p className="text-sm text-gs-subtle">Select a ticket from the queue to inspect SLA & notes</p>
                  </Card>
                ) : (
                  <Card className="p-5 sm:p-6 space-y-5">
                    {/* Top Metadata */}
                    <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-gs-border">
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-semibold px-2 py-0.5 rounded bg-gs-muted text-gs-primary border border-gs-border">
                            {selectedTicket.ticketNumber}
                          </span>
                          <StatusPill status={selectedTicket.status} />
                          <PriorityBadge priority={selectedTicket.priority} />
                          <Badge tone="neutral">{selectedTicket.category}</Badge>
                          {selectedTicket.escalationCount > 0 && (
                            <Badge tone="danger">
                              <Flame className="w-3 h-3" />
                              Escalated ×{selectedTicket.escalationCount}
                            </Badge>
                          )}
                        </div>
                        <h2 className="text-lg font-bold text-gs-text">{selectedTicket.subject}</h2>
                        <p className="text-xs text-gs-subtle">
                          Requester: <span className="text-gs-text">{selectedTicket.requesterEmail}</span> · Created{" "}
                          {formatRelativeTime(selectedTicket.createdAt)}
                        </p>
                      </div>

                      {isAdmin && (
                        <Button
                          variant="danger"
                          size="sm"
                          onClick={() => handleDeleteTicket(selectedTicket)}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          Delete
                        </Button>
                      )}
                    </div>

                    {/* Description */}
                    <div className="p-3.5 rounded-xl bg-gs-muted/60 border border-gs-border text-sm text-gs-text leading-relaxed">
                      {selectedTicket.description}
                    </div>

                    {/* SLA Targets & Countdown Grid */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="p-3.5 rounded-xl border border-gs-border bg-gs-bg/60 space-y-1">
                        <div className="flex items-center justify-between text-xs text-gs-subtle">
                          <span>First Response SLA</span>
                          <Badge
                            tone={
                              selectedTicket.slaHealth.firstResponseState === "breached"
                                ? "danger"
                                : selectedTicket.slaHealth.firstResponseState === "at_risk"
                                  ? "warning"
                                  : "success"
                            }
                          >
                            {selectedTicket.slaHealth.firstResponseState}
                          </Badge>
                        </div>
                        <div className="text-xs font-mono text-gs-text">
                          Due: {new Date(selectedTicket.firstResponseDueAt).toLocaleString()}
                        </div>
                        <div className="text-[11px] text-gs-subtle">
                          {selectedTicket.firstRespondedAt
                            ? `Responded ${formatRelativeTime(selectedTicket.firstRespondedAt)}`
                            : "Awaiting agent public reply"}
                        </div>
                      </div>

                      <div className="p-3.5 rounded-xl border border-gs-border bg-gs-bg/60 space-y-1">
                        <div className="flex items-center justify-between text-xs text-gs-subtle">
                          <span>Resolution SLA</span>
                          <SlaTimerBadge
                            state={selectedTicket.slaHealth.resolutionState}
                            remainingMinutes={selectedTicket.slaHealth.remainingResolutionMinutes}
                          />
                        </div>
                        <div className="text-xs font-mono text-gs-text">
                          Due: {new Date(selectedTicket.resolutionDueAt).toLocaleString()}
                        </div>
                        <div className="text-[11px] text-gs-subtle">
                          {selectedTicket.resolvedAt
                            ? `Resolved ${formatRelativeTime(selectedTicket.resolvedAt)}`
                            : "Active SLA countdown"}
                        </div>
                      </div>
                    </div>

                    {/* Triage Controls (Editor / Admin) */}
                    <div className="p-4 rounded-xl border border-gs-border bg-gs-muted/40 space-y-4">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold uppercase tracking-wider text-gs-subtle">
                          Workflow & Triage Controls
                        </span>
                        {!canEdit && (
                          <span className="inline-flex items-center gap-1 text-[11px] text-gs-subtle">
                            <Lock className="w-3 h-3" /> Viewer mode (read-only triage)
                          </span>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <Select
                          label="Priority (Recalculates SLA)"
                          value={selectedTicket.priority}
                          disabled={!canEdit}
                          onChange={(e) =>
                            handleUpdateTicketField(selectedTicket.id, {
                              priority: e.target.value as TicketPriority
                            })
                          }
                        >
                          <option value="urgent">P1 · Urgent</option>
                          <option value="high">P2 · High</option>
                          <option value="normal">P3 · Normal</option>
                          <option value="low">P4 · Low</option>
                        </Select>

                        <Select
                          label="Assigned Support Agent"
                          value={selectedTicket.assigneeId ?? ""}
                          disabled={!canEdit}
                          onChange={(e) =>
                            handleUpdateTicketField(selectedTicket.id, {
                              assigneeId: e.target.value || null
                            })
                          }
                        >
                          <option value="">Unassigned</option>
                          {agents.map((ag) => (
                            <option key={ag.id} value={ag.id}>
                              {ag.name} ({ag.role})
                            </option>
                          ))}
                        </Select>
                      </div>

                      {canEdit && (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-xs text-gs-subtle mr-1">Transition to:</span>
                            {STATUS_TRANSITIONS[selectedTicket.status].map((next) => (
                              <Button
                                key={next}
                                variant="secondary"
                                size="sm"
                                onClick={() => handleTransitionStatus(selectedTicket.id, next)}
                              >
                                {next.charAt(0).toUpperCase() + next.slice(1)}
                              </Button>
                            ))}
                          </div>
                          <Button
                            variant="danger"
                            size="sm"
                            onClick={() => handleEscalateTicket(selectedTicket)}
                          >
                            <Zap className="w-3.5 h-3.5" />
                            Escalate (HMAC)
                          </Button>
                        </div>
                      )}
                    </div>

                    {/* Comments Thread (Public vs Internal) */}
                    <div className="space-y-3 pt-2 border-t border-gs-border">
                      <div className="flex items-center justify-between">
                        <h3 className="text-sm font-semibold text-gs-text">
                          Activity & Notes ({comments.length})
                        </h3>
                        {!canEdit && (
                          <span className="text-[11px] text-gs-subtle inline-flex items-center gap-1">
                            <EyeOff className="w-3 h-3" /> Internal agent notes hidden
                          </span>
                        )}
                      </div>

                      <div className="space-y-2.5 max-h-72 overflow-y-auto pr-1">
                        {comments.length === 0 ? (
                          <p className="text-xs text-gs-subtle py-3">No comments yet.</p>
                        ) : (
                          comments.map((c) => (
                            <div
                              key={c.id}
                              className={`p-3 rounded-xl border text-sm ${
                                c.visibility === "internal"
                                  ? "bg-gs-warning/10 border-gs-warning/35"
                                  : "bg-gs-bg border-gs-border"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-2 mb-1">
                                <div className="flex items-center gap-2">
                                  <span className="text-xs font-semibold text-gs-text">{c.authorName}</span>
                                  <Badge tone={c.visibility === "internal" ? "warning" : "primary"}>
                                    {c.visibility === "internal" ? (
                                      <>
                                        <Lock className="w-2.5 h-2.5" /> Internal Note
                                      </>
                                    ) : (
                                      <>
                                        <Eye className="w-2.5 h-2.5" /> Public Reply
                                      </>
                                    )}
                                  </Badge>
                                </div>
                                <span className="text-[11px] text-gs-subtle">{formatRelativeTime(c.createdAt)}</span>
                              </div>
                              <p className="text-xs sm:text-sm text-gs-text whitespace-pre-wrap">{c.body}</p>
                            </div>
                          ))
                        )}
                      </div>

                      <form onSubmit={handleAddComment} className="space-y-2.5 pt-2">
                        {canEdit && (
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => setCommentVisibility("public")}
                              className={`px-3 py-1 rounded-lg text-xs font-medium border transition ${
                                commentVisibility === "public"
                                  ? "bg-gs-primary/15 border-gs-primary/40 text-gs-primary"
                                  : "bg-gs-muted border-gs-border text-gs-subtle"
                              }`}
                            >
                              Public Reply
                            </button>
                            <button
                              type="button"
                              onClick={() => setCommentVisibility("internal")}
                              className={`px-3 py-1 rounded-lg text-xs font-medium border transition ${
                                commentVisibility === "internal"
                                  ? "bg-gs-warning/15 border-gs-warning/40 text-gs-warning"
                                  : "bg-gs-muted border-gs-border text-gs-subtle"
                              }`}
                            >
                              Internal Note (Agents Only)
                            </button>
                          </div>
                        )}
                        <div className="flex gap-2">
                          <input
                            type="text"
                            value={commentBody}
                            onChange={(e) => setCommentBody(e.target.value)}
                            placeholder={
                              canEdit && commentVisibility === "internal"
                                ? "Write an internal triage note (hidden from viewers)..."
                                : "Write a public reply..."
                            }
                            className="flex-1 rounded-lg bg-gs-bg border border-gs-border px-3 py-2 text-sm text-gs-text placeholder:text-gs-subtle/70 focus:outline-none focus:ring-2 focus:ring-gs-primary/40"
                            required
                          />
                          <Button type="submit" size="md">
                            <Send className="w-4 h-4" />
                            Send
                          </Button>
                        </div>
                      </form>
                    </div>
                  </Card>
                )}
              </div>
            </div>
          </div>
        )}

        {/* TAB 2: SLA POLICIES */}
        {activeTab === "sla" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-lg font-bold text-gs-text">SLA Priority Targets</h2>
                <p className="text-xs text-gs-subtle">
                  Configured response, resolution, and escalation thresholds by ticket priority.
                </p>
              </div>
              {!isAdmin && (
                <Badge tone="neutral">
                  <Lock className="w-3 h-3" /> Only Admins can modify SLA policies
                </Badge>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
              {policies.map((p) => (
                <Card key={p.priority} className="p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <PriorityBadge priority={p.priority} />
                    {isAdmin && (
                      <Button variant="ghost" size="sm" onClick={() => setEditingPolicy({ ...p })}>
                        Edit
                      </Button>
                    )}
                  </div>
                  <div>
                    <h3 className="font-semibold text-gs-text">{p.label}</h3>
                    <p className="text-[11px] text-gs-subtle">Updated {formatRelativeTime(p.updatedAt)}</p>
                  </div>
                  <div className="space-y-2 text-xs pt-2 border-t border-gs-border">
                    <div className="flex justify-between">
                      <span className="text-gs-subtle">First Response</span>
                      <span className="font-mono font-semibold text-gs-text">{p.firstResponseMinutes} min</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-gs-subtle">Resolution Target</span>
                      <span className="font-mono font-semibold text-gs-text">{p.resolutionMinutes} min</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-gs-subtle">Auto Escalation</span>
                      <span className="font-mono font-semibold text-gs-warning">{p.escalationAfterMinutes} min</span>
                    </div>
                  </div>
                </Card>
              ))}
            </div>
          </div>
        )}

        {/* TAB 3: ESCALATION & WEBHOOKS */}
        {activeTab === "webhooks" && canEdit && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <Card className="lg:col-span-5 p-5 space-y-4">
              <div className="flex items-center gap-2">
                <Webhook className="w-5 h-5 text-gs-primary" />
                <div>
                  <h3 className="text-base font-semibold text-gs-text">HMAC-SHA256 Webhook Inspector</h3>
                  <p className="text-xs text-gs-subtle">
                    Test signed inbound escalation delivery (202) vs tampered signature rejection (401).
                  </p>
                </div>
              </div>

              <div className="space-y-3">
                <Select
                  label="Event Type"
                  value={testerEvent}
                  onChange={(e) => setTesterEvent(e.target.value as typeof testerEvent)}
                >
                  <option value="sla.escalate">sla.escalate</option>
                  <option value="ticket.priority_bump">ticket.priority_bump</option>
                  <option value="sla.breach_ack">sla.breach_ack</option>
                </Select>

                <Select
                  label="Target Ticket"
                  value={testerTicketId}
                  onChange={(e) => setTesterTicketId(e.target.value)}
                >
                  {tickets.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.ticketNumber} — {t.subject.slice(0, 42)}
                    </option>
                  ))}
                </Select>

                <Input
                  label="Escalation Reason"
                  value={testerReason}
                  onChange={(e) => setTesterReason(e.target.value)}
                />

                <div className="flex flex-wrap gap-2 pt-1">
                  <Button size="sm" onClick={() => handleTestInboundWebhook(false)}>
                    <ShieldCheck className="w-4 h-4" />
                    Send Valid HMAC (202)
                  </Button>
                  <Button variant="danger" size="sm" onClick={() => handleTestInboundWebhook(true)}>
                    <ShieldAlert className="w-4 h-4" />
                    Send Tampered Sig (401)
                  </Button>
                </div>
              </div>

              {testerResult && (
                <div className="p-3 rounded-xl bg-gs-bg border border-gs-border space-y-1.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="text-gs-subtle">Response Status</span>
                    <Badge tone={testerResult.status === 202 ? "success" : "danger"}>
                      HTTP {testerResult.status}
                    </Badge>
                  </div>
                  <pre className="text-[11px] font-mono text-gs-text overflow-x-auto">
                    {JSON.stringify(testerResult.body, null, 2)}
                  </pre>
                </div>
              )}
            </Card>

            <Card className="lg:col-span-7 p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-semibold text-gs-text">Webhook Delivery Log</h3>
                <Button variant="ghost" size="sm" onClick={() => void loadWorkspaceData()}>
                  <RefreshCw className="w-3.5 h-3.5" />
                  Refresh
                </Button>
              </div>
              <div className="space-y-2.5 max-h-[460px] overflow-y-auto pr-1">
                {webhookEvents.length === 0 ? (
                  <p className="text-xs text-gs-subtle py-4">No webhook events recorded yet.</p>
                ) : (
                  webhookEvents.map((ev) => (
                    <div key={ev.id} className="p-3.5 rounded-xl bg-gs-bg border border-gs-border space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Badge tone={ev.direction === "outbound" ? "accent" : "primary"}>
                            {ev.direction}
                          </Badge>
                          <span className="font-mono text-xs font-semibold text-gs-text">{ev.eventType}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <Badge tone={ev.verified ? "success" : "danger"}>HTTP {ev.statusCode}</Badge>
                          <span className="text-[11px] text-gs-subtle">{formatRelativeTime(ev.createdAt)}</span>
                        </div>
                      </div>
                      <div className="text-[11px] font-mono text-gs-subtle truncate">
                        Sig: {ev.signature}
                      </div>
                      <div className="text-[11px] font-mono text-gs-text/80 truncate">{ev.payloadJson}</div>
                    </div>
                  ))
                )}
              </div>
            </Card>
          </div>
        )}

        {/* TAB 4: AUDIT & RBAC */}
        {activeTab === "audit" && canEdit && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
            <Card className="lg:col-span-5 p-5 space-y-4">
              <div className="flex items-center gap-2">
                <UserCheck className="w-5 h-5 text-gs-primary" />
                <div>
                  <h3 className="text-base font-semibold text-gs-text">RBAC Directory</h3>
                  <p className="text-xs text-gs-subtle">
                    Admins can promote/demote workspace roles. Changes take effect immediately.
                  </p>
                </div>
              </div>
              <div className="space-y-2.5">
                {users.map((u) => (
                  <div
                    key={u.id}
                    className="p-3 rounded-xl bg-gs-bg border border-gs-border flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-medium text-gs-text truncate">{u.name}</div>
                      <div className="text-xs text-gs-subtle truncate">{u.email}</div>
                    </div>
                    {isAdmin ? (
                      <select
                        value={u.role}
                        onChange={(e) => handleRoleChange(u.id, e.target.value as Role)}
                        className="rounded-lg bg-gs-surface border border-gs-border px-2.5 py-1.5 text-xs font-medium text-gs-text"
                      >
                        <option value="admin">admin</option>
                        <option value="editor">editor</option>
                        <option value="viewer">viewer</option>
                      </select>
                    ) : (
                      <RoleBadge role={u.role} />
                    )}
                  </div>
                ))}
              </div>
            </Card>

            <Card className="lg:col-span-7 p-5 space-y-4">
              <h3 className="text-base font-semibold text-gs-text">Security & SLA Audit Stream</h3>
              <div className="space-y-2 max-h-[460px] overflow-y-auto pr-1">
                {auditLogs.map((log) => (
                  <div key={log.id} className="p-3 rounded-xl bg-gs-bg border border-gs-border text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-gs-primary">{log.action}</span>
                      <span className="text-gs-subtle">{formatRelativeTime(log.createdAt)}</span>
                    </div>
                    <div className="text-gs-subtle">
                      Actor: <span className="text-gs-text">{log.actorEmail || "system/webhook"}</span> (
                      {log.actorRole || "hmac"}) · Resource: {log.resourceType}/{log.resourceId || "-"}
                    </div>
                    <div className="font-mono text-[11px] text-gs-subtle truncate">{log.detailsJson}</div>
                  </div>
                ))}
              </div>
            </Card>
          </div>
        )}
      </main>

      {/* Create Ticket Modal */}
      <Modal open={createOpen} title="Create Support Ticket" onClose={() => setCreateOpen(false)}>
        <form onSubmit={handleCreateTicket} className="space-y-4">
          <Input
            label="Subject"
            placeholder="Brief summary of the incident or request"
            value={newSubject}
            onChange={(e) => setNewSubject(e.target.value)}
            required
            minLength={4}
          />
          <div className="grid grid-cols-2 gap-3">
            <Select
              label="SLA Priority"
              value={newPriority}
              onChange={(e) => setNewPriority(e.target.value as TicketPriority)}
            >
              <option value="urgent">P1 · Urgent (15m / 4h)</option>
              <option value="high">P2 · High (1h / 8h)</option>
              <option value="normal">P3 · Normal (4h / 24h)</option>
              <option value="low">P4 · Low (8h / 72h)</option>
            </Select>
            <Select label="Category" value={newCategory} onChange={(e) => setNewCategory(e.target.value)}>
              <option value="infrastructure">Infrastructure</option>
              <option value="authentication">Authentication</option>
              <option value="webhooks">Webhooks</option>
              <option value="storage">Storage</option>
              <option value="billing">Billing</option>
              <option value="general">General</option>
            </Select>
          </div>
          <Textarea
            label="Description"
            rows={4}
            placeholder="Include impact scope, reproduction steps, and error logs..."
            value={newDescription}
            onChange={(e) => setNewDescription(e.target.value)}
            required
            minLength={10}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">Create Ticket</Button>
          </div>
        </form>
      </Modal>

      {/* Edit SLA Policy Modal */}
      <Modal
        open={Boolean(editingPolicy)}
        title={`Edit SLA Targets — ${editingPolicy?.priority.toUpperCase() ?? ""}`}
        onClose={() => setEditingPolicy(null)}
      >
        {editingPolicy && (
          <form onSubmit={handleSavePolicy} className="space-y-4">
            <Input
              label="Display Label"
              value={editingPolicy.label}
              onChange={(e) => setEditingPolicy({ ...editingPolicy, label: e.target.value })}
              required
            />
            <Input
              label="First Response Target (minutes)"
              type="number"
              min={1}
              value={editingPolicy.firstResponseMinutes}
              onChange={(e) =>
                setEditingPolicy({ ...editingPolicy, firstResponseMinutes: Number(e.target.value) })
              }
              required
            />
            <Input
              label="Resolution Target (minutes)"
              type="number"
              min={5}
              value={editingPolicy.resolutionMinutes}
              onChange={(e) =>
                setEditingPolicy({ ...editingPolicy, resolutionMinutes: Number(e.target.value) })
              }
              required
            />
            <Input
              label="Auto-Escalation Threshold (minutes)"
              type="number"
              min={1}
              value={editingPolicy.escalationAfterMinutes}
              onChange={(e) =>
                setEditingPolicy({ ...editingPolicy, escalationAfterMinutes: Number(e.target.value) })
              }
              required
            />
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="ghost" onClick={() => setEditingPolicy(null)}>
                Cancel
              </Button>
              <Button type="submit">Save SLA Policy</Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
