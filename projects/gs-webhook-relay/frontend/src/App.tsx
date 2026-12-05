import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Copy,
  Eye,
  Filter,
  KeyRound,
  Lock,
  LogOut,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  Users,
  Webhook,
  Zap
} from "lucide-react";
import {
  apiClient,
  getStoredToken,
  setStoredToken,
  type AuditLog,
  type DeliveryAttempt,
  type EventRecord,
  type GatewayMetrics,
  type InboundWebhook,
  type Role,
  type Subscription,
  type User
} from "./lib/api";
import { Badge, Button, Card, Input, Modal, StatCard, Tabs, Textarea, ThemeToggle } from "./components/ui";

type TabId = "overview" | "subscriptions" | "publish" | "deliveries" | "inbound";

const EVENT_PRESETS: Record<string, { eventType: string; source: string; payload: Record<string, unknown> }> = {
  "order.created": {
    eventType: "order.created",
    source: "gs.commerce",
    payload: { orderId: "ORD-2026-881", customerEmail: "buyer@acme.io", totalCents: 24900, currency: "USD" }
  },
  "payment.failed": {
    eventType: "payment.failed",
    source: "gs.billing",
    payload: { paymentId: "PAY-7731", invoiceId: "INV-9902", reason: "card_declined", amountCents: 4900 }
  },
  "invoice.paid": {
    eventType: "invoice.paid",
    source: "gs.billing",
    payload: { invoiceId: "INV-9903", plan: "enterprise", amountCents: 199000, currency: "USD" }
  },
  "user.upgraded": {
    eventType: "user.upgraded",
    source: "gs.identity",
    payload: { userId: "usr_481", previousTier: "pro", newTier: "scale" }
  }
};

function roleTone(role: Role): "danger" | "primary" | "neutral" {
  if (role === "admin") return "danger";
  if (role === "editor") return "primary";
  return "neutral";
}

function statusTone(status: DeliveryAttempt["status"]): "success" | "danger" | "warning" | "neutral" {
  if (status === "delivered") return "success";
  if (status === "dead_letter") return "danger";
  if (status === "failed") return "warning";
  return "neutral";
}

