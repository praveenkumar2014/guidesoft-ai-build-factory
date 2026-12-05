import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowDownUp,
  Bell,
  Box,
  CheckCircle2,
  ClipboardList,
  DollarSign,
  Edit3,
  Layers,
  LogOut,
  PackageCheck,
  Plus,
  RefreshCw,
  ScanBarcode,
  Search,
  Shield,
  ShoppingCart,
  Trash2,
  Truck,
  Users,
  Warehouse,
  Webhook
} from "lucide-react";
import { apiClient, ApiError, getStoredToken, setStoredToken } from "./lib/api.ts";
import {
  Badge,
  Button,
  Card,
  EmptyState,
  Input,
  Modal,
  Select,
  StatCard,
  Tabs,
  ThemeToggle,
  type BadgeTone
} from "./components/ui.tsx";
import type {
  DashboardMetrics,
  LowStockAlert,
  MovementType,
  PublicUser,
  PurchaseOrder,
  PurchaseOrderStatus,
  Sku,
  StockMovement,
  Supplier,
  UserRole,
  WebhookEvent
} from "../../backend/shared/types.ts";

type TabId = "overview" | "skus" | "movements" | "orders" | "webhooks" | "access";

const ROLE_TONE: Record<UserRole, BadgeTone> = {
  admin: "accent",
  editor: "primary",
  viewer: "neutral"
};

const PO_TONE: Record<PurchaseOrderStatus, BadgeTone> = {
  draft: "neutral",
  ordered: "warning",
  received: "success",
  cancelled: "danger"
};

function formatCurrency(cents: number): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD"
  }).format(cents / 100);
}

function formatDate(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  });
}

