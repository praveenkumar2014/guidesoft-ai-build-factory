import type {
  DashboardMetrics,
  LowStockAlert,
  MovementType,
  PublicUser,
  PurchaseOrder,
  Sku,
  StockMovement,
  Supplier,
  UserRole,
  WebhookEvent
} from "../../../backend/shared/types.ts";

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const TOKEN_STORAGE_KEY = "gs_inventory_erp_token";

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(init.headers);
  if (!headers.has("Content-Type") && init.body) {
    headers.set("Content-Type", "application/json");
  }
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const res = await fetch(path, { ...init, headers });
  const text = await res.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) {
    const msg =
      typeof data.error === "string"
        ? data.error
        : typeof data.message === "string"
          ? data.message
          : `Request failed with status ${res.status}`;
    throw new ApiError(res.status, msg);
  }
  return data as T;
}

export const apiClient = {
  register: (payload: { email: string; name: string; password: string }) =>
    request<{ token: string; user: PublicUser }>("/api/auth/register", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  login: (payload: { email: string; password: string }) =>
    request<{ token: string; user: PublicUser }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  me: () => request<{ user: PublicUser }>("/api/auth/me"),

  listUsers: () => request<{ users: PublicUser[] }>("/api/users"),

  updateUserRole: (id: string, role: UserRole) =>
    request<{ user: PublicUser }>(`/api/users/${encodeURIComponent(id)}/role`, {
      method: "PATCH",
      body: JSON.stringify({ role })
    }),

  getDashboard: () => request<{ metrics: DashboardMetrics }>("/api/dashboard"),

  listSuppliers: () => request<{ suppliers: Supplier[] }>("/api/suppliers"),

  createSupplier: (payload: {
    code: string;
    name: string;
    contactName?: string;
    contactEmail?: string;
    phone?: string;
    leadTimeDays?: number;
    paymentTerms?: string;
  }) =>
    request<{ supplier: Supplier }>("/api/suppliers", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  listSkus: (params?: { category?: string; lowStockOnly?: boolean; search?: string }) => {
    const qs = new URLSearchParams();
    if (params?.category) qs.set("category", params.category);
    if (params?.lowStockOnly) qs.set("lowStockOnly", "true");
    if (params?.search) qs.set("search", params.search);
    const suffix = qs.toString() ? `?${qs.toString()}` : "";
    return request<{ skus: Sku[] }>(`/api/skus${suffix}`);
  },

  createSku: (payload: {
    skuCode: string;
    name: string;
    description?: string;
    category: string;
    binLocation?: string;
    unitCostCents: number;
    sellPriceCents: number;
    stockQty?: number;
    reorderPoint?: number;
    reorderQty?: number;
    supplierId?: string | null;
  }) =>
    request<{ sku: Sku }>("/api/skus", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  updateSku: (
    id: string,
    payload: Partial<{
      skuCode: string;
      name: string;
      description: string;
      category: string;
      binLocation: string;
      unitCostCents: number;
      sellPriceCents: number;
      reorderPoint: number;
      reorderQty: number;
      supplierId: string | null;
      isActive: boolean;
    }>
  ) =>
    request<{ sku: Sku }>(`/api/skus/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(payload)
    }),

  deleteSku: (id: string) =>
    request<{ deleted: boolean; id: string }>(`/api/skus/${encodeURIComponent(id)}`, {
      method: "DELETE"
    }),

  listMovements: (skuId?: string) => {
    const suffix = skuId ? `?skuId=${encodeURIComponent(skuId)}` : "";
    return request<{ movements: StockMovement[] }>(`/api/movements${suffix}`);
  },

  recordMovement: (payload: {
    skuId: string;
    movementType: MovementType;
    quantity: number;
    referenceType?: string;
    referenceId?: string;
    reason: string;
  }) =>
    request<{ movement: StockMovement; sku: Sku }>("/api/movements", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  listAlerts: () => request<{ alerts: LowStockAlert[] }>("/api/alerts"),

  acknowledgeAlert: (id: string) =>
    request<{ alert: LowStockAlert }>(`/api/alerts/${encodeURIComponent(id)}/acknowledge`, {
      method: "POST"
    }),

  listPurchaseOrders: () => request<{ purchaseOrders: PurchaseOrder[] }>("/api/purchase-orders"),

  createPurchaseOrder: (payload: {
    supplierId: string;
    expectedDate?: string;
    notes?: string;
    items: { skuId: string; quantity: number; unitCostCents?: number }[];
  }) =>
    request<{ purchaseOrder: PurchaseOrder }>("/api/purchase-orders", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  transitionPurchaseOrder: (id: string, status: "ordered" | "received" | "cancelled", notes?: string) =>
    request<{ purchaseOrder: PurchaseOrder }>(
      `/api/purchase-orders/${encodeURIComponent(id)}/transition`,
      {
        method: "POST",
        body: JSON.stringify({ status, notes })
      }
    ),

  simulateScannerWebhook: (payload: {
    scannerId: string;
    action: "scan_in" | "scan_out" | "cycle_count";
    skuCode: string;
    quantity: number;
    note?: string;
  }) =>
    request<{
      accepted: boolean;
      skuCode: string;
      previousQty: number;
      newQty: number;
      movementType: MovementType;
      signedHeaders: Record<string, string>;
    }>("/api/webhooks/scanner/simulate", {
      method: "POST",
      body: JSON.stringify(payload)
    }),

  listWebhookEvents: () => request<{ events: WebhookEvent[] }>("/api/webhooks/events")
};