export default function App() {
  const [dark, setDark] = useState(true);
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [authEmail, setAuthEmail] = useState("");
  const [authName, setAuthName] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [submittingAuth, setSubmittingAuth] = useState(false);

  const [activeTab, setActiveTab] = useState<TabId>("overview");
  const [banner, setBanner] = useState<{ tone: "success" | "error"; text: string } | null>(null);

  const [metrics, setMetrics] = useState<GatewayMetrics | null>(null);
  const [subscriptions, setSubscriptions] = useState<Subscription[]>([]);
  const [events, setEvents] = useState<EventRecord[]>([]);
  const [deliveries, setDeliveries] = useState<DeliveryAttempt[]>([]);
  const [inboundLogs, setInboundLogs] = useState<InboundWebhook[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [usersList, setUsersList] = useState<User[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  // Filters
  const [subFilter, setSubFilter] = useState<"all" | "active" | "paused">("all");
  const [deliveryStatusFilter, setDeliveryStatusFilter] = useState<string>("all");
  const [deliverySearch, setDeliverySearch] = useState("");

  // Create / Edit Subscription Modal
  const [subModalOpen, setSubModalOpen] = useState(false);
  const [editingSub, setEditingSub] = useState<Subscription | null>(null);
  const [subName, setSubName] = useState("");
  const [subUrl, setSubUrl] = useState("");
  const [subPatterns, setSubPatterns] = useState("order.*, invoice.paid");
  const [subDesc, setSubDesc] = useState("");
  const [subRetries, setSubRetries] = useState(3);
  const [subActive, setSubActive] = useState(true);

  // Revealed Secret Modal
  const [revealedSecret, setRevealedSecret] = useState<{ name: string; secret: string } | null>(null);

  // Delivery Inspector Modal
  const [inspectedDelivery, setInspectedDelivery] = useState<DeliveryAttempt | null>(null);

  // Event Publisher State
  const [pubEventType, setPubEventType] = useState("order.created");
  const [pubSource, setPubSource] = useState("gs.commerce");
  const [pubIdempotency, setPubIdempotency] = useState("");
  const [pubPayloadText, setPubPayloadText] = useState(
    JSON.stringify(EVENT_PRESETS["order.created"].payload, null, 2)
  );
  const [publishing, setPublishing] = useState(false);
  const [lastPublishResult, setLastPublishResult] = useState<{
    eventId: string;
    matchedSubscriptions: number;
    deliveries: DeliveryAttempt[];
  } | null>(null);

  // Inbound Simulator State
  const [simEventType, setSimEventType] = useState("stripe.invoice.paid");
  const [simSource, setSimSource] = useState("stripe-webhook");
  const [simPayload, setSimPayload] = useState(
    JSON.stringify({ invoiceId: "INV-2026-42", amountCents: 12900, status: "paid" }, null, 2)
  );
  const [simResult, setSimResult] = useState<{ status: number; verified: boolean; reason: string } | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  const notify = useCallback((tone: "success" | "error", text: string) => {
    setBanner({ tone, text });
  }, []);

  const loadWorkspaceData = useCallback(
    async (currentUser: User) => {
      setRefreshing(true);
      try {
        const [m, subsRes, evtRes, dlvRes, inbRes, audRes] = await Promise.all([
          apiClient.metrics(),
          apiClient.listSubscriptions(),
          apiClient.listEvents(),
          apiClient.listDeliveries(),
          apiClient.listInbound(),
          apiClient.listAuditLogs()
        ]);
        setMetrics(m);
        setSubscriptions(subsRes.subscriptions);
        setEvents(evtRes.events);
        setDeliveries(dlvRes.deliveries);
        setInboundLogs(inbRes.inbound);
        setAuditLogs(audRes.auditLogs);

        if (currentUser.role === "admin") {
          const usrRes = await apiClient.listUsers();
          setUsersList(usrRes.users);
        }
      } catch (err) {
        notify("error", err instanceof Error ? err.message : "Failed to load gateway data");
      } finally {
        setRefreshing(false);
      }
    },
    [notify]
  );

  useEffect(() => {
    const token = getStoredToken();
    if (!token) {
      setAuthLoading(false);
      return;
    }
    apiClient
      .me()
      .then((res) => {
        setUser(res.user);
        return loadWorkspaceData(res.user);
      })
      .catch(() => {
        setStoredToken(null);
      })
      .finally(() => setAuthLoading(false));
  }, [loadWorkspaceData]);

  const canEdit = user?.role === "admin" || user?.role === "editor";
  const isAdmin = user?.role === "admin";

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setSubmittingAuth(true);
    try {
      const res =
        authMode === "login"
          ? await apiClient.login(authEmail, authPassword)
          : await apiClient.register(authName, authEmail, authPassword);
      setStoredToken(res.token);
      setUser(res.user);
      await loadWorkspaceData(res.user);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setSubmittingAuth(false);
    }
  };

  const handleQuickDemoLogin = async (email: string, password: string) => {
    setAuthError(null);
    setSubmittingAuth(true);
    try {
      const res = await apiClient.login(email, password);
      setStoredToken(res.token);
      setUser(res.user);
      await loadWorkspaceData(res.user);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Demo login failed");
    } finally {
      setSubmittingAuth(false);
    }
  };

  const handleLogout = () => {
    setStoredToken(null);
    setUser(null);
    setSubscriptions([]);
    setDeliveries([]);
    setEvents([]);
  };

  const openCreateSubModal = () => {
    setEditingSub(null);
    setSubName("");
    setSubUrl(`${window.location.origin}/api/webhooks/sandbox-sink`);
    setSubPatterns("order.*, payment.*");
    setSubDesc("");
    setSubRetries(3);
    setSubActive(true);
    setSubModalOpen(true);
  };

  const openEditSubModal = (sub: Subscription) => {
    setEditingSub(sub);
    setSubName(sub.name);
    setSubUrl(sub.targetUrl);
    setSubPatterns(sub.eventPatterns.join(", "));
    setSubDesc(sub.description);
    setSubRetries(sub.maxRetries);
    setSubActive(sub.active);
    setSubModalOpen(true);
  };

  const handleSaveSubscription = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    const patterns = subPatterns
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    try {
      if (editingSub) {
        await apiClient.updateSubscription(editingSub.id, {
          name: subName,
          targetUrl: subUrl,
          description: subDesc,
          eventPatterns: patterns,
          maxRetries: Number(subRetries),
          active: subActive
        });
        notify("success", `Updated subscription "${subName}"`);
      } else {
        const res = await apiClient.createSubscription({
          name: subName,
          targetUrl: subUrl,
          description: subDesc,
          eventPatterns: patterns,
          maxRetries: Number(subRetries),
          active: subActive
        });
        setRevealedSecret({ name: res.subscription.name, secret: res.signingSecret });
        notify("success", `Created subscription "${res.subscription.name}"`);
      }
      setSubModalOpen(false);
      await loadWorkspaceData(user);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Failed to save subscription");
    }
  };

  const handleToggleSubActive = async (sub: Subscription) => {
    if (!user) return;
    try {
      await apiClient.updateSubscription(sub.id, { active: !sub.active });
      notify("success", `${sub.name} ${sub.active ? "paused" : "activated"}`);
      await loadWorkspaceData(user);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Failed to toggle subscription");
    }
  };

  const handleRotateSecret = async (sub: Subscription) => {
    if (!user) return;
    try {
      const res = await apiClient.rotateSecret(sub.id);
      setRevealedSecret({ name: res.subscription.name, secret: res.signingSecret });
      notify("success", `Rotated HMAC signing secret for "${sub.name}"`);
      await loadWorkspaceData(user);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Failed to rotate secret");
    }
  };

  const handleDeleteSub = async (sub: Subscription) => {
    if (!user) return;
    try {
      await apiClient.deleteSubscription(sub.id);
      notify("success", `Deleted subscription "${sub.name}"`);
      await loadWorkspaceData(user);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Failed to delete subscription");
    }
  };

  const handlePublishEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    let parsedPayload: Record<string, unknown>;
    try {
      parsedPayload = JSON.parse(pubPayloadText) as Record<string, unknown>;
    } catch {
      notify("error", "Payload must be valid JSON");
      return;
    }

    setPublishing(true);
    try {
      const res = await apiClient.publishEvent({
        eventType: pubEventType,
        source: pubSource,
        idempotencyKey: pubIdempotency.trim() || undefined,
        payload: parsedPayload
      });
      setLastPublishResult({
        eventId: res.eventId,
        matchedSubscriptions: res.matchedSubscriptions,
        deliveries: res.deliveries
      });
      notify(
        "success",
        `Published ${res.eventType} (${res.eventId}) → ${res.matchedSubscriptions} matched target(s)`
      );
      await loadWorkspaceData(user);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Failed to publish event");
    } finally {
      setPublishing(false);
    }
  };

  const handleRetryDelivery = async (deliveryId: string) => {
    if (!user) return;
    try {
      const res = await apiClient.retryDelivery(deliveryId);
      notify(
        res.delivery.status === "delivered" ? "success" : "error",
        `Retry ${res.delivery.id}: ${res.delivery.status.toUpperCase()} (HTTP ${res.delivery.responseStatus ?? "ERR"})`
      );
      await loadWorkspaceData(user);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Retry failed");
    }
  };

  const handleRetryAllDlq = async () => {
    if (!user) return;
    try {
      const res = await apiClient.retryAllDlq();
      notify("success", `Retried ${res.retriedCount} DLQ deliveries`);
      await loadWorkspaceData(user);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Batch retry failed");
    }
  };

  const handleSimulateInbound = async (tamperSignature: boolean) => {
    if (!user) return;
    let parsedPayload: Record<string, unknown>;
    try {
      parsedPayload = JSON.parse(simPayload) as Record<string, unknown>;
    } catch {
      notify("error", "Inbound simulator payload must be valid JSON");
      return;
    }

    try {
      const res = await apiClient.simulateInbound({
        eventType: simEventType,
        source: simSource,
        payload: parsedPayload,
        tamperSignature
      });
      setSimResult({
        status: res.status,
        verified: res.data.verified,
        reason: res.data.reason
      });
      notify(
        res.data.verified ? "success" : "error",
        `Inbound check returned HTTP ${res.status}: ${res.data.reason}`
      );
      await loadWorkspaceData(user);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Simulation failed");
    }
  };

  const handleRoleChange = async (userId: string, role: Role) => {
    if (!user) return;
    try {
      await apiClient.updateUserRole(userId, role);
      notify("success", `Updated user role to ${role}`);
      await loadWorkspaceData(user);
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Failed to update user role");
    }
  };

  const filteredSubs = useMemo(() => {
    return subscriptions.filter((s) => {
      if (subFilter === "active") return s.active;
      if (subFilter === "paused") return !s.active;
      return true;
    });
  }, [subscriptions, subFilter]);

  const filteredDeliveries = useMemo(() => {
    return deliveries.filter((d) => {
      if (deliveryStatusFilter !== "all" && d.status !== deliveryStatusFilter) return false;
      if (
        deliverySearch.trim() &&
        !d.eventType.toLowerCase().includes(deliverySearch.toLowerCase()) &&
        !d.targetUrl.toLowerCase().includes(deliverySearch.toLowerCase())
      ) {
        return false;
      }
      return true;
    });
  }, [deliveries, deliveryStatusFilter, deliverySearch]);

  const dlqCount = useMemo(
    () => deliveries.filter((d) => d.status === "dead_letter" || d.status === "failed").length,
    [deliveries]
  );

  if (authLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gs-bg text-gs-subtle">
        <div className="flex items-center gap-3 text-sm font-medium">
          <RefreshCw className="h-4 w-4 animate-spin text-gs-primary" />
          Initializing GS Event Bus &amp; Webhook Gateway...
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex min-h-screen flex-col items-center justify-center bg-gs-bg px-4 py-10">
        <div className="absolute right-5 top-5">
          <ThemeToggle dark={dark} onToggle={() => setDark((d) => !d)} />
        </div>

        <div className="w-full max-w-md space-y-6">
          <div className="text-center">
            <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-gs-primary/15 text-gs-primary ring-1 ring-gs-primary/30">
              <Webhook className="h-6 w-6" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-gs-text">
              GS Event Bus &amp; Webhook Gateway
            </h1>
            <p className="mt-1 text-sm text-gs-subtle">
              HMAC-SHA256 signed event fan-out, delivery ledger, and DLQ recovery console.
            </p>
          </div>

          <Card className="p-6">
            <div className="mb-5 grid grid-cols-2 gap-1 rounded-lg bg-gs-muted p-1">
              <button
                type="button"
                onClick={() => {
                  setAuthMode("login");
                  setAuthError(null);
                }}
                className={`rounded-md py-1.5 text-xs font-semibold transition ${
                  authMode === "login" ? "bg-gs-surface text-gs-text shadow-sm" : "text-gs-subtle"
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
                className={`rounded-md py-1.5 text-xs font-semibold transition ${
                  authMode === "register" ? "bg-gs-surface text-gs-text shadow-sm" : "text-gs-subtle"
                }`}
              >
                Register Account
              </button>
            </div>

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
                label="Email Address"
                type="email"
                placeholder="operator@guidesoft.dev"
                value={authEmail}
                onChange={(e) => setAuthEmail(e.target.value)}
                required
              />
              <Input
                label="Password"
                type="password"
                placeholder="••••••••"
                value={authPassword}
                onChange={(e) => setAuthPassword(e.target.value)}
                required
              />

              {authError && (
                <div className="rounded-lg border border-gs-danger/40 bg-gs-danger/10 px-3 py-2 text-xs text-gs-danger">
                  {authError}
                </div>
              )}

              <Button type="submit" className="w-full" disabled={submittingAuth}>
                <Lock className="h-4 w-4" />
                {submittingAuth
                  ? "Authenticating..."
                  : authMode === "login"
                    ? "Sign In to Gateway"
                    : "Create Viewer Account"}
              </Button>
            </form>

            <div className="mt-6 border-t border-gs-border pt-4">
              <p className="mb-2.5 text-[11px] font-semibold uppercase tracking-wider text-gs-subtle">
                Quick RBAC Demo Access
              </p>
              <div className="grid grid-cols-3 gap-2">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={submittingAuth}
                  onClick={() => handleQuickDemoLogin("admin@guidesoft.dev", "Admin!234")}
                >
                  Admin
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={submittingAuth}
                  onClick={() => handleQuickDemoLogin("editor@guidesoft.dev", "Editor!234")}
                >
                  Editor
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={submittingAuth}
                  onClick={() => handleQuickDemoLogin("viewer@guidesoft.dev", "Viewer!234")}
                >
                  Viewer
                </Button>
              </div>
            </div>
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gs-bg text-gs-text">
      {/* Top Navbar */}
      <header className="gs-glass sticky top-0 z-30 border-b border-gs-border">
        <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gs-primary/15 text-gs-primary ring-1 ring-gs-primary/30">
              <Webhook className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold tracking-tight sm:text-base">
                  GS Event Bus &amp; Webhook Gateway
                </span>
                <Badge tone="success" className="hidden sm:inline-flex">
                  <span className="h-1.5 w-1.5 rounded-full bg-gs-success" />
                  Live Relay
                </Badge>
              </div>
              <p className="text-[11px] text-gs-subtle">
                HMAC-SHA256 Signing • Delivery Ledger • DLQ Recovery
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <div className="hidden items-center gap-2 rounded-lg border border-gs-border bg-gs-surface px-3 py-1.5 sm:flex">
              <span className="text-xs font-medium text-gs-text">{user.name}</span>
              <Badge tone={roleTone(user.role)}>{user.role.toUpperCase()}</Badge>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={() => loadWorkspaceData(user)}
              disabled={refreshing}
              title="Refresh gateway telemetry"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
              <span className="hidden md:inline">Sync</span>
            </Button>
            <ThemeToggle dark={dark} onToggle={() => setDark((d) => !d)} />
            <Button variant="ghost" size="sm" onClick={handleLogout} title="Sign out">
              <LogOut className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        {banner && (
          <div
            className={`flex items-center justify-between rounded-xl border px-4 py-3 text-sm ${
              banner.tone === "success"
                ? "border-gs-success/35 bg-gs-success/10 text-gs-success"
                : "border-gs-danger/35 bg-gs-danger/10 text-gs-danger"
            }`}
          >
            <div className="flex items-center gap-2">
              {banner.tone === "success" ? (
                <CheckCircle2 className="h-4 w-4 shrink-0" />
              ) : (
                <ShieldAlert className="h-4 w-4 shrink-0" />
              )}
              <span>{banner.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setBanner(null)}
              className="text-xs underline opacity-80 hover:opacity-100"
            >
              Dismiss
            </button>
          </div>
        )}

        <Tabs
          active={activeTab}
          onChange={(id) => setActiveTab(id as TabId)}
          items={[
            { id: "overview", label: "Overview", icon: <Activity className="h-3.5 w-3.5" /> },
            {
              id: "subscriptions",
              label: "Subscriptions",
              badge: subscriptions.length,
              icon: <Webhook className="h-3.5 w-3.5" />
            },
            { id: "publish", label: "Publish Event", icon: <Send className="h-3.5 w-3.5" /> },
            {
              id: "deliveries",
              label: "Ledger & DLQ",
              badge: dlqCount > 0 ? `${dlqCount} DLQ` : deliveries.length,
              icon: <Terminal className="h-3.5 w-3.5" />
            },
            {
              id: "inbound",
              label: "Inbound & Audit",
              badge: inboundLogs.length,
              icon: <ShieldCheck className="h-3.5 w-3.5" />
            }
          ]}
        />

        {/* TAB 1: OVERVIEW */}
        {activeTab === "overview" && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <StatCard
                label="Active Subscriptions"
                value={`${metrics?.activeSubscriptions ?? 0} / ${metrics?.totalSubscriptions ?? 0}`}
                hint="HMAC-SHA256 signed target endpoints"
                icon={<Webhook className="h-5 w-5" />}
                tone="primary"
              />
              <StatCard
                label="Events Published"
                value={metrics?.totalEvents ?? 0}
                hint={`${metrics?.totalDeliveries ?? 0} total delivery attempts`}
                icon={<Zap className="h-5 w-5" />}
                tone="accent"
              />
              <StatCard
                label="Delivery Success Rate"
                value={`${metrics?.successRate ?? 100}%`}
                hint={`Avg latency ${metrics?.avgLatencyMs ?? 0} ms`}
                icon={<CheckCircle2 className="h-5 w-5" />}
                tone="success"
              />
              <StatCard
                label="Dead-Letter Queue"
                value={metrics?.dlqCount ?? 0}
                hint="Failed attempts eligible for one-click retry"
                icon={<AlertTriangle className="h-5 w-5" />}
                tone={(metrics?.dlqCount ?? 0) > 0 ? "danger" : "success"}
              />
              <StatCard
                label="Verified Inbound Webhooks"
                value={metrics?.inboundVerified ?? 0}
                hint="Constant-time HMAC-SHA256 validated"
                icon={<ShieldCheck className="h-5 w-5" />}
                tone="primary"
              />
              <StatCard
                label="Active RBAC Role"
                value={user.role.toUpperCase()}
                hint={
                  isAdmin
                    ? "Full admin, delete & user role control"
                    : canEdit
                      ? "Create subscriptions, publish events & retry DLQ"
                      : "Read-only observability & ledger audit"
                }
                icon={<KeyRound className="h-5 w-5" />}
                tone="warning"
              />
            </div>

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <Card className="p-5">
                <div className="mb-4 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-gs-text">Recent Event Bus Dispatches</h2>
                  <Button variant="ghost" size="sm" onClick={() => setActiveTab("publish")}>
                    Publish New
                  </Button>
                </div>
                <div className="space-y-2.5">
                  {events.slice(0, 5).map((ev) => (
                    <div
                      key={ev.id}
                      className="flex items-center justify-between rounded-lg border border-gs-border bg-gs-bg/60 px-3.5 py-2.5"
                    >
                      <div>
                        <div className="flex items-center gap-2">
                          <code className="text-xs font-semibold text-gs-primary">{ev.eventType}</code>
                          <Badge tone="neutral">{ev.source}</Badge>
                        </div>
                        <p className="mt-0.5 font-mono text-[11px] text-gs-subtle">{ev.id}</p>
                      </div>
                      <div className="text-right">
                        <Badge tone="accent">{ev.matchedSubscriptions} matched</Badge>
                        <p className="mt-1 text-[10px] text-gs-subtle">
                          {new Date(ev.createdAt).toLocaleTimeString()}
                        </p>
                      </div>
                    </div>
                  ))}
                  {events.length === 0 && (
                    <p className="py-6 text-center text-xs text-gs-subtle">No events published yet.</p>
                  )}
                </div>
              </Card>

              <Card className="p-5">
                <div className="mb-4 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-gs-text">Dead-Letter Queue Attention</h2>
                  {canEdit && dlqCount > 0 && (
                    <Button size="sm" onClick={handleRetryAllDlq}>
                      <RotateCcw className="h-3.5 w-3.5" />
                      Retry All ({dlqCount})
                    </Button>
                  )}
                </div>
                <div className="space-y-2.5">
                  {deliveries
                    .filter((d) => d.status === "dead_letter" || d.status === "failed")
                    .slice(0, 5)
                    .map((d) => (
                      <div
                        key={d.id}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gs-danger/30 bg-gs-danger/5 px-3.5 py-2.5"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <code className="text-xs font-semibold text-gs-text">{d.eventType}</code>
                            <Badge tone={statusTone(d.status)}>{d.status}</Badge>
                          </div>
                          <p className="truncate text-[11px] text-gs-subtle">{d.errorMessage || d.targetUrl}</p>
                        </div>
                        {canEdit && (
                          <Button variant="secondary" size="sm" onClick={() => handleRetryDelivery(d.id)}>
                            <RotateCcw className="h-3.5 w-3.5" />
                            Retry
                          </Button>
                        )}
                      </div>
                    ))}
                  {dlqCount === 0 && (
                    <div className="flex flex-col items-center justify-center rounded-lg border border-dashed border-gs-border py-8 text-center">
                      <CheckCircle2 className="mb-2 h-6 w-6 text-gs-success" />
                      <p className="text-xs font-medium text-gs-text">Dead-Letter Queue is empty</p>
                      <p className="text-[11px] text-gs-subtle">All webhook deliveries succeeded.</p>
                    </div>
                  )}
                </div>
              </Card>
            </div>
          </div>
        )}

        {/* TAB 2: SUBSCRIPTIONS */}
        {activeTab === "subscriptions" && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Filter className="h-4 w-4 text-gs-subtle" />
                {(["all", "active", "paused"] as const).map((f) => (
                  <Button
                    key={f}
                    variant={subFilter === f ? "primary" : "outline"}
                    size="sm"
                    onClick={() => setSubFilter(f)}
                  >
                    {f.charAt(0).toUpperCase() + f.slice(1)}
                  </Button>
                ))}
              </div>
              {canEdit ? (
                <Button onClick={openCreateSubModal}>
                  <Plus className="h-4 w-4" />
                  New Webhook Subscription
                </Button>
              ) : (
                <Badge tone="neutral">Viewer role: Read-only</Badge>
              )}
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              {filteredSubs.map((sub) => (
                <Card key={sub.id} className="flex flex-col justify-between p-5">
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="font-semibold text-gs-text">{sub.name}</h3>
                          <Badge tone={sub.active ? "success" : "warning"}>
                            {sub.active ? "Active" : "Paused"}
                          </Badge>
                        </div>
                        <p className="mt-1 break-all font-mono text-xs text-gs-primary">{sub.targetUrl}</p>
                      </div>
                      <span className="font-mono text-[11px] text-gs-subtle">{sub.id}</span>
                    </div>

                    {sub.description && <p className="text-xs text-gs-subtle">{sub.description}</p>}

                    <div className="flex flex-wrap gap-1.5">
                      {sub.eventPatterns.map((pat) => (
                        <Badge key={pat} tone="accent">
                          <code>{pat}</code>
                        </Badge>
                      ))}
                    </div>

                    <div className="flex items-center justify-between rounded-lg bg-gs-muted/70 px-3 py-2 text-xs">
                      <span className="text-gs-subtle">
                        Signing Secret: <code className="text-gs-text">{sub.maskedSecret}</code>
                      </span>
                      <span className="text-gs-subtle">Max retries: {sub.maxRetries}</span>
                    </div>
                  </div>

                  <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-gs-border pt-3">
                    {canEdit && (
                      <>
                        <Button variant="outline" size="sm" onClick={() => handleToggleSubActive(sub)}>
                          {sub.active ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                          {sub.active ? "Pause" : "Resume"}
                        </Button>
                        <Button variant="outline" size="sm" onClick={() => handleRotateSecret(sub)}>
                          <KeyRound className="h-3.5 w-3.5" />
                          Rotate Secret
                        </Button>
                        <Button variant="secondary" size="sm" onClick={() => openEditSubModal(sub)}>
                          Edit
                        </Button>
                      </>
                    )}
                    {isAdmin && (
                      <Button variant="danger" size="sm" onClick={() => handleDeleteSub(sub)}>
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete
                      </Button>
                    )}
                  </div>
                </Card>
              ))}
            </div>
          </div>
        )}

        {/* TAB 3: PUBLISH EVENT */}
        {activeTab === "publish" && (
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
            <Card className="p-5 lg:col-span-3">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-gs-text">Publish Domain Event</h2>
                  <p className="text-xs text-gs-subtle">
                    Events fan out to matching active subscriptions with HMAC-SHA256{" "}
                    <code>X-GS-Signature</code> headers.
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {Object.entries(EVENT_PRESETS).map(([key, preset]) => (
                    <Button
                      key={key}
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setPubEventType(preset.eventType);
                        setPubSource(preset.source);
                        setPubPayloadText(JSON.stringify(preset.payload, null, 2));
                      }}
                    >
                      {key}
                    </Button>
                  ))}
                </div>
              </div>

              <form onSubmit={handlePublishEvent} className="space-y-4">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <Input
                    label="Event Type"
                    value={pubEventType}
                    onChange={(e) => setPubEventType(e.target.value)}
                    placeholder="order.created"
                    required
                  />
                  <Input
                    label="Source Service"
                    value={pubSource}
                    onChange={(e) => setPubSource(e.target.value)}
                    placeholder="gs.commerce"
                    required
                  />
                </div>
                <Input
                  label="Idempotency Key (Optional)"
                  value={pubIdempotency}
                  onChange={(e) => setPubIdempotency(e.target.value)}
                  placeholder="idem-order-90500"
                />
                <Textarea
                  label="JSON Event Payload"
                  rows={8}
                  value={pubPayloadText}
                  onChange={(e) => setPubPayloadText(e.target.value)}
                  required
                />
                <div className="flex items-center justify-between pt-2">
                  <span className="text-xs text-gs-subtle">
                    {canEdit
                      ? "Dispatches immediately via signed HTTP POST."
                      : "Viewer role cannot publish events."}
                  </span>
                  <Button type="submit" disabled={!canEdit || publishing}>
                    <Send className="h-4 w-4" />
                    {publishing ? "Dispatching..." : "Publish & Sign Webhooks"}
                  </Button>
                </div>
              </form>
            </Card>

            <Card className="p-5 lg:col-span-2">
              <h2 className="mb-3 text-sm font-semibold text-gs-text">Dispatch Results</h2>
              {lastPublishResult ? (
                <div className="space-y-3">
                  <div className="rounded-lg border border-gs-border bg-gs-bg p-3 text-xs">
                    <p className="text-gs-subtle">
                      Event ID: <code className="text-gs-primary">{lastPublishResult.eventId}</code>
                    </p>
                    <p className="mt-1 text-gs-subtle">
                      Matched Subscriptions:{" "}
                      <strong className="text-gs-text">{lastPublishResult.matchedSubscriptions}</strong>
                    </p>
                  </div>
                  {lastPublishResult.deliveries.map((dlv) => (
                    <div key={dlv.id} className="rounded-lg border border-gs-border p-3 text-xs">
                      <div className="flex items-center justify-between">
                        <Badge tone={statusTone(dlv.status)}>{dlv.status}</Badge>
                        <span className="font-mono text-gs-subtle">
                          HTTP {dlv.responseStatus ?? "ERR"} • {dlv.latencyMs}ms
                        </span>
                      </div>
                      <p className="mt-1.5 truncate font-mono text-[11px] text-gs-subtle">{dlv.targetUrl}</p>
                      <p className="mt-1 truncate font-mono text-[10px] text-gs-accent">{dlv.signatureHeader}</p>
                    </div>
                  ))}
                  {lastPublishResult.deliveries.length === 0 && (
                    <p className="text-xs text-gs-subtle">No active subscriptions matched this event pattern.</p>
                  )}
                </div>
              ) : (
                <div className="rounded-lg border border-dashed border-gs-border p-6 text-center text-xs text-gs-subtle">
                  Publish an event on the left to inspect real-time HMAC-SHA256 signatures and delivery outcomes.
                </div>
              )}
            </Card>
          </div>
        )}

        {/* TAB 4: DELIVERIES & DLQ */}
        {activeTab === "deliveries" && (
          <div className="space-y-4">
            <Card className="p-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  {(["all", "delivered", "dead_letter", "failed"] as const).map((st) => (
                    <Button
                      key={st}
                      variant={deliveryStatusFilter === st ? "primary" : "outline"}
                      size="sm"
                      onClick={() => setDeliveryStatusFilter(st)}
                    >
                      {st === "all" ? "All" : st.replace("_", " ").toUpperCase()}
                    </Button>
                  ))}
                  <input
                    type="text"
                    value={deliverySearch}
                    onChange={(e) => setDeliverySearch(e.target.value)}
                    placeholder="Filter eventType or target URL..."
                    className="rounded-lg border border-gs-border bg-gs-bg px-3 py-1.5 text-xs text-gs-text focus:border-gs-primary focus:outline-none"
                  />
                </div>
                {canEdit && dlqCount > 0 && (
                  <Button variant="danger" size="sm" onClick={handleRetryAllDlq}>
                    <RotateCcw className="h-3.5 w-3.5" />
                    Retry All DLQ ({dlqCount})
                  </Button>
                )}
              </div>
            </Card>

            <Card className="overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="border-b border-gs-border bg-gs-muted/60 text-[11px] uppercase tracking-wider text-gs-subtle">
                    <tr>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Event Type</th>
                      <th className="px-4 py-3">Target Endpoint</th>
                      <th className="px-4 py-3">Attempt</th>
                      <th className="px-4 py-3">HTTP / Latency</th>
                      <th className="px-4 py-3 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gs-border">
                    {filteredDeliveries.map((dlv) => (
                      <tr key={dlv.id} className="hover:bg-gs-muted/30">
                        <td className="px-4 py-3">
                          <Badge tone={statusTone(dlv.status)}>{dlv.status}</Badge>
                        </td>
                        <td className="px-4 py-3">
                          <code className="font-semibold text-gs-primary">{dlv.eventType}</code>
                          <div className="font-mono text-[10px] text-gs-subtle">{dlv.eventId}</div>
                        </td>
                        <td className="max-w-xs truncate px-4 py-3 font-mono text-[11px] text-gs-text">
                          {dlv.targetUrl}
                          {dlv.errorMessage && (
                            <div className="truncate text-[10px] text-gs-danger">{dlv.errorMessage}</div>
                          )}
                        </td>
                        <td className="px-4 py-3 font-mono">
                          {dlv.attemptCount} / {dlv.maxRetries}
                        </td>
                        <td className="px-4 py-3 font-mono text-gs-subtle">
                          {dlv.responseStatus ?? "ERR"} • {dlv.latencyMs}ms
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <Button variant="ghost" size="sm" onClick={() => setInspectedDelivery(dlv)}>
                              <Eye className="h-3.5 w-3.5" />
                              Inspect
                            </Button>
                            {canEdit && (dlv.status === "dead_letter" || dlv.status === "failed") && (
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => handleRetryDelivery(dlv.id)}
                              >
                                <RotateCcw className="h-3.5 w-3.5" />
                                Retry
                              </Button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {filteredDeliveries.length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center text-gs-subtle">
                          No delivery attempts match the current filters.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            </Card>
          </div>
        )}

        {/* TAB 5: INBOUND & AUDIT */}
        {activeTab === "inbound" && (
          <div className="space-y-6">
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              <Card className="p-5">
                <h2 className="text-sm font-semibold text-gs-text">
                  Inbound HMAC-SHA256 Verification Lab
                </h2>
                <p className="mt-1 text-xs text-gs-subtle">
                  Test <code>POST /api/webhooks/inbound</code> with a valid HMAC-SHA256 signature (202
                  Accepted) vs a tampered signature (401 Unauthorized).
                </p>

                <div className="mt-4 space-y-3">
                  <div className="grid grid-cols-2 gap-3">
                    <Input
                      label="Event Type"
                      value={simEventType}
                      onChange={(e) => setSimEventType(e.target.value)}
                    />
                    <Input
                      label="Source"
                      value={simSource}
                      onChange={(e) => setSimSource(e.target.value)}
                    />
                  </div>
                  <Textarea
                    label="Inbound JSON Payload"
                    rows={4}
                    value={simPayload}
                    onChange={(e) => setSimPayload(e.target.value)}
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      disabled={!canEdit}
                      onClick={() => handleSimulateInbound(false)}
                    >
                      <ShieldCheck className="h-3.5 w-3.5" />
                      Send Valid HMAC (Expect 202)
                    </Button>
                    <Button
                      variant="danger"
                      size="sm"
                      disabled={!canEdit}
                      onClick={() => handleSimulateInbound(true)}
                    >
                      <ShieldAlert className="h-3.5 w-3.5" />
                      Send Tampered HMAC (Expect 401)
                    </Button>
                  </div>
                  {simResult && (
                    <div
                      className={`rounded-lg border p-3 text-xs ${
                        simResult.verified
                          ? "border-gs-success/35 bg-gs-success/10 text-gs-success"
                          : "border-gs-danger/35 bg-gs-danger/10 text-gs-danger"
                      }`}
                    >
                      HTTP {simResult.status} — {simResult.verified ? "VERIFIED" : "REJECTED"}:{" "}
                      {simResult.reason}
                    </div>
                  )}
                </div>
              </Card>

              <Card className="p-5">
                <h2 className="mb-3 text-sm font-semibold text-gs-text">Inbound Receipts Log</h2>
                <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
                  {inboundLogs.map((item) => (
                    <div
                      key={item.id}
                      className="rounded-lg border border-gs-border bg-gs-bg/60 p-3 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <Badge tone={item.verified ? "success" : "danger"}>
                            {item.verified ? "202 Verified" : "401 Rejected"}
                          </Badge>
                          <code className="font-semibold text-gs-text">{item.eventType}</code>
                        </div>
                        <span className="text-[10px] text-gs-subtle">
                          {new Date(item.receivedAt).toLocaleTimeString()}
                        </span>
                      </div>
                      <p className="mt-1 text-[11px] text-gs-subtle">
                        Source: {item.source} • Reason: {item.verificationReason}
                      </p>
                    </div>
                  ))}
                </div>
              </Card>
            </div>

            {isAdmin && (
              <Card className="p-5">
                <div className="mb-3 flex items-center gap-2">
                  <Users className="h-4 w-4 text-gs-primary" />
                  <h2 className="text-sm font-semibold text-gs-text">RBAC User Role Administration</h2>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-gs-border text-[11px] uppercase text-gs-subtle">
                      <tr>
                        <th className="py-2 pr-4">Name</th>
                        <th className="py-2 pr-4">Email</th>
                        <th className="py-2 pr-4">Current Role</th>
                        <th className="py-2">Change Role</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-gs-border">
                      {usersList.map((u) => (
                        <tr key={u.id}>
                          <td className="py-2.5 pr-4 font-medium">{u.name}</td>
                          <td className="py-2.5 pr-4 font-mono text-gs-subtle">{u.email}</td>
                          <td className="py-2.5 pr-4">
                            <Badge tone={roleTone(u.role)}>{u.role}</Badge>
                          </td>
                          <td className="py-2.5">
                            <select
                              value={u.role}
                              disabled={u.id === user.id}
                              onChange={(e) => handleRoleChange(u.id, e.target.value as Role)}
                              className="rounded-md border border-gs-border bg-gs-bg px-2 py-1 text-xs text-gs-text"
                            >
                              <option value="viewer">viewer</option>
                              <option value="editor">editor</option>
                              <option value="admin">admin</option>
                            </select>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            )}

            <Card className="p-5">
              <h2 className="mb-3 text-sm font-semibold text-gs-text">Security &amp; Operations Audit Trail</h2>
              <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                {auditLogs.map((log) => (
                  <div
                    key={log.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-gs-border px-3 py-2 text-xs"
                  >
                    <div className="flex items-center gap-2">
                      <Badge tone="accent">{log.action}</Badge>
                      <span className="font-mono text-gs-subtle">{log.resourceId}</span>
                      <span className="text-gs-subtle">by {log.actorEmail}</span>
                    </div>
                    <span className="text-[11px] text-gs-subtle">
                      {new Date(log.createdAt).toLocaleString()}
                    </span>
                  </div>
                ))}
              </div>
            </Card>
          </div>
        )}
      </main>

      {/* Create / Edit Subscription Modal */}
      <Modal
        open={subModalOpen}
        onClose={() => setSubModalOpen(false)}
        title={editingSub ? "Edit Webhook Subscription" : "Create Webhook Subscription"}
        subtitle="Configure target URL, event glob patterns, and retry budget."
      >
        <form onSubmit={handleSaveSubscription} className="space-y-4">
          <Input
            label="Subscription Name"
            value={subName}
            onChange={(e) => setSubName(e.target.value)}
            placeholder="Order Fulfillment Consumer"
            required
          />
          <Input
            label="Target Webhook URL"
            type="url"
            value={subUrl}
            onChange={(e) => setSubUrl(e.target.value)}
            placeholder="https://hooks.service.internal/webhook"
            required
          />
          <Input
            label="Event Patterns (comma-separated, supports * and prefix.*)"
            value={subPatterns}
            onChange={(e) => setSubPatterns(e.target.value)}
            placeholder="order.*, invoice.paid"
            required
          />
          <Input
            label="Description"
            value={subDesc}
            onChange={(e) => setSubDesc(e.target.value)}
            placeholder="Optional consumer notes"
          />
          <div className="grid grid-cols-2 gap-4">
            <Input
              label="Max Retries"
              type="number"
              min={1}
              max={10}
              value={subRetries}
              onChange={(e) => setSubRetries(Number(e.target.value))}
              required
            />
            <label className="flex items-center gap-2 pt-6 text-xs font-medium text-gs-text">
              <input
                type="checkbox"
                checked={subActive}
                onChange={(e) => setSubActive(e.target.checked)}
                className="h-4 w-4 rounded border-gs-border"
              />
              Subscription Active
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="ghost" onClick={() => setSubModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">{editingSub ? "Save Changes" : "Create Subscription"}</Button>
          </div>
        </form>
      </Modal>

      {/* Signing Secret Reveal Modal */}
      <Modal
        open={Boolean(revealedSecret)}
        onClose={() => setRevealedSecret(null)}
        title="HMAC-SHA256 Signing Secret"
        subtitle={revealedSecret ? `Store this secret securely for "${revealedSecret.name}".` : ""}
      >
        {revealedSecret && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-2 rounded-xl border border-gs-warning/40 bg-gs-warning/10 p-3">
              <code className="break-all font-mono text-xs text-gs-text">{revealedSecret.secret}</code>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => {
                  navigator.clipboard.writeText(revealedSecret.secret);
                  notify("success", "Copied signing secret to clipboard");
                }}
              >
                <Copy className="h-3.5 w-3.5" />
                Copy
              </Button>
            </div>
            <p className="text-xs text-gs-subtle">
              Outgoing deliveries are signed via <code>X-GS-Signature: t=&lt;ts&gt;,v1=&lt;hmac&gt;</code>{" "}
              computed over <code>&lt;timestamp&gt;.&lt;rawJsonBody&gt;</code>.
            </p>
            <div className="flex justify-end">
              <Button onClick={() => setRevealedSecret(null)}>Done</Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Delivery Attempt Inspector Modal */}
      <Modal
        open={Boolean(inspectedDelivery)}
        onClose={() => setInspectedDelivery(null)}
        title="Delivery Attempt Inspector"
        subtitle={inspectedDelivery ? `${inspectedDelivery.id} • ${inspectedDelivery.eventType}` : ""}
      >
        {inspectedDelivery && (
          <div className="space-y-3 text-xs">
            <div className="flex items-center justify-between">
              <Badge tone={statusTone(inspectedDelivery.status)}>{inspectedDelivery.status}</Badge>
              <span className="font-mono text-gs-subtle">
                HTTP {inspectedDelivery.responseStatus ?? "ERR"} • {inspectedDelivery.latencyMs}ms
              </span>
            </div>
            <div>
              <p className="mb-1 font-medium text-gs-subtle">Signature Header</p>
              <pre className="overflow-x-auto rounded-lg bg-gs-bg p-2.5 font-mono text-[11px] text-gs-accent">
                {inspectedDelivery.signatureHeader}
              </pre>
            </div>
            <div>
              <p className="mb-1 font-medium text-gs-subtle">Request Headers</p>
              <pre className="max-h-36 overflow-auto rounded-lg bg-gs-bg p-2.5 font-mono text-[11px] text-gs-text">
                {JSON.stringify(inspectedDelivery.requestHeaders, null, 2)}
              </pre>
            </div>
            <div>
              <p className="mb-1 font-medium text-gs-subtle">Response Body / Error</p>
              <pre className="max-h-36 overflow-auto rounded-lg bg-gs-bg p-2.5 font-mono text-[11px] text-gs-subtle">
                {inspectedDelivery.responseBody || inspectedDelivery.errorMessage || "(empty)"}
              </pre>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