export default function App() {
  const [dark, setDark] = useState<boolean>(() => {
    const saved = localStorage.getItem("gs_erp_theme");
    return saved ? saved === "dark" : true;
  });

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
    localStorage.setItem("gs_erp_theme", dark ? "dark" : "light");
  }, [dark]);

  const [user, setUser] = useState<PublicUser | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [authForm, setAuthForm] = useState({ email: "", name: "", password: "" });
  const [authError, setAuthError] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  const [activeTab, setActiveTab] = useState<TabId>("overview");
  const [toast, setToast] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [skus, setSkus] = useState<Sku[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [movements, setMovements] = useState<StockMovement[]>([]);
  const [alerts, setAlerts] = useState<LowStockAlert[]>([]);
  const [orders, setOrders] = useState<PurchaseOrder[]>([]);
  const [webhookEvents, setWebhookEvents] = useState<WebhookEvent[]>([]);
  const [usersList, setUsersList] = useState<PublicUser[]>([]);
  const [refreshing, setRefreshing] = useState(false);

  // SKU Filters
  const [skuSearch, setSkuSearch] = useState("");
  const [skuCategory, setSkuCategory] = useState("");
  const [lowStockOnly, setLowStockOnly] = useState(false);

  // Modals
  const [skuModalOpen, setSkuModalOpen] = useState(false);
  const [editingSku, setEditingSku] = useState<Sku | null>(null);
  const [skuForm, setSkuForm] = useState({
    skuCode: "",
    name: "",
    description: "",
    category: "Electronics",
    binLocation: "A-01-01",
    unitCostDollars: "25.00",
    sellPriceDollars: "49.00",
    stockQty: "20",
    reorderPoint: "10",
    reorderQty: "25",
    supplierId: ""
  });

  const [moveModalOpen, setMoveModalOpen] = useState(false);
  const [moveForm, setMoveForm] = useState<{
    skuId: string;
    movementType: MovementType;
    quantity: string;
    referenceId: string;
    reason: string;
  }>({
    skuId: "",
    movementType: "in",
    quantity: "10",
    referenceId: "",
    reason: "Manual warehouse adjustment"
  });

  const [poModalOpen, setPoModalOpen] = useState(false);
  const [poForm, setPoForm] = useState<{
    supplierId: string;
    expectedDate: string;
    notes: string;
    items: { skuId: string; quantity: number }[];
  }>({
    supplierId: "",
    expectedDate: "",
    notes: "",
    items: [{ skuId: "", quantity: 20 }]
  });

  const [supplierModalOpen, setSupplierModalOpen] = useState(false);
  const [supplierForm, setSupplierForm] = useState({
    code: "",
    name: "",
    contactName: "",
    contactEmail: "",
    phone: "",
    leadTimeDays: "7",
    paymentTerms: "Net 30"
  });

  const [scannerForm, setScannerForm] = useState<{
    scannerId: string;
    action: "scan_in" | "scan_out" | "cycle_count";
    skuCode: string;
    quantity: string;
    note: string;
  }>({
    scannerId: "ZEBRA-DOCK-01",
    action: "scan_in",
    skuCode: "",
    quantity: "5",
    note: "Dock handheld barcode scan"
  });
  const [lastWebhookResult, setLastWebhookResult] = useState<string | null>(null);

  const notify = useCallback((type: "success" | "error", text: string) => {
    setToast({ type, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  const loadWorkspaceData = useCallback(async (currentUser: PublicUser) => {
    setRefreshing(true);
    try {
      const [dashRes, skuRes, supRes, movRes, alertRes, poRes, whRes] = await Promise.all([
        apiClient.getDashboard(),
        apiClient.listSkus(),
        apiClient.listSuppliers(),
        apiClient.listMovements(),
        apiClient.listAlerts(),
        apiClient.listPurchaseOrders(),
        apiClient.listWebhookEvents()
      ]);
      setMetrics(dashRes.metrics);
      setSkus(skuRes.skus);
      setSuppliers(supRes.suppliers);
      setMovements(movRes.movements);
      setAlerts(alertRes.alerts);
      setOrders(poRes.purchaseOrders);
      setWebhookEvents(whRes.events);

      if (skuRes.skus.length > 0) {
        setScannerForm((prev) => (prev.skuCode ? prev : { ...prev, skuCode: skuRes.skus[0].skuCode }));
      }

      if (currentUser.role === "admin") {
        const uRes = await apiClient.listUsers();
        setUsersList(uRes.users);
      }
    } catch (err) {
      notify("error", err instanceof Error ? err.message : "Failed to load ERP data");
    } finally {
      setRefreshing(false);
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
      .then((res) => {
        setUser(res.user);
        return loadWorkspaceData(res.user);
      })
      .catch(() => {
        setStoredToken(null);
        setUser(null);
      })
      .finally(() => setAuthLoading(false));
  }, [loadWorkspaceData]);

  const canEdit = user?.role === "admin" || user?.role === "editor";
  const isAdmin = user?.role === "admin";

  const categories = useMemo(() => {
    const set = new Set(skus.map((s) => s.category));
    return Array.from(set).sort();
  }, [skus]);

  const filteredSkus = useMemo(() => {
    const q = skuSearch.trim().toLowerCase();
    return skus.filter((s) => {
      if (skuCategory && s.category !== skuCategory) return false;
      if (lowStockOnly && !s.isLowStock) return false;
      if (
        q &&
        !s.skuCode.toLowerCase().includes(q) &&
        !s.name.toLowerCase().includes(q) &&
        !s.binLocation.toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [skus, skuSearch, skuCategory, lowStockOnly]);

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    setAuthBusy(true);
    try {
      const res =
        authMode === "register"
          ? await apiClient.register({
              email: authForm.email,
              name: authForm.name,
              password: authForm.password
            })
          : await apiClient.login({
              email: authForm.email,
              password: authForm.password
            });
      setStoredToken(res.token);
      setUser(res.user);
      await loadWorkspaceData(res.user);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setAuthBusy(false);
    }
  }

  function handleLogout() {
    setStoredToken(null);
    setUser(null);
    setMetrics(null);
    setUsersList([]);
  }

  function openCreateSku() {
    setEditingSku(null);
    setSkuForm({
      skuCode: "",
      name: "",
      description: "",
      category: "Electronics",
      binLocation: "A-01-01",
      unitCostDollars: "25.00",
      sellPriceDollars: "49.00",
      stockQty: "25",
      reorderPoint: "10",
      reorderQty: "30",
      supplierId: suppliers[0]?.id ?? ""
    });
    setSkuModalOpen(true);
  }

  function openEditSku(sku: Sku) {
    setEditingSku(sku);
    setSkuForm({
      skuCode: sku.skuCode,
      name: sku.name,
      description: sku.description,
      category: sku.category,
      binLocation: sku.binLocation,
      unitCostDollars: (sku.unitCostCents / 100).toFixed(2),
      sellPriceDollars: (sku.sellPriceCents / 100).toFixed(2),
      stockQty: String(sku.stockQty),
      reorderPoint: String(sku.reorderPoint),
      reorderQty: String(sku.reorderQty),
      supplierId: sku.supplierId ?? ""
    });
    setSkuModalOpen(true);
  }

  async function handleSaveSku(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    try {
      const unitCostCents = Math.round(Number(skuForm.unitCostDollars) * 100);
      const sellPriceCents = Math.round(Number(skuForm.sellPriceDollars) * 100);
      if (editingSku) {
        await apiClient.updateSku(editingSku.id, {
          skuCode: skuForm.skuCode,
          name: skuForm.name,
          description: skuForm.description,
          category: skuForm.category,
          binLocation: skuForm.binLocation,
          unitCostCents,
          sellPriceCents,
          reorderPoint: Number(skuForm.reorderPoint),
          reorderQty: Number(skuForm.reorderQty),
          supplierId: skuForm.supplierId || null
        });
        notify("success", `Updated SKU ${skuForm.skuCode.toUpperCase()}`);
      } else {
        await apiClient.createSku({
          skuCode: skuForm.skuCode,
          name: skuForm.name,
          description: skuForm.description,
          category: skuForm.category,
          binLocation: skuForm.binLocation,
          unitCostCents,
          sellPriceCents,
          stockQty: Number(skuForm.stockQty),
          reorderPoint: Number(skuForm.reorderPoint),
          reorderQty: Number(skuForm.reorderQty),
          supplierId: skuForm.supplierId || null
        });
        notify("success", `Created SKU ${skuForm.skuCode.toUpperCase()}`);
      }
      setSkuModalOpen(false);
      await loadWorkspaceData(user);
    } catch (err) {
      notify("error", err instanceof ApiError ? err.message : "Failed to save SKU");
    }
  }

  async function handleDeleteSku(sku: Sku) {
    if (!user) return;
    try {
      await apiClient.deleteSku(sku.id);
      notify("success", `Deleted SKU ${sku.skuCode}`);
      await loadWorkspaceData(user);
    } catch (err) {
      notify("error", err instanceof ApiError ? err.message : "Failed to delete SKU");
    }
  }

  function openMovementForSku(skuId: string, type: MovementType = "in") {
    setMoveForm({
      skuId,
      movementType: type,
      quantity: "10",
      referenceId: "",
      reason: type === "audit" ? "Cycle count reconciliation" : "Warehouse stock adjustment"
    });
    setMoveModalOpen(true);
  }

  async function handleRecordMovement(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    try {
      const res = await apiClient.recordMovement({
        skuId: moveForm.skuId,
        movementType: moveForm.movementType,
        quantity: Number(moveForm.quantity),
        referenceType: "manual",
        referenceId: moveForm.referenceId,
        reason: moveForm.reason
      });
      notify(
        "success",
        `Stock updated for ${res.sku.skuCode}: ${res.movement.previousQty} -> ${res.movement.newQty}`
      );
      setMoveModalOpen(false);
      await loadWorkspaceData(user);
    } catch (err) {
      notify("error", err instanceof ApiError ? err.message : "Movement failed");
    }
  }

  async function handleAcknowledgeAlert(alertId: string) {
    if (!user) return;
    try {
      await apiClient.acknowledgeAlert(alertId);
      notify("success", "Low-stock alert acknowledged");
      await loadWorkspaceData(user);
    } catch (err) {
      notify("error", err instanceof ApiError ? err.message : "Failed to acknowledge alert");
    }
  }

  function openQuickReorderPo(alert: LowStockAlert) {
    const targetSku = skus.find((s) => s.id === alert.skuId);
    setPoForm({
      supplierId: targetSku?.supplierId ?? suppliers[0]?.id ?? "",
      expectedDate: new Date(Date.now() + 7 * 86400 * 1000).toISOString().slice(0, 10),
      notes: `Auto-replenishment for ${alert.skuCode} (below threshold ${alert.reorderPoint})`,
      items: [{ skuId: alert.skuId, quantity: targetSku?.reorderQty ?? 25 }]
    });
    setActiveTab("orders");
    setPoModalOpen(true);
  }

  async function handleCreatePo(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    try {
      const validItems = poForm.items.filter((i) => i.skuId && i.quantity > 0);
      const res = await apiClient.createPurchaseOrder({
        supplierId: poForm.supplierId,
        expectedDate: poForm.expectedDate,
        notes: poForm.notes,
        items: validItems
      });
      notify("success", `Draft Purchase Order ${res.purchaseOrder.poNumber} created`);
      setPoModalOpen(false);
      await loadWorkspaceData(user);
    } catch (err) {
      notify("error", err instanceof ApiError ? err.message : "Failed to create Purchase Order");
    }
  }

  async function handleTransitionPo(po: PurchaseOrder, status: "ordered" | "received" | "cancelled") {
    if (!user) return;
    try {
      await apiClient.transitionPurchaseOrder(po.id, status);
      notify(
        "success",
        status === "received"
          ? `${po.poNumber} received — inventory quantities incremented`
          : `${po.poNumber} marked as ${status}`
      );
      await loadWorkspaceData(user);
    } catch (err) {
      notify("error", err instanceof ApiError ? err.message : "Status transition failed");
    }
  }

  async function handleCreateSupplier(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    try {
      const res = await apiClient.createSupplier({
        code: supplierForm.code,
        name: supplierForm.name,
        contactName: supplierForm.contactName,
        contactEmail: supplierForm.contactEmail,
        phone: supplierForm.phone,
        leadTimeDays: Number(supplierForm.leadTimeDays),
        paymentTerms: supplierForm.paymentTerms
      });
      notify("success", `Added supplier ${res.supplier.name}`);
      setSupplierModalOpen(false);
      setSupplierForm({
        code: "",
        name: "",
        contactName: "",
        contactEmail: "",
        phone: "",
        leadTimeDays: "7",
        paymentTerms: "Net 30"
      });
      await loadWorkspaceData(user);
    } catch (err) {
      notify("error", err instanceof ApiError ? err.message : "Failed to add supplier");
    }
  }

  async function handleSimulateScanner(e: React.FormEvent) {
    e.preventDefault();
    if (!user) return;
    try {
      const res = await apiClient.simulateScannerWebhook({
        scannerId: scannerForm.scannerId,
        action: scannerForm.action,
        skuCode: scannerForm.skuCode,
        quantity: Number(scannerForm.quantity),
        note: scannerForm.note
      });
      setLastWebhookResult(JSON.stringify(res, null, 2));
      notify(
        "success",
        `HMAC webhook verified (202): ${res.skuCode} ${res.previousQty} -> ${res.newQty}`
      );
      await loadWorkspaceData(user);
    } catch (err) {
      notify("error", err instanceof ApiError ? err.message : "Scanner webhook failed");
    }
  }

  async function handleRoleChange(targetUserId: string, nextRole: UserRole) {
    if (!user) return;
    try {
      await apiClient.updateUserRole(targetUserId, nextRole);
      notify("success", `Updated user role to ${nextRole}`);
      await loadWorkspaceData(user);
    } catch (err) {
      notify("error", err instanceof ApiError ? err.message : "Failed to update role");
    }
  }

  if (authLoading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-gs-bg">
        <div className="flex items-center gap-3 text-sm text-gs-subtle">
          <RefreshCw className="h-4 w-4 animate-spin text-gs-primary" />
          <span>Initializing GS Inventory &amp; Purchase Order ERP...</span>
        </div>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="relative flex min-h-screen flex-col justify-center bg-gs-bg px-4 py-12">
        <div className="absolute right-6 top-6">
          <ThemeToggle dark={dark} onToggle={() => setDark((d) => !d)} />
        </div>

        <div className="mx-auto w-full max-w-md space-y-6">
          <div className="text-center">
            <div className="mx-auto mb-3 inline-flex h-12 w-12 items-center justify-center rounded-2xl bg-gs-primary/15 text-gs-primary">
              <Warehouse className="h-6 w-6" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-gs-text">
              GS Inventory &amp; Purchase Order ERP
            </h1>
            <p className="mt-1.5 text-sm text-gs-subtle">
              Multi-warehouse SKU ledger, automated replenishment POs &amp; HMAC scanner sync
            </p>
          </div>

          <Card className="p-6">
            <div className="mb-5 grid grid-cols-2 gap-1 rounded-xl bg-gs-muted p-1">
              <button
                type="button"
                onClick={() => {
                  setAuthMode("login");
                  setAuthError(null);
                }}
                className={`rounded-lg py-2 text-xs font-semibold ${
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
                className={`rounded-lg py-2 text-xs font-semibold ${
                  authMode === "register"
                    ? "bg-gs-surface text-gs-text shadow-sm"
                    : "text-gs-subtle hover:text-gs-text"
                }`}
              >
                Create Account
              </button>
            </div>

            {authError && (
              <div className="mb-4 rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-500">
                {authError}
              </div>
            )}

            <form onSubmit={handleAuthSubmit} className="space-y-4">
              {authMode === "register" && (
                <Input
                  label="Full Name"
                  placeholder="Alex Mercer"
                  required
                  value={authForm.name}
                  onChange={(e) => setAuthForm((f) => ({ ...f, name: e.target.value }))}
                />
              )}
              <Input
                label="Work Email"
                type="email"
                placeholder="ops@warehouse.local"
                required
                value={authForm.email}
                onChange={(e) => setAuthForm((f) => ({ ...f, email: e.target.value }))}
              />
              <Input
                label="Password"
                type="password"
                placeholder="Minimum 8 characters"
                required
                minLength={8}
                value={authForm.password}
                onChange={(e) => setAuthForm((f) => ({ ...f, password: e.target.value }))}
              />
              <Button type="submit" disabled={authBusy} className="w-full">
                {authBusy
                  ? "Authenticating..."
                  : authMode === "register"
                    ? "Create ERP Account"
                    : "Sign In to Warehouse Console"}
              </Button>
            </form>

            <div className="mt-4 rounded-lg border border-gs-border bg-gs-muted/60 p-3 text-xs text-gs-subtle">
              <p className="font-medium text-gs-text">Fail-Closed RBAC Provisioning</p>
              <p className="mt-0.5">
                The first account registered on a fresh database is automatically provisioned as{" "}
                <span className="font-mono font-semibold text-gs-primary">admin</span>. Subsequent
                registrations start as <span className="font-mono">viewer</span> until promoted.
              </p>
            </div>
          </Card>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gs-bg text-gs-text">
      {/* Top Navbar */}
      <header className="sticky top-0 z-30 border-b border-gs-border bg-gs-surface/85 backdrop-blur-md">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gs-primary/15 text-gs-primary">
              <Warehouse className="h-5 w-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <span className="text-sm font-bold tracking-tight sm:text-base">
                  GS Inventory ERP
                </span>
                <Badge tone="primary" className="hidden sm:inline-flex">
                  v1.0
                </Badge>
              </div>
              <p className="hidden text-[11px] text-gs-subtle sm:block">
                SKU Ledger · Purchase Orders · HMAC Scanner Sync
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2.5">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => loadWorkspaceData(user)}
              disabled={refreshing}
              title="Refresh data"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} />
              <span className="hidden md:inline">Sync</span>
            </Button>

            <div className="hidden items-center gap-2 rounded-lg border border-gs-border bg-gs-muted/60 px-2.5 py-1.5 sm:flex">
              <span className="text-xs font-medium text-gs-text">{user.email}</span>
              <Badge tone={ROLE_TONE[user.role]}>{user.role.toUpperCase()}</Badge>
            </div>

            <ThemeToggle dark={dark} onToggle={() => setDark((d) => !d)} />

            <Button variant="secondary" size="sm" onClick={handleLogout}>
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline">Sign Out</span>
            </Button>
          </div>
        </div>
      </header>

      {/* Toast Banner */}
      {toast && (
        <div className="mx-auto max-w-7xl px-4 pt-4 sm:px-6">
          <div
            className={`flex items-center justify-between rounded-xl border px-4 py-2.5 text-xs font-medium shadow-sm ${
              toast.type === "success"
                ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400"
                : "border-rose-500/30 bg-rose-500/10 text-rose-600 dark:text-rose-400"
            }`}
          >
            <span>{toast.text}</span>
            <button type="button" onClick={() => setToast(null)} className="ml-4 underline">
              Dismiss
            </button>
          </div>
        </div>
      )}

      {/* Main Content */}
      <main className="mx-auto max-w-7xl space-y-6 px-4 py-6 sm:px-6">
        <Tabs<TabId>
          active={activeTab}
          onChange={setActiveTab}
          tabs={[
            {
              id: "overview",
              label: "Overview & Alerts",
              icon: <Bell className="h-3.5 w-3.5" />,
              badge: metrics?.openAlertsCount ?? 0
            },
            { id: "skus", label: "Product SKUs", icon: <Box className="h-3.5 w-3.5" /> },
            {
              id: "movements",
              label: "Stock Movements",
              icon: <ArrowDownUp className="h-3.5 w-3.5" />
            },
            {
              id: "orders",
              label: "Purchase Orders & Suppliers",
              icon: <ShoppingCart className="h-3.5 w-3.5" />,
              badge: metrics?.activePurchaseOrdersCount ?? 0
            },
            {
              id: "webhooks",
              label: "Scanner Webhooks",
              icon: <ScanBarcode className="h-3.5 w-3.5" />
            },
            { id: "access", label: "RBAC & Access", icon: <Shield className="h-3.5 w-3.5" /> }
          ]}
        />

        {/* OVERVIEW TAB */}
        {activeTab === "overview" && (
          <div className="space-y-6">
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard
                label="Active Product SKUs"
                value={metrics?.totalSkus ?? 0}
                subtext={`${metrics?.totalUnitsOnHand ?? 0} total units on hand`}
                icon={<Layers className="h-5 w-5" />}
                tone="primary"
              />
              <StatCard
                label="Inventory Valuation"
                value={formatCurrency(metrics?.inventoryValueCents ?? 0)}
                subtext="At weighted unit cost"
                icon={<DollarSign className="h-5 w-5" />}
                tone="success"
              />
              <StatCard
                label="Low-Stock Alerts"
                value={metrics?.openAlertsCount ?? 0}
                subtext={`${metrics?.lowStockCount ?? 0} SKUs at/below reorder point`}
                icon={<AlertTriangle className="h-5 w-5" />}
                tone={(metrics?.openAlertsCount ?? 0) > 0 ? "danger" : "success"}
              />
              <StatCard
                label="Active Purchase Orders"
                value={metrics?.activePurchaseOrdersCount ?? 0}
                subtext={`${metrics?.recentMovementsCount ?? 0} logged stock movements`}
                icon={<Truck className="h-5 w-5" />}
                tone="accent"
              />
            </div>

            <div className="grid gap-6 lg:grid-cols-5">
              {/* Low Stock Alerts */}
              <Card className="p-5 lg:col-span-3">
                <div className="mb-4 flex items-center justify-between">
                  <div>
                    <h2 className="text-sm font-semibold text-gs-text">
                      Low-Stock Threshold Alerts
                    </h2>
                    <p className="text-xs text-gs-subtle">
                      Automatically raised when on-hand quantity drops to or below reorder point
                    </p>
                  </div>
                  <Badge tone={alerts.some((a) => a.status === "open") ? "danger" : "success"}>
                    {alerts.filter((a) => a.status === "open").length} Open
                  </Badge>
                </div>

                {alerts.length === 0 ? (
                  <EmptyState
                    icon={<CheckCircle2 className="h-5 w-5 text-emerald-500" />}
                    title="All SKUs healthy"
                    description="No inventory items are currently below their configured reorder threshold."
                  />
                ) : (
                  <div className="space-y-2.5">
                    {alerts.slice(0, 8).map((alert) => (
                      <div
                        key={alert.id}
                        className="flex flex-col justify-between gap-3 rounded-xl border border-gs-border bg-gs-bg/60 p-3.5 sm:flex-row sm:items-center"
                      >
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-xs font-semibold text-gs-primary">
                              {alert.skuCode}
                            </span>
                            <span className="text-sm font-medium text-gs-text">
                              {alert.skuName}
                            </span>
                            <Badge
                              tone={
                                alert.status === "open"
                                  ? "danger"
                                  : alert.status === "acknowledged"
                                    ? "warning"
                                    : "success"
                              }
                            >
                              {alert.status}
                            </Badge>
                          </div>
                          <p className="text-xs text-gs-subtle">
                            On hand:{" "}
                            <strong className="text-gs-text">{alert.currentQty}</strong> · Reorder
                            threshold: <strong>{alert.reorderPoint}</strong>
                          </p>
                        </div>

                        {canEdit && alert.status !== "resolved" && (
                          <div className="flex shrink-0 items-center gap-2">
                            {alert.status === "open" && (
                              <Button
                                variant="secondary"
                                size="sm"
                                onClick={() => handleAcknowledgeAlert(alert.id)}
                              >
                                Acknowledge
                              </Button>
                            )}
                            <Button
                              variant="primary"
                              size="sm"
                              onClick={() => openQuickReorderPo(alert)}
                            >
                              Reorder PO
                            </Button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </Card>

              {/* Recent Movements */}
              <Card className="p-5 lg:col-span-2">
                <div className="mb-4 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-gs-text">Recent Ledger Activity</h2>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setActiveTab("movements")}
                  >
                    View all
                  </Button>
                </div>
                <div className="space-y-2.5">
                  {movements.slice(0, 6).map((m) => (
                    <div
                      key={m.id}
                      className="flex items-center justify-between rounded-xl border border-gs-border bg-gs-bg/60 px-3 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <Badge
                            tone={
                              m.movementType === "in"
                                ? "success"
                                : m.movementType === "out"
                                  ? "warning"
                                  : "accent"
                            }
                          >
                            {m.movementType.toUpperCase()}
                          </Badge>
                          <span className="truncate font-mono text-xs font-semibold text-gs-text">
                            {m.skuCode}
                          </span>
                        </div>
                        <p className="mt-1 truncate text-[11px] text-gs-subtle">{m.reason}</p>
                      </div>
                      <div className="text-right">
                        <p className="font-mono text-xs font-bold text-gs-text">
                          {m.quantityDelta >= 0 ? `+${m.quantityDelta}` : m.quantityDelta}
                        </p>
                        <p className="text-[11px] text-gs-subtle">Bal: {m.newQty}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
            </div>
          </div>
        )}

        {/* SKUS TAB */}
        {activeTab === "skus" && (
          <Card className="p-5 space-y-4">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <div>
                <h2 className="text-base font-semibold text-gs-text">Product SKU Catalog</h2>
                <p className="text-xs text-gs-subtle">
                  Manage warehouse bins, cost/sell pricing, reorder thresholds, and real-time stock
                </p>
              </div>
              {canEdit && (
                <Button onClick={openCreateSku}>
                  <Plus className="h-4 w-4" />
                  New SKU
                </Button>
              )}
            </div>

            <div className="grid gap-3 md:grid-cols-4">
              <div className="relative md:col-span-2">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-gs-subtle" />
                <input
                  type="text"
                  placeholder="Search SKU code, product name, or bin..."
                  value={skuSearch}
                  onChange={(e) => setSkuSearch(e.target.value)}
                  className="w-full rounded-lg border border-gs-border bg-gs-bg py-2 pl-9 pr-3 text-sm text-gs-text focus:border-gs-primary focus:outline-none"
                />
              </div>
              <Select
                value={skuCategory}
                onChange={(e) => setSkuCategory(e.target.value)}
              >
                <option value="">All Categories</option>
                {categories.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </Select>
              <label className="flex cursor-pointer items-center gap-2 rounded-lg border border-gs-border bg-gs-bg px-3 py-2 text-xs font-medium text-gs-text">
                <input
                  type="checkbox"
                  checked={lowStockOnly}
                  onChange={(e) => setLowStockOnly(e.target.checked)}
                  className="rounded border-gs-border text-gs-primary"
                />
                Low-stock only ({skus.filter((s) => s.isLowStock).length})
              </label>
            </div>

            {filteredSkus.length === 0 ? (
              <EmptyState
                icon={<Box className="h-5 w-5" />}
                title="No matching SKUs"
                description="Adjust your search filter or create a new SKU to start tracking inventory."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-gs-border text-gs-subtle">
                      <th className="pb-2.5 pr-4 font-semibold">SKU / Name</th>
                      <th className="pb-2.5 pr-4 font-semibold">Category &amp; Bin</th>
                      <th className="pb-2.5 pr-4 font-semibold">Supplier</th>
                      <th className="pb-2.5 pr-4 font-semibold text-right">Cost / Sell</th>
                      <th className="pb-2.5 pr-4 font-semibold text-right">On Hand</th>
                      <th className="pb-2.5 font-semibold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gs-border">
                    {filteredSkus.map((sku) => (
                      <tr key={sku.id} className="hover:bg-gs-muted/40">
                        <td className="py-3 pr-4">
                          <div className="font-mono font-semibold text-gs-primary">
                            {sku.skuCode}
                          </div>
                          <div className="font-medium text-gs-text">{sku.name}</div>
                        </td>
                        <td className="py-3 pr-4">
                          <Badge tone="neutral">{sku.category}</Badge>
                          <div className="mt-1 font-mono text-[11px] text-gs-subtle">
                            Bin {sku.binLocation}
                          </div>
                        </td>
                        <td className="py-3 pr-4 text-gs-subtle">
                          {sku.supplierName ?? "Unassigned"}
                        </td>
                        <td className="py-3 pr-4 text-right font-mono">
                          <div className="text-gs-text">
                            {formatCurrency(sku.unitCostCents)}
                          </div>
                          <div className="text-[11px] text-gs-subtle">
                            Sell {formatCurrency(sku.sellPriceCents)}
                          </div>
                        </td>
                        <td className="py-3 pr-4 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <span className="font-mono text-sm font-bold text-gs-text">
                              {sku.stockQty}
                            </span>
                            {sku.isLowStock ? (
                              <Badge tone="danger">Low (&le;{sku.reorderPoint})</Badge>
                            ) : (
                              <Badge tone="success">OK</Badge>
                            )}
                          </div>
                        </td>
                        <td className="py-3 text-right">
                          <div className="inline-flex items-center gap-1">
                            {canEdit && (
                              <>
                                <Button
                                  variant="secondary"
                                  size="sm"
                                  onClick={() => openMovementForSku(sku.id, "in")}
                                >
                                  Adjust
                                </Button>
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => openEditSku(sku)}
                                  title="Edit SKU"
                                >
                                  <Edit3 className="h-3.5 w-3.5" />
                                </Button>
                              </>
                            )}
                            {isAdmin && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => handleDeleteSku(sku)}
                                title="Delete SKU"
                                className="text-rose-500 hover:text-rose-600"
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

        {/* MOVEMENTS TAB */}
        {activeTab === "movements" && (
          <Card className="p-5 space-y-4">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <div>
                <h2 className="text-base font-semibold text-gs-text">
                  Stock Adjustment Movements Ledger
                </h2>
                <p className="text-xs text-gs-subtle">
                  Immutable audit trail for inbound receipts (`in`), outbound picks (`out`), and
                  cycle-count audits (`audit`)
                </p>
              </div>
              {canEdit && skus.length > 0 && (
                <Button onClick={() => openMovementForSku(skus[0].id, "in")}>
                  <ArrowDownUp className="h-4 w-4" />
                  Record Adjustment
                </Button>
              )}
            </div>

            {movements.length === 0 ? (
              <EmptyState
                icon={<ClipboardList className="h-5 w-5" />}
                title="No stock movements recorded"
                description="Stock adjustments, PO receipts, and scanner scans appear here."
              />
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-gs-border text-gs-subtle">
                      <th className="pb-2.5 pr-4 font-semibold">Timestamp</th>
                      <th className="pb-2.5 pr-4 font-semibold">SKU</th>
                      <th className="pb-2.5 pr-4 font-semibold">Type</th>
                      <th className="pb-2.5 pr-4 font-semibold text-right">Delta</th>
                      <th className="pb-2.5 pr-4 font-semibold text-right">Before &rarr; After</th>
                      <th className="pb-2.5 pr-4 font-semibold">Reference &amp; Reason</th>
                      <th className="pb-2.5 font-semibold">Actor</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gs-border">
                    {movements.map((m) => (
                      <tr key={m.id} className="hover:bg-gs-muted/40">
                        <td className="py-3 pr-4 text-gs-subtle">{formatDate(m.createdAt)}</td>
                        <td className="py-3 pr-4">
                          <span className="font-mono font-semibold text-gs-primary">
                            {m.skuCode}
                          </span>
                          <div className="text-[11px] text-gs-subtle">{m.skuName}</div>
                        </td>
                        <td className="py-3 pr-4">
                          <Badge
                            tone={
                              m.movementType === "in"
                                ? "success"
                                : m.movementType === "out"
                                  ? "warning"
                                  : "accent"
                            }
                          >
                            {m.movementType.toUpperCase()}
                          </Badge>
                        </td>
                        <td className="py-3 pr-4 text-right font-mono font-bold">
                          {m.quantityDelta >= 0 ? `+${m.quantityDelta}` : m.quantityDelta}
                        </td>
                        <td className="py-3 pr-4 text-right font-mono text-gs-subtle">
                          {m.previousQty} &rarr; <strong className="text-gs-text">{m.newQty}</strong>
                        </td>
                        <td className="py-3 pr-4">
                          <span className="font-mono text-[11px] text-gs-subtle">
                            {m.referenceType}
                            {m.referenceId ? `:${m.referenceId}` : ""}
                          </span>
                          <div className="text-gs-text">{m.reason}</div>
                        </td>
                        <td className="py-3 font-mono text-[11px] text-gs-subtle">{m.actorEmail}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        )}

        {/* PURCHASE ORDERS & SUPPLIERS TAB */}
        {activeTab === "orders" && (
          <div className="space-y-6">
            <Card className="p-5 space-y-4">
              <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                <div>
                  <h2 className="text-base font-semibold text-gs-text">
                    Supplier Purchase Orders
                  </h2>
                  <p className="text-xs text-gs-subtle">
                    Workflow: Draft &rarr; Ordered &rarr; Received (automatically increments SKU stock
                    &amp; resolves low-stock alerts)
                  </p>
                </div>
                {canEdit && (
                  <div className="flex items-center gap-2">
                    <Button variant="secondary" onClick={() => setSupplierModalOpen(true)}>
                      <Plus className="h-4 w-4" />
                      Add Supplier
                    </Button>
                    <Button
                      onClick={() => {
                        setPoForm({
                          supplierId: suppliers[0]?.id ?? "",
                          expectedDate: new Date(Date.now() + 7 * 86400 * 1000)
                            .toISOString()
                            .slice(0, 10),
                          notes: "",
                          items: [{ skuId: skus[0]?.id ?? "", quantity: 20 }]
                        });
                        setPoModalOpen(true);
                      }}
                    >
                      <ShoppingCart className="h-4 w-4" />
                      New Purchase Order
                    </Button>
                  </div>
                )}
              </div>

              {orders.length === 0 ? (
                <EmptyState
                  icon={<PackageCheck className="h-5 w-5" />}
                  title="No purchase orders yet"
                  description="Create a draft purchase order to replenish warehouse stock from a supplier."
                />
              ) : (
                <div className="space-y-3">
                  {orders.map((po) => (
                    <div
                      key={po.id}
                      className="rounded-xl border border-gs-border bg-gs-bg/60 p-4 space-y-3"
                    >
                      <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                        <div>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-sm font-bold text-gs-primary">
                              {po.poNumber}
                            </span>
                            <Badge tone={PO_TONE[po.status]}>{po.status.toUpperCase()}</Badge>
                            <span className="text-xs font-medium text-gs-text">
                              {po.supplierName}
                            </span>
                          </div>
                          <p className="mt-1 text-xs text-gs-subtle">
                            Total: <strong className="text-gs-text">{formatCurrency(po.totalCents)}</strong>
                            {po.expectedDate && ` · Expected: ${po.expectedDate}`}
                            {po.notes && ` · ${po.notes}`}
                          </p>
                        </div>

                        {canEdit && (
                          <div className="flex flex-wrap items-center gap-2">
                            {po.status === "draft" && (
                              <>
                                <Button
                                  size="sm"
                                  onClick={() => handleTransitionPo(po, "ordered")}
                                >
                                  Place Order
                                </Button>
                                <Button
                                  size="sm"
                                  variant="danger"
                                  onClick={() => handleTransitionPo(po, "cancelled")}
                                >
                                  Cancel
                                </Button>
                              </>
                            )}
                            {po.status === "ordered" && (
                              <>
                                <Button
                                  size="sm"
                                  onClick={() => handleTransitionPo(po, "received")}
                                >
                                  <PackageCheck className="h-3.5 w-3.5" />
                                  Mark Received
                                </Button>
                                <Button
                                  size="sm"
                                  variant="danger"
                                  onClick={() => handleTransitionPo(po, "cancelled")}
                                >
                                  Cancel
                                </Button>
                              </>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="rounded-lg border border-gs-border bg-gs-surface p-3">
                        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                          {po.items.map((item) => (
                            <div
                              key={item.id}
                              className="flex items-center justify-between rounded-md bg-gs-muted/50 px-2.5 py-1.5 text-xs"
                            >
                              <div>
                                <span className="font-mono font-semibold text-gs-text">
                                  {item.skuCode}
                                </span>
                                <span className="ml-1.5 text-gs-subtle">x{item.quantity}</span>
                              </div>
                              <span className="font-mono font-medium text-gs-text">
                                {formatCurrency(item.lineTotalCents)}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>

            {/* Suppliers Directory */}
            <Card className="p-5 space-y-3">
              <h3 className="text-sm font-semibold text-gs-text">Approved Suppliers Directory</h3>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {suppliers.map((sup) => (
                  <div
                    key={sup.id}
                    className="rounded-xl border border-gs-border bg-gs-bg/60 p-3.5 text-xs space-y-1"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-mono font-semibold text-gs-primary">{sup.code}</span>
                      <Badge tone="neutral">{sup.leadTimeDays}d lead</Badge>
                    </div>
                    <p className="text-sm font-semibold text-gs-text">{sup.name}</p>
                    <p className="text-gs-subtle">
                      {sup.contactName || "Procurement Desk"} · {sup.paymentTerms}
                    </p>
                    {sup.contactEmail && (
                      <p className="font-mono text-[11px] text-gs-subtle">{sup.contactEmail}</p>
                    )}
                  </div>
                ))}
              </div>
            </Card>
          </div>
        )}

        {/* SCANNER WEBHOOKS TAB */}
        {activeTab === "webhooks" && (
          <div className="grid gap-6 lg:grid-cols-5">
            <Card className="p-5 space-y-4 lg:col-span-2">
              <div className="flex items-center gap-2">
                <ScanBarcode className="h-4 w-4 text-gs-primary" />
                <h2 className="text-sm font-semibold text-gs-text">
                  HMAC-SHA256 Scanner Webhook Tester
                </h2>
              </div>
              <p className="text-xs text-gs-subtle">
                Signs a barcode scanner event server-side with <code className="font-mono">X-GS-Signature</code>{" "}
                and <code className="font-mono">X-GS-Timestamp</code> and dispatches it through{" "}
                <code className="font-mono">POST /api/webhooks/scanner</code>.
              </p>

              <form onSubmit={handleSimulateScanner} className="space-y-3">
                <Input
                  label="Scanner Terminal ID"
                  required
                  value={scannerForm.scannerId}
                  onChange={(e) => setScannerForm((f) => ({ ...f, scannerId: e.target.value }))}
                />
                <Select
                  label="Scanner Action"
                  value={scannerForm.action}
                  onChange={(e) =>
                    setScannerForm((f) => ({
                      ...f,
                      action: e.target.value as "scan_in" | "scan_out" | "cycle_count"
                    }))
                  }
                >
                  <option value="scan_in">scan_in (Receiving Dock +)</option>
                  <option value="scan_out">scan_out (Dispatch Pick -)</option>
                  <option value="cycle_count">cycle_count (Exact Audit Set)</option>
                </Select>
                <Select
                  label="Target SKU"
                  value={scannerForm.skuCode}
                  onChange={(e) => setScannerForm((f) => ({ ...f, skuCode: e.target.value }))}
                >
                  {skus.map((s) => (
                    <option key={s.id} value={s.skuCode}>
                      {s.skuCode} — {s.name} (Qty: {s.stockQty})
                    </option>
                  ))}
                </Select>
                <Input
                  label="Quantity"
                  type="number"
                  min={0}
                  required
                  value={scannerForm.quantity}
                  onChange={(e) => setScannerForm((f) => ({ ...f, quantity: e.target.value }))}
                />
                <Input
                  label="Scan Note"
                  value={scannerForm.note}
                  onChange={(e) => setScannerForm((f) => ({ ...f, note: e.target.value }))}
                />
                <Button type="submit" disabled={!canEdit || skus.length === 0} className="w-full">
                  <Webhook className="h-4 w-4" />
                  {canEdit ? "Sign & Dispatch Scanner Webhook" : "Editor/Admin Role Required"}
                </Button>
              </form>

              {lastWebhookResult && (
                <pre className="max-h-56 overflow-auto rounded-xl border border-gs-border bg-gs-bg p-3 font-mono text-[11px] text-gs-text">
                  {lastWebhookResult}
                </pre>
              )}
            </Card>

            <Card className="p-5 space-y-4 lg:col-span-3">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-gs-text">
                    Webhook Verification &amp; Delivery Log
                  </h2>
                  <p className="text-xs text-gs-subtle">
                    Audit log of inbound scanner payloads and outbound low-stock alert events
                  </p>
                </div>
                <Badge tone="neutral">{webhookEvents.length} Events</Badge>
              </div>

              {webhookEvents.length === 0 ? (
                <EmptyState
                  icon={<Webhook className="h-5 w-5" />}
                  title="No webhook events yet"
                  description="Dispatch a test scan or trigger a low-stock alert to inspect signed webhook logs."
                />
              ) : (
                <div className="space-y-2.5 max-h-[520px] overflow-y-auto pr-1">
                  {webhookEvents.map((ev) => (
                    <div
                      key={ev.id}
                      className="rounded-xl border border-gs-border bg-gs-bg/60 p-3 text-xs space-y-2"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Badge tone={ev.direction === "inbound" ? "primary" : "accent"}>
                            {ev.direction.toUpperCase()}
                          </Badge>
                          <span className="font-mono font-semibold text-gs-text">
                            {ev.eventType}
                          </span>
                          <Badge tone={ev.signatureValid ? "success" : "danger"}>
                            {ev.signatureValid ? "HMAC VALID" : "HMAC REJECTED"}
                          </Badge>
                        </div>
                        <span className="font-mono text-[11px] text-gs-subtle">
                          HTTP {ev.statusCode} · {formatDate(ev.createdAt)}
                        </span>
                      </div>
                      <pre className="overflow-x-auto rounded-lg bg-gs-surface p-2 font-mono text-[11px] text-gs-subtle">
                        {JSON.stringify({ payload: ev.payload, response: ev.response })}
                      </pre>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </div>
        )}

        {/* RBAC & ACCESS TAB */}
        {activeTab === "access" && (
          <Card className="p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-gs-text">
                  Role-Based Access Control (RBAC)
                </h2>
                <p className="text-xs text-gs-subtle">
                  Fail-closed authorization enforced on every API boundary: Admin &gt; Editor &gt;
                  Viewer
                </p>
              </div>
              <Badge tone={ROLE_TONE[user.role]}>Your role: {user.role.toUpperCase()}</Badge>
            </div>

            <div className="grid gap-3 md:grid-cols-3">
              <div className="rounded-xl border border-gs-border bg-gs-bg/60 p-3.5 text-xs">
                <Badge tone="neutral">VIEWER</Badge>
                <p className="mt-2 text-gs-subtle">
                  Read-only access to SKU catalog, stock movements, alerts, purchase orders, and
                  webhook event logs.
                </p>
              </div>
              <div className="rounded-xl border border-gs-border bg-gs-bg/60 p-3.5 text-xs">
                <Badge tone="primary">EDITOR</Badge>
                <p className="mt-2 text-gs-subtle">
                  Create/update SKUs and suppliers, record stock movements, acknowledge alerts, and
                  create/order/receive purchase orders.
                </p>
              </div>
              <div className="rounded-xl border border-gs-border bg-gs-bg/60 p-3.5 text-xs">
                <Badge tone="accent">ADMIN</Badge>
                <p className="mt-2 text-gs-subtle">
                  Full operational control including SKU deletion and promoting/demoting user roles.
                </p>
              </div>
            </div>

            {isAdmin ? (
              <div className="overflow-x-auto pt-2">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-gs-border text-gs-subtle">
                      <th className="pb-2.5 pr-4 font-semibold">User</th>
                      <th className="pb-2.5 pr-4 font-semibold">Email</th>
                      <th className="pb-2.5 pr-4 font-semibold">Role</th>
                      <th className="pb-2.5 font-semibold text-right">Change Role</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gs-border">
                    {usersList.map((u) => (
                      <tr key={u.id}>
                        <td className="py-3 pr-4 font-medium text-gs-text">{u.name}</td>
                        <td className="py-3 pr-4 font-mono text-gs-subtle">{u.email}</td>
                        <td className="py-3 pr-4">
                          <Badge tone={ROLE_TONE[u.role]}>{u.role.toUpperCase()}</Badge>
                        </td>
                        <td className="py-3 text-right">
                          <select
                            aria-label={`Role for ${u.email}`}
                            value={u.role}
                            onChange={(e) => handleRoleChange(u.id, e.target.value as UserRole)}
                            className="rounded-lg border border-gs-border bg-gs-bg px-2.5 py-1 text-xs text-gs-text"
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
            ) : (
              <EmptyState
                icon={<Users className="h-5 w-5" />}
                title="Administrator privilege required"
                description="Sign in with an admin account to list workspace users and assign roles."
              />
            )}
          </Card>
        )}
      </main>

      {/* CREATE / EDIT SKU MODAL */}
      <Modal
        open={skuModalOpen}
        title={editingSku ? `Edit SKU: ${editingSku.skuCode}` : "Create Product SKU"}
        onClose={() => setSkuModalOpen(false)}
      >
        <form onSubmit={handleSaveSku} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="SKU Code"
              required
              placeholder="SKU-MTR-500"
              value={skuForm.skuCode}
              onChange={(e) => setSkuForm((f) => ({ ...f, skuCode: e.target.value }))}
            />
            <Input
              label="Category"
              required
              value={skuForm.category}
              onChange={(e) => setSkuForm((f) => ({ ...f, category: e.target.value }))}
            />
          </div>
          <Input
            label="Product Name"
            required
            placeholder="Industrial Stepper Motor NEMA 23"
            value={skuForm.name}
            onChange={(e) => setSkuForm((f) => ({ ...f, name: e.target.value }))}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="Warehouse Bin"
              required
              value={skuForm.binLocation}
              onChange={(e) => setSkuForm((f) => ({ ...f, binLocation: e.target.value }))}
            />
            <Select
              label="Preferred Supplier"
              value={skuForm.supplierId}
              onChange={(e) => setSkuForm((f) => ({ ...f, supplierId: e.target.value }))}
            >
              <option value="">None</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </Select>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="Unit Cost ($)"
              type="number"
              step="0.01"
              min="0"
              required
              value={skuForm.unitCostDollars}
              onChange={(e) => setSkuForm((f) => ({ ...f, unitCostDollars: e.target.value }))}
            />
            <Input
              label="Sell Price ($)"
              type="number"
              step="0.01"
              min="0"
              required
              value={skuForm.sellPriceDollars}
              onChange={(e) => setSkuForm((f) => ({ ...f, sellPriceDollars: e.target.value }))}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            {!editingSku && (
              <Input
                label="Opening Qty"
                type="number"
                min="0"
                required
                value={skuForm.stockQty}
                onChange={(e) => setSkuForm((f) => ({ ...f, stockQty: e.target.value }))}
              />
            )}
            <Input
              label="Reorder Point"
              type="number"
              min="0"
              required
              value={skuForm.reorderPoint}
              onChange={(e) => setSkuForm((f) => ({ ...f, reorderPoint: e.target.value }))}
            />
            <Input
              label="Reorder Qty"
              type="number"
              min="1"
              required
              value={skuForm.reorderQty}
              onChange={(e) => setSkuForm((f) => ({ ...f, reorderQty: e.target.value }))}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setSkuModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">{editingSku ? "Save Changes" : "Create SKU"}</Button>
          </div>
        </form>
      </Modal>

      {/* STOCK MOVEMENT MODAL */}
      <Modal
        open={moveModalOpen}
        title="Record Stock Adjustment"
        onClose={() => setMoveModalOpen(false)}
      >
        <form onSubmit={handleRecordMovement} className="space-y-3">
          <Select
            label="Product SKU"
            value={moveForm.skuId}
            onChange={(e) => setMoveForm((f) => ({ ...f, skuId: e.target.value }))}
          >
            {skus.map((s) => (
              <option key={s.id} value={s.id}>
                {s.skuCode} — {s.name} (On hand: {s.stockQty})
              </option>
            ))}
          </Select>
          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              label="Movement Type"
              value={moveForm.movementType}
              onChange={(e) =>
                setMoveForm((f) => ({ ...f, movementType: e.target.value as MovementType }))
              }
            >
              <option value="in">IN (Add Stock)</option>
              <option value="out">OUT (Deduct Stock)</option>
              <option value="audit">AUDIT (Set Exact Count)</option>
            </Select>
            <Input
              label={moveForm.movementType === "audit" ? "Counted Quantity" : "Quantity"}
              type="number"
              min={moveForm.movementType === "audit" ? 0 : 1}
              required
              value={moveForm.quantity}
              onChange={(e) => setMoveForm((f) => ({ ...f, quantity: e.target.value }))}
            />
          </div>
          <Input
            label="Reference ID (Optional)"
            placeholder="CYCLE-2026-W49"
            value={moveForm.referenceId}
            onChange={(e) => setMoveForm((f) => ({ ...f, referenceId: e.target.value }))}
          />
          <Input
            label="Reason"
            required
            value={moveForm.reason}
            onChange={(e) => setMoveForm((f) => ({ ...f, reason: e.target.value }))}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setMoveModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">Commit Movement</Button>
          </div>
        </form>
      </Modal>

      {/* CREATE PURCHASE ORDER MODAL */}
      <Modal
        open={poModalOpen}
        title="Create Draft Purchase Order"
        onClose={() => setPoModalOpen(false)}
        maxWidth="max-w-xl"
      >
        <form onSubmit={handleCreatePo} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Select
              label="Supplier"
              required
              value={poForm.supplierId}
              onChange={(e) => setPoForm((f) => ({ ...f, supplierId: e.target.value }))}
            >
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.code})
                </option>
              ))}
            </Select>
            <Input
              label="Expected Delivery Date"
              type="date"
              value={poForm.expectedDate}
              onChange={(e) => setPoForm((f) => ({ ...f, expectedDate: e.target.value }))}
            />
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-gs-subtle">Order Line Items</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() =>
                  setPoForm((f) => ({
                    ...f,
                    items: [...f.items, { skuId: skus[0]?.id ?? "", quantity: 10 }]
                  }))
                }
              >
                <Plus className="h-3.5 w-3.5" />
                Add Line
              </Button>
            </div>
            {poForm.items.map((item, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2">
                <div className="col-span-8">
                  <select
                    value={item.skuId}
                    onChange={(e) => {
                      const next = [...poForm.items];
                      next[idx] = { ...next[idx], skuId: e.target.value };
                      setPoForm((f) => ({ ...f, items: next }));
                    }}
                    className="w-full rounded-lg border border-gs-border bg-gs-bg px-3 py-2 text-xs text-gs-text"
                  >
                    {skus.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.skuCode} — {s.name} ({formatCurrency(s.unitCostCents)})
                      </option>
                    ))}
                  </select>
                </div>
                <div className="col-span-3">
                  <input
                    type="number"
                    min={1}
                    value={item.quantity}
                    onChange={(e) => {
                      const next = [...poForm.items];
                      next[idx] = { ...next[idx], quantity: Number(e.target.value) };
                      setPoForm((f) => ({ ...f, items: next }));
                    }}
                    className="w-full rounded-lg border border-gs-border bg-gs-bg px-3 py-2 text-xs text-gs-text"
                  />
                </div>
                <div className="col-span-1 flex items-center justify-center">
                  {poForm.items.length > 1 && (
                    <button
                      type="button"
                      onClick={() =>
                        setPoForm((f) => ({
                          ...f,
                          items: f.items.filter((_, i) => i !== idx)
                        }))
                      }
                      className="text-rose-500 hover:text-rose-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <Input
            label="Order Notes"
            placeholder="Priority replenishment for Q4 demand"
            value={poForm.notes}
            onChange={(e) => setPoForm((f) => ({ ...f, notes: e.target.value }))}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setPoModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">Create Draft PO</Button>
          </div>
        </form>
      </Modal>

      {/* ADD SUPPLIER MODAL */}
      <Modal
        open={supplierModalOpen}
        title="Register Approved Supplier"
        onClose={() => setSupplierModalOpen(false)}
      >
        <form onSubmit={handleCreateSupplier} className="space-y-3">
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="Supplier Code"
              required
              placeholder="SUP-TITAN"
              value={supplierForm.code}
              onChange={(e) => setSupplierForm((f) => ({ ...f, code: e.target.value }))}
            />
            <Input
              label="Lead Time (Days)"
              type="number"
              min="0"
              required
              value={supplierForm.leadTimeDays}
              onChange={(e) => setSupplierForm((f) => ({ ...f, leadTimeDays: e.target.value }))}
            />
          </div>
          <Input
            label="Company Name"
            required
            placeholder="Titan Automation Supply"
            value={supplierForm.name}
            onChange={(e) => setSupplierForm((f) => ({ ...f, name: e.target.value }))}
          />
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="Contact Name"
              value={supplierForm.contactName}
              onChange={(e) => setSupplierForm((f) => ({ ...f, contactName: e.target.value }))}
            />
            <Input
              label="Contact Email"
              type="email"
              value={supplierForm.contactEmail}
              onChange={(e) => setSupplierForm((f) => ({ ...f, contactEmail: e.target.value }))}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Input
              label="Phone"
              value={supplierForm.phone}
              onChange={(e) => setSupplierForm((f) => ({ ...f, phone: e.target.value }))}
            />
            <Input
              label="Payment Terms"
              value={supplierForm.paymentTerms}
              onChange={(e) => setSupplierForm((f) => ({ ...f, paymentTerms: e.target.value }))}
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setSupplierModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit">Save Supplier</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
