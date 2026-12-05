export type UserRole = "admin" | "editor" | "viewer";

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  isActive: boolean;
  createdAt: string;
}

export interface JwtClaims {
  sub: string;
  email: string;
  name: string;
  role: UserRole;
  iat: number;
  exp: number;
}

export interface Supplier {
  id: string;
  code: string;
  name: string;
  contactName: string;
  contactEmail: string;
  phone: string;
  leadTimeDays: number;
  paymentTerms: string;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Sku {
  id: string;
  skuCode: string;
  name: string;
  description: string;
  category: string;
  binLocation: string;
  unitCostCents: number;
  sellPriceCents: number;
  stockQty: number;
  reorderPoint: number;
  reorderQty: number;
  supplierId: string | null;
  supplierName?: string | null;
  isActive: boolean;
  isLowStock: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export type MovementType = "in" | "out" | "audit";

export interface StockMovement {
  id: string;
  skuId: string;
  skuCode?: string;
  skuName?: string;
  movementType: MovementType;
  quantityDelta: number;
  previousQty: number;
  newQty: number;
  referenceType: string;
  referenceId: string;
  reason: string;
  actorId: string | null;
  actorEmail: string;
  createdAt: string;
}

export type AlertStatus = "open" | "acknowledged" | "resolved";

export interface LowStockAlert {
  id: string;
  skuId: string;
  skuCode: string;
  skuName: string;
  currentQty: number;
  reorderPoint: number;
  status: AlertStatus;
  acknowledgedBy: string | null;
  acknowledgedAt: string | null;
  resolvedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export type PurchaseOrderStatus = "draft" | "ordered" | "received" | "cancelled";

export interface PurchaseOrderItem {
  id: string;
  poId: string;
  skuId: string;
  skuCode?: string;
  skuName?: string;
  quantity: number;
  unitCostCents: number;
  lineTotalCents: number;
}

export interface PurchaseOrder {
  id: string;
  poNumber: string;
  supplierId: string;
  supplierName?: string;
  status: PurchaseOrderStatus;
  expectedDate: string;
  notes: string;
  totalCents: number;
  items: PurchaseOrderItem[];
  createdBy: string | null;
  orderedAt: string | null;
  receivedAt: string | null;
  cancelledAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookEvent {
  id: string;
  direction: "inbound" | "outbound";
  eventType: string;
  idempotencyKey: string | null;
  scannerId: string;
  signatureValid: boolean;
  statusCode: number;
  payload: Record<string, unknown>;
  response: Record<string, unknown>;
  createdAt: string;
}

export interface DashboardMetrics {
  totalSkus: number;
  totalUnitsOnHand: number;
  inventoryValueCents: number;
  lowStockCount: number;
  openAlertsCount: number;
  activePurchaseOrdersCount: number;
  recentMovementsCount: number;
}
