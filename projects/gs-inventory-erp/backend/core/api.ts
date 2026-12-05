import crypto from "node:crypto";
import { api, APIError, type Header, type Query } from "encore.dev/api";
import { requireAuth } from "../auth/api.ts";
import { erpDb, inventoryEventsTopic, lowStockAlertsTopic } from "./db.ts";
import {
  supplierCreateSchema,
  supplierUpdateSchema,
  skuCreateSchema,
  skuUpdateSchema,
  stockMovementSchema,
  purchaseOrderCreateSchema,
  purchaseOrderTransitionSchema,
  formatZodError
} from "../shared/validation.ts";
import type {
  AlertStatus,
  DashboardMetrics,
  LowStockAlert,
  MovementType,
  PurchaseOrder,
  PurchaseOrderItem,
  PurchaseOrderStatus,
  Sku,
  StockMovement,
  Supplier
} from "../shared/types.ts";

interface AuthHeader {
  authorization?: Header<"Authorization">;
}

interface SkuRow {
  id: string;
  sku_code: string;
  name: string;
  description: string;
  category: string;
  bin_location: string;
  unit_cost_cents: number;
  sell_price_cents: number;
  stock_qty: number;
  reorder_point: number;
  reorder_qty: number;
  supplier_id: string | null;
  supplier_name: string | null;
  is_active: boolean;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

function mapSkuRow(row: SkuRow): Sku {
  return {
    id: row.id,
    skuCode: row.sku_code,
    name: row.name,
    description: row.description,
    category: row.category,
    binLocation: row.bin_location,
    unitCostCents: row.unit_cost_cents,
    sellPriceCents: row.sell_price_cents,
    stockQty: row.stock_qty,
    reorderPoint: row.reorder_point,
    reorderQty: row.reorder_qty,
    supplierId: row.supplier_id,
    supplierName: row.supplier_name,
    isActive: row.is_active,
    isLowStock: row.stock_qty <= row.reorder_point,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

async function syncLowStockAlert(
  tx: Pick<typeof erpDb, "queryRow" | "exec">,
  sku: { id: string; skuCode: string; name: string; stockQty: number; reorderPoint: number }
): Promise<void> {
  const now = new Date().toISOString();
  const existingOpen = await tx.queryRow<{ id: string }>`
    SELECT id FROM low_stock_alerts
    WHERE sku_id = ${sku.id} AND status IN ('open', 'acknowledged')
    ORDER BY created_at DESC LIMIT 1
  `;

  if (sku.stockQty <= sku.reorderPoint) {
    if (existingOpen) {
      await tx.exec`
        UPDATE low_stock_alerts
        SET current_qty = ${sku.stockQty}, reorder_point = ${sku.reorderPoint},
            sku_code = ${sku.skuCode}, sku_name = ${sku.name}, updated_at = ${now}
        WHERE id = ${existingOpen.id}
      `;
    } else {
      const alertId = crypto.randomUUID();
      await tx.exec`
        INSERT INTO low_stock_alerts
          (id, sku_id, sku_code, sku_name, current_qty, reorder_point, status, created_at, updated_at)
        VALUES
          (${alertId}, ${sku.id}, ${sku.skuCode}, ${sku.name}, ${sku.stockQty}, ${sku.reorderPoint}, 'open', ${now}, ${now})
      `;
      await lowStockAlertsTopic.publish({
        alertId,
        skuId: sku.id,
        skuCode: sku.skuCode,
        skuName: sku.name,
        currentQty: sku.stockQty,
        reorderPoint: sku.reorderPoint,
        status: "open",
        occurredAt: now
      });
    }
  } else if (existingOpen) {
    await tx.exec`
      UPDATE low_stock_alerts
      SET status = 'resolved', current_qty = ${sku.stockQty}, resolved_at = ${now}, updated_at = ${now}
      WHERE id = ${existingOpen.id}
    `;
  }
}

export const health = api(
  { expose: true, method: "GET", path: "/api/health" },
  async (): Promise<{ status: string; service: string; timestamp: string }> => {
    await erpDb.queryRow`SELECT 1 AS ok`;
    return {
      status: "ok",
      service: "gs-inventory-erp",
      timestamp: new Date().toISOString()
    };
  }
);

export const getDashboard = api(
  { expose: true, method: "GET", path: "/api/dashboard" },
  async (req: AuthHeader): Promise<{ metrics: DashboardMetrics }> => {
    requireAuth(req.authorization, "viewer");
    const skuStats = await erpDb.queryRow<{
      total_skus: number;
      total_units: number;
      inventory_value_cents: number;
      low_stock_count: number;
    }>`
      SELECT
        COUNT(*)::int AS total_skus,
        COALESCE(SUM(stock_qty), 0)::int AS total_units,
        COALESCE(SUM(stock_qty * unit_cost_cents), 0)::bigint::int AS inventory_value_cents,
        COUNT(*) FILTER (WHERE stock_qty <= reorder_point)::int AS low_stock_count
      FROM skus WHERE is_active = TRUE
    `;
    const alertRow = await erpDb.queryRow<{ open_count: number }>`
      SELECT COUNT(*)::int AS open_count FROM low_stock_alerts WHERE status = 'open'
    `;
    const poRow = await erpDb.queryRow<{ active_count: number }>`
      SELECT COUNT(*)::int AS active_count FROM purchase_orders WHERE status IN ('draft', 'ordered')
    `;
    const moveRow = await erpDb.queryRow<{ move_count: number }>`
      SELECT COUNT(*)::int AS move_count FROM stock_movements
    `;

    return {
      metrics: {
        totalSkus: skuStats?.total_skus ?? 0,
        totalUnitsOnHand: skuStats?.total_units ?? 0,
        inventoryValueCents: skuStats?.inventory_value_cents ?? 0,
        lowStockCount: skuStats?.low_stock_count ?? 0,
        openAlertsCount: alertRow?.open_count ?? 0,
        activePurchaseOrdersCount: poRow?.active_count ?? 0,
        recentMovementsCount: moveRow?.move_count ?? 0
      }
    };
  }
);

export const listSuppliers = api(
  { expose: true, method: "GET", path: "/api/suppliers" },
  async (req: AuthHeader): Promise<{ suppliers: Supplier[] }> => {
    requireAuth(req.authorization, "viewer");
    const suppliers: Supplier[] = [];
    for await (const r of erpDb.query<{
      id: string;
      code: string;
      name: string;
      contact_name: string;
      contact_email: string;
      phone: string;
      lead_time_days: number;
      payment_terms: string;
      is_active: boolean;
      created_at: string;
      updated_at: string;
    }>`
      SELECT id, code, name, contact_name, contact_email, phone, lead_time_days,
             payment_terms, is_active, created_at::text, updated_at::text
      FROM suppliers ORDER BY name ASC
    `) {
      suppliers.push({
        id: r.id,
        code: r.code,
        name: r.name,
        contactName: r.contact_name,
        contactEmail: r.contact_email,
        phone: r.phone,
        leadTimeDays: r.lead_time_days,
        paymentTerms: r.payment_terms,
        isActive: r.is_active,
        createdAt: r.created_at,
        updatedAt: r.updated_at
      });
    }
    return { suppliers };
  }
);

interface CreateSupplierReq extends AuthHeader {
  code: string;
  name: string;
  contactName?: string;
  contactEmail?: string;
  phone?: string;
  leadTimeDays?: number;
  paymentTerms?: string;
}

export const createSupplier = api(
  { expose: true, method: "POST", path: "/api/suppliers" },
  async (req: CreateSupplierReq): Promise<{ supplier: Supplier }> => {
    requireAuth(req.authorization, "editor");
    const parsed = supplierCreateSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(formatZodError(parsed.error));
    }
    const d = parsed.data;
    const code = d.code.toUpperCase();
    const existing = await erpDb.queryRow<{ id: string }>`
      SELECT id FROM suppliers WHERE code = ${code}
    `;
    if (existing) {
      throw APIError.alreadyExists(`Supplier code '${code}' already exists`);
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await erpDb.exec`
      INSERT INTO suppliers
        (id, code, name, contact_name, contact_email, phone, lead_time_days, payment_terms, is_active, created_at, updated_at)
      VALUES
        (${id}, ${code}, ${d.name}, ${d.contactName}, ${d.contactEmail}, ${d.phone}, ${d.leadTimeDays}, ${d.paymentTerms}, TRUE, ${now}, ${now})
    `;
    return {
      supplier: {
        id,
        code,
        name: d.name,
        contactName: d.contactName,
        contactEmail: d.contactEmail,
        phone: d.phone,
        leadTimeDays: d.leadTimeDays,
        paymentTerms: d.paymentTerms,
        isActive: true,
        createdAt: now,
        updatedAt: now
      }
    };
  }
);

interface ListSkusReq extends AuthHeader {
  category?: Query<string>;
  lowStockOnly?: Query<string>;
  search?: Query<string>;
}

export const listSkus = api(
  { expose: true, method: "GET", path: "/api/skus" },
  async (req: ListSkusReq): Promise<{ skus: Sku[] }> => {
    requireAuth(req.authorization, "viewer");
    const searchTerm = (req.search ?? "").trim().toLowerCase();
    const category = (req.category ?? "").trim();
    const lowOnly = req.lowStockOnly === "true";

    const skus: Sku[] = [];
    for await (const row of erpDb.query<SkuRow>`
      SELECT s.id, s.sku_code, s.name, s.description, s.category, s.bin_location,
             s.unit_cost_cents, s.sell_price_cents, s.stock_qty, s.reorder_point,
             s.reorder_qty, s.supplier_id, sup.name AS supplier_name, s.is_active,
             s.created_by, s.created_at::text, s.updated_at::text
      FROM skus s
      LEFT JOIN suppliers sup ON sup.id = s.supplier_id
      ORDER BY s.created_at DESC
    `) {
      const mapped = mapSkuRow(row);
      if (category && mapped.category.toLowerCase() !== category.toLowerCase()) continue;
      if (lowOnly && !mapped.isLowStock) continue;
      if (
        searchTerm &&
        !mapped.skuCode.toLowerCase().includes(searchTerm) &&
        !mapped.name.toLowerCase().includes(searchTerm) &&
        !mapped.binLocation.toLowerCase().includes(searchTerm)
      ) {
        continue;
      }
      skus.push(mapped);
    }
    return { skus };
  }
);

interface CreateSkuReq extends AuthHeader {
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
}

export const createSku = api(
  { expose: true, method: "POST", path: "/api/skus" },
  async (req: CreateSkuReq): Promise<{ sku: Sku }> => {
    const claims = requireAuth(req.authorization, "editor");
    const parsed = skuCreateSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(formatZodError(parsed.error));
    }
    const d = parsed.data;
    const skuCode = d.skuCode.toUpperCase();
    const existing = await erpDb.queryRow<{ id: string }>`
      SELECT id FROM skus WHERE sku_code = ${skuCode}
    `;
    if (existing) {
      throw APIError.alreadyExists(`SKU code '${skuCode}' already exists`);
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await using tx = await erpDb.begin();
    await tx.exec`
      INSERT INTO skus
        (id, sku_code, name, description, category, bin_location, unit_cost_cents, sell_price_cents,
         stock_qty, reorder_point, reorder_qty, supplier_id, is_active, created_by, created_at, updated_at)
      VALUES
        (${id}, ${skuCode}, ${d.name}, ${d.description}, ${d.category}, ${d.binLocation}, ${d.unitCostCents},
         ${d.sellPriceCents}, ${d.stockQty}, ${d.reorderPoint}, ${d.reorderQty}, ${d.supplierId}, TRUE, ${claims.sub}, ${now}, ${now})
    `;

    if (d.stockQty > 0) {
      await tx.exec`
        INSERT INTO stock_movements
          (id, sku_id, movement_type, quantity_delta, previous_qty, new_qty, reference_type, reference_id, reason, actor_id, actor_email, created_at)
        VALUES
          (${crypto.randomUUID()}, ${id}, 'in', ${d.stockQty}, 0, ${d.stockQty}, 'initial', ${skuCode}, 'Initial SKU opening stock', ${claims.sub}, ${claims.email}, ${now})
      `;
    }

    await syncLowStockAlert(tx, {
      id,
      skuCode,
      name: d.name,
      stockQty: d.stockQty,
      reorderPoint: d.reorderPoint
    });
    await tx.commit();

    const created = await erpDb.queryRow<SkuRow>`
      SELECT s.id, s.sku_code, s.name, s.description, s.category, s.bin_location,
             s.unit_cost_cents, s.sell_price_cents, s.stock_qty, s.reorder_point,
             s.reorder_qty, s.supplier_id, sup.name AS supplier_name, s.is_active,
             s.created_by, s.created_at::text, s.updated_at::text
      FROM skus s LEFT JOIN suppliers sup ON sup.id = s.supplier_id
      WHERE s.id = ${id}
    `;
    if (!created) throw APIError.internal("Failed to retrieve created SKU");
    return { sku: mapSkuRow(created) };
  }
);

interface UpdateSkuReq extends AuthHeader {
  id: string;
  skuCode?: string;
  name?: string;
  description?: string;
  category?: string;
  binLocation?: string;
  unitCostCents?: number;
  sellPriceCents?: number;
  reorderPoint?: number;
  reorderQty?: number;
  supplierId?: string | null;
  isActive?: boolean;
}

export const updateSku = api(
  { expose: true, method: "PATCH", path: "/api/skus/:id" },
  async (req: UpdateSkuReq): Promise<{ sku: Sku }> => {
    requireAuth(req.authorization, "editor");
    const parsed = skuUpdateSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(formatZodError(parsed.error));
    }
    const existing = await erpDb.queryRow<SkuRow>`
      SELECT s.*, NULL::text AS supplier_name FROM skus s WHERE s.id = ${req.id}
    `;
    if (!existing) {
      throw APIError.notFound("SKU not found");
    }
    const d = parsed.data;
    const now = new Date().toISOString();
    const nextCode = d.skuCode ? d.skuCode.toUpperCase() : existing.sku_code;
    const nextName = d.name ?? existing.name;
    const nextDesc = d.description ?? existing.description;
    const nextCat = d.category ?? existing.category;
    const nextBin = d.binLocation ?? existing.bin_location;
    const nextCost = d.unitCostCents ?? existing.unit_cost_cents;
    const nextPrice = d.sellPriceCents ?? existing.sell_price_cents;
    const nextReorderPt = d.reorderPoint ?? existing.reorder_point;
    const nextReorderQty = d.reorderQty ?? existing.reorder_qty;
    const nextSup = d.supplierId !== undefined ? d.supplierId : existing.supplier_id;
    const nextActive = d.isActive ?? existing.is_active;

    await using tx = await erpDb.begin();
    await tx.exec`
      UPDATE skus
      SET sku_code = ${nextCode}, name = ${nextName}, description = ${nextDesc}, category = ${nextCat},
          bin_location = ${nextBin}, unit_cost_cents = ${nextCost}, sell_price_cents = ${nextPrice},
          reorder_point = ${nextReorderPt}, reorder_qty = ${nextReorderQty}, supplier_id = ${nextSup},
          is_active = ${nextActive}, updated_at = ${now}
      WHERE id = ${req.id}
    `;
    await syncLowStockAlert(tx, {
      id: req.id,
      skuCode: nextCode,
      name: nextName,
      stockQty: existing.stock_qty,
      reorderPoint: nextReorderPt
    });
    await tx.commit();

    const updated = await erpDb.queryRow<SkuRow>`
      SELECT s.id, s.sku_code, s.name, s.description, s.category, s.bin_location,
             s.unit_cost_cents, s.sell_price_cents, s.stock_qty, s.reorder_point,
             s.reorder_qty, s.supplier_id, sup.name AS supplier_name, s.is_active,
             s.created_by, s.created_at::text, s.updated_at::text
      FROM skus s LEFT JOIN suppliers sup ON sup.id = s.supplier_id
      WHERE s.id = ${req.id}
    `;
    if (!updated) throw APIError.notFound("SKU not found");
    return { sku: mapSkuRow(updated) };
  }
);

interface DeleteSkuReq extends AuthHeader {
  id: string;
}

export const deleteSku = api(
  { expose: true, method: "DELETE", path: "/api/skus/:id" },
  async (req: DeleteSkuReq): Promise<{ deleted: boolean; id: string }> => {
    requireAuth(req.authorization, "admin");
    const row = await erpDb.queryRow<{ id: string }>`
      DELETE FROM skus WHERE id = ${req.id} RETURNING id
    `;
    if (!row) {
      throw APIError.notFound("SKU not found");
    }
    return { deleted: true, id: req.id };
  }
);

interface ListMovementsReq extends AuthHeader {
  skuId?: Query<string>;
}

export const listMovements = api(
  { expose: true, method: "GET", path: "/api/movements" },
  async (req: ListMovementsReq): Promise<{ movements: StockMovement[] }> => {
    requireAuth(req.authorization, "viewer");
    const movements: StockMovement[] = [];
    for await (const r of erpDb.query<{
      id: string;
      sku_id: string;
      sku_code: string;
      sku_name: string;
      movement_type: MovementType;
      quantity_delta: number;
      previous_qty: number;
      new_qty: number;
      reference_type: string;
      reference_id: string;
      reason: string;
      actor_id: string | null;
      actor_email: string;
      created_at: string;
    }>`
      SELECT m.id, m.sku_id, s.sku_code, s.name AS sku_name, m.movement_type,
             m.quantity_delta, m.previous_qty, m.new_qty, m.reference_type,
             m.reference_id, m.reason, m.actor_id, m.actor_email, m.created_at::text
      FROM stock_movements m
      JOIN skus s ON s.id = m.sku_id
      ORDER BY m.created_at DESC
      LIMIT 200
    `) {
      if (req.skuId && r.sku_id !== req.skuId) continue;
      movements.push({
        id: r.id,
        skuId: r.sku_id,
        skuCode: r.sku_code,
        skuName: r.sku_name,
        movementType: r.movement_type,
        quantityDelta: r.quantity_delta,
        previousQty: r.previous_qty,
        newQty: r.new_qty,
        referenceType: r.reference_type,
        referenceId: r.reference_id,
        reason: r.reason,
        actorId: r.actor_id,
        actorEmail: r.actor_email,
        createdAt: r.created_at
      });
    }
    return { movements };
  }
);

interface RecordMovementReq extends AuthHeader {
  skuId: string;
  movementType: MovementType;
  quantity: number;
  referenceType?: string;
  referenceId?: string;
  reason: string;
}

export const recordMovement = api(
  { expose: true, method: "POST", path: "/api/movements" },
  async (req: RecordMovementReq): Promise<{ movement: StockMovement; sku: Sku }> => {
    const claims = requireAuth(req.authorization, "editor");
    const parsed = stockMovementSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(formatZodError(parsed.error));
    }
    const d = parsed.data;
    if ((d.movementType === "in" || d.movementType === "out") && d.quantity <= 0) {
      throw APIError.invalidArgument("Quantity must be greater than 0 for 'in' and 'out' movements");
    }

    await using tx = await erpDb.begin();
    const skuRow = await tx.queryRow<SkuRow>`
      SELECT s.*, NULL::text AS supplier_name FROM skus s WHERE s.id = ${d.skuId} FOR UPDATE
    `;
    if (!skuRow) {
      throw APIError.notFound("SKU not found");
    }

    const previousQty = skuRow.stock_qty;
    let newQty = previousQty;
    let delta = 0;

    if (d.movementType === "in") {
      delta = d.quantity;
      newQty = previousQty + d.quantity;
    } else if (d.movementType === "out") {
      if (previousQty < d.quantity) {
        throw APIError.invalidArgument(
          `Insufficient stock for ${skuRow.sku_code}: available ${previousQty}, requested ${d.quantity}`
        );
      }
      delta = -d.quantity;
      newQty = previousQty - d.quantity;
    } else {
      newQty = d.quantity;
      delta = newQty - previousQty;
    }

    const now = new Date().toISOString();
    const movementId = crypto.randomUUID();
    await tx.exec`
      UPDATE skus SET stock_qty = ${newQty}, updated_at = ${now} WHERE id = ${skuRow.id}
    `;
    await tx.exec`
      INSERT INTO stock_movements
        (id, sku_id, movement_type, quantity_delta, previous_qty, new_qty, reference_type, reference_id, reason, actor_id, actor_email, created_at)
      VALUES
        (${movementId}, ${skuRow.id}, ${d.movementType}, ${delta}, ${previousQty}, ${newQty}, ${d.referenceType}, ${d.referenceId}, ${d.reason}, ${claims.sub}, ${claims.email}, ${now})
    `;

    await syncLowStockAlert(tx, {
      id: skuRow.id,
      skuCode: skuRow.sku_code,
      name: skuRow.name,
      stockQty: newQty,
      reorderPoint: skuRow.reorder_point
    });
    await tx.commit();

    await inventoryEventsTopic.publish({
      eventId: movementId,
      skuId: skuRow.id,
      skuCode: skuRow.sku_code,
      movementType: d.movementType,
      quantityDelta: delta,
      newQty,
      referenceType: d.referenceType,
      referenceId: d.referenceId,
      occurredAt: now
    });

    const updatedSku = mapSkuRow({ ...skuRow, stock_qty: newQty, updated_at: now });
    return {
      movement: {
        id: movementId,
        skuId: skuRow.id,
        skuCode: skuRow.sku_code,
        skuName: skuRow.name,
        movementType: d.movementType,
        quantityDelta: delta,
        previousQty,
        newQty,
        referenceType: d.referenceType,
        referenceId: d.referenceId,
        reason: d.reason,
        actorId: claims.sub,
        actorEmail: claims.email,
        createdAt: now
      },
      sku: updatedSku
    };
  }
);

export const listAlerts = api(
  { expose: true, method: "GET", path: "/api/alerts" },
  async (req: AuthHeader): Promise<{ alerts: LowStockAlert[] }> => {
    requireAuth(req.authorization, "viewer");
    const alerts: LowStockAlert[] = [];
    for await (const r of erpDb.query<{
      id: string;
      sku_id: string;
      sku_code: string;
      sku_name: string;
      current_qty: number;
      reorder_point: number;
      status: AlertStatus;
      acknowledged_by: string | null;
      acknowledged_at: string | null;
      resolved_at: string | null;
      created_at: string;
      updated_at: string;
    }>`
      SELECT id, sku_id, sku_code, sku_name, current_qty, reorder_point, status,
             acknowledged_by, acknowledged_at::text, resolved_at::text, created_at::text, updated_at::text
      FROM low_stock_alerts
      ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END, created_at DESC
    `) {
      alerts.push({
        id: r.id,
        skuId: r.sku_id,
        skuCode: r.sku_code,
        skuName: r.sku_name,
        currentQty: r.current_qty,
        reorderPoint: r.reorder_point,
        status: r.status,
        acknowledgedBy: r.acknowledged_by,
        acknowledgedAt: r.acknowledged_at,
        resolvedAt: r.resolved_at,
        createdAt: r.created_at,
        updatedAt: r.updated_at
      });
    }
    return { alerts };
  }
);

interface AckAlertReq extends AuthHeader {
  id: string;
}

export const acknowledgeAlert = api(
  { expose: true, method: "POST", path: "/api/alerts/:id/acknowledge" },
  async (req: AckAlertReq): Promise<{ alert: LowStockAlert }> => {
    const claims = requireAuth(req.authorization, "editor");
    const now = new Date().toISOString();
    const row = await erpDb.queryRow<{
      id: string;
      sku_id: string;
      sku_code: string;
      sku_name: string;
      current_qty: number;
      reorder_point: number;
      status: AlertStatus;
      acknowledged_by: string | null;
      acknowledged_at: string | null;
      resolved_at: string | null;
      created_at: string;
      updated_at: string;
    }>`
      UPDATE low_stock_alerts
      SET status = 'acknowledged', acknowledged_by = ${claims.sub}, acknowledged_at = ${now}, updated_at = ${now}
      WHERE id = ${req.id} AND status = 'open'
      RETURNING id, sku_id, sku_code, sku_name, current_qty, reorder_point, status,
                acknowledged_by, acknowledged_at::text, resolved_at::text, created_at::text, updated_at::text
    `;
    if (!row) {
      throw APIError.notFound("Open alert not found");
    }
    return {
      alert: {
        id: row.id,
        skuId: row.sku_id,
        skuCode: row.sku_code,
        skuName: row.sku_name,
        currentQty: row.current_qty,
        reorderPoint: row.reorder_point,
        status: row.status,
        acknowledgedBy: row.acknowledged_by,
        acknowledgedAt: row.acknowledged_at,
        resolvedAt: row.resolved_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at
      }
    };
  }
);

export const listPurchaseOrders = api(
  { expose: true, method: "GET", path: "/api/purchase-orders" },
  async (req: AuthHeader): Promise<{ purchaseOrders: PurchaseOrder[] }> => {
    requireAuth(req.authorization, "viewer");
    const orders: PurchaseOrder[] = [];
    for await (const r of erpDb.query<{
      id: string;
      po_number: string;
      supplier_id: string;
      supplier_name: string;
      status: PurchaseOrderStatus;
      expected_date: string;
      notes: string;
      total_cents: number;
      created_by: string | null;
      ordered_at: string | null;
      received_at: string | null;
      cancelled_at: string | null;
      created_at: string;
      updated_at: string;
    }>`
      SELECT po.id, po.po_number, po.supplier_id, sup.name AS supplier_name, po.status,
             po.expected_date, po.notes, po.total_cents, po.created_by,
             po.ordered_at::text, po.received_at::text, po.cancelled_at::text,
             po.created_at::text, po.updated_at::text
      FROM purchase_orders po
      JOIN suppliers sup ON sup.id = po.supplier_id
      ORDER BY po.created_at DESC
    `) {
      const items: PurchaseOrderItem[] = [];
      for await (const it of erpDb.query<{
        id: string;
        po_id: string;
        sku_id: string;
        sku_code: string;
        sku_name: string;
        quantity: number;
        unit_cost_cents: number;
        line_total_cents: number;
      }>`
        SELECT i.id, i.po_id, i.sku_id, s.sku_code, s.name AS sku_name,
               i.quantity, i.unit_cost_cents, i.line_total_cents
        FROM purchase_order_items i
        JOIN skus s ON s.id = i.sku_id
        WHERE i.po_id = ${r.id}
      `) {
        items.push({
          id: it.id,
          poId: it.po_id,
          skuId: it.sku_id,
          skuCode: it.sku_code,
          skuName: it.sku_name,
          quantity: it.quantity,
          unitCostCents: it.unit_cost_cents,
          lineTotalCents: it.line_total_cents
        });
      }
      orders.push({
        id: r.id,
        poNumber: r.po_number,
        supplierId: r.supplier_id,
        supplierName: r.supplier_name,
        status: r.status,
        expectedDate: r.expected_date,
        notes: r.notes,
        totalCents: r.total_cents,
        items,
        createdBy: r.created_by,
        orderedAt: r.ordered_at,
        receivedAt: r.received_at,
        cancelledAt: r.cancelled_at,
        createdAt: r.created_at,
        updatedAt: r.updated_at
      });
    }
    return { purchaseOrders: orders };
  }
);

interface CreatePoReq extends AuthHeader {
  supplierId: string;
  expectedDate?: string;
  notes?: string;
  items: { skuId: string; quantity: number; unitCostCents?: number }[];
}

export const createPurchaseOrder = api(
  { expose: true, method: "POST", path: "/api/purchase-orders" },
  async (req: CreatePoReq): Promise<{ purchaseOrder: PurchaseOrder }> => {
    const claims = requireAuth(req.authorization, "editor");
    const parsed = purchaseOrderCreateSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(formatZodError(parsed.error));
    }
    const d = parsed.data;
    const supplier = await erpDb.queryRow<{ id: string; name: string }>`
      SELECT id, name FROM suppliers WHERE id = ${d.supplierId}
    `;
    if (!supplier) {
      throw APIError.notFound("Supplier not found");
    }

    const poId = crypto.randomUUID();
    const poNumber = `PO-${new Date().getUTCFullYear()}-${crypto.randomInt(1000, 9999)}`;
    const now = new Date().toISOString();

    await using tx = await erpDb.begin();
    let totalCents = 0;
    const resolvedItems: PurchaseOrderItem[] = [];

    for (const item of d.items) {
      const sku = await tx.queryRow<{
        id: string;
        sku_code: string;
        name: string;
        unit_cost_cents: number;
      }>`
        SELECT id, sku_code, name, unit_cost_cents FROM skus WHERE id = ${item.skuId}
      `;
      if (!sku) {
        throw APIError.notFound(`SKU '${item.skuId}' not found`);
      }
      const unitCost = item.unitCostCents ?? sku.unit_cost_cents;
      const lineTotal = unitCost * item.quantity;
      totalCents += lineTotal;
      const itemId = crypto.randomUUID();
      resolvedItems.push({
        id: itemId,
        poId,
        skuId: sku.id,
        skuCode: sku.sku_code,
        skuName: sku.name,
        quantity: item.quantity,
        unitCostCents: unitCost,
        lineTotalCents: lineTotal
      });
    }

    await tx.exec`
      INSERT INTO purchase_orders
        (id, po_number, supplier_id, status, expected_date, notes, total_cents, created_by, created_at, updated_at)
      VALUES
        (${poId}, ${poNumber}, ${supplier.id}, 'draft', ${d.expectedDate}, ${d.notes}, ${totalCents}, ${claims.sub}, ${now}, ${now})
    `;

    for (const it of resolvedItems) {
      await tx.exec`
        INSERT INTO purchase_order_items (id, po_id, sku_id, quantity, unit_cost_cents, line_total_cents)
        VALUES (${it.id}, ${poId}, ${it.skuId}, ${it.quantity}, ${it.unitCostCents}, ${it.lineTotalCents})
      `;
    }
    await tx.commit();

    return {
      purchaseOrder: {
        id: poId,
        poNumber,
        supplierId: supplier.id,
        supplierName: supplier.name,
        status: "draft",
        expectedDate: d.expectedDate,
        notes: d.notes,
        totalCents,
        items: resolvedItems,
        createdBy: claims.sub,
        orderedAt: null,
        receivedAt: null,
        cancelledAt: null,
        createdAt: now,
        updatedAt: now
      }
    };
  }
);

interface TransitionPoReq extends AuthHeader {
  id: string;
  status: "ordered" | "received" | "cancelled";
  notes?: string;
}

export const transitionPurchaseOrder = api(
  { expose: true, method: "POST", path: "/api/purchase-orders/:id/transition" },
  async (req: TransitionPoReq): Promise<{ purchaseOrder: PurchaseOrder }> => {
    const claims = requireAuth(req.authorization, "editor");
    const parsed = purchaseOrderTransitionSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(formatZodError(parsed.error));
    }
    const targetStatus = parsed.data.status;

    await using tx = await erpDb.begin();
    const po = await tx.queryRow<{
      id: string;
      po_number: string;
      supplier_id: string;
      status: PurchaseOrderStatus;
      expected_date: string;
      notes: string;
      total_cents: number;
      created_by: string | null;
      ordered_at: string | null;
      received_at: string | null;
      cancelled_at: string | null;
      created_at: string;
    }>`
      SELECT id, po_number, supplier_id, status, expected_date, notes, total_cents,
             created_by, ordered_at::text, received_at::text, cancelled_at::text, created_at::text
      FROM purchase_orders WHERE id = ${req.id} FOR UPDATE
    `;
    if (!po) {
      throw APIError.notFound("Purchase order not found");
    }

    const allowedTransitions: Record<PurchaseOrderStatus, PurchaseOrderStatus[]> = {
      draft: ["ordered", "cancelled"],
      ordered: ["received", "cancelled"],
      received: [],
      cancelled: []
    };

    if (!allowedTransitions[po.status].includes(targetStatus)) {
      throw APIError.invalidArgument(
        `Invalid purchase order transition from '${po.status}' to '${targetStatus}'`
      );
    }

    const now = new Date().toISOString();
    const nextNotes = parsed.data.notes ?? po.notes;
    const orderedAt = targetStatus === "ordered" ? now : po.ordered_at;
    const receivedAt = targetStatus === "received" ? now : po.received_at;
    const cancelledAt = targetStatus === "cancelled" ? now : po.cancelled_at;

    await tx.exec`
      UPDATE purchase_orders
      SET status = ${targetStatus}, notes = ${nextNotes}, ordered_at = ${orderedAt},
          received_at = ${receivedAt}, cancelled_at = ${cancelledAt}, updated_at = ${now}
      WHERE id = ${po.id}
    `;

    const items: PurchaseOrderItem[] = [];
    for await (const it of tx.query<{
      id: string;
      po_id: string;
      sku_id: string;
      sku_code: string;
      sku_name: string;
      quantity: number;
      unit_cost_cents: number;
      line_total_cents: number;
      stock_qty: number;
      reorder_point: number;
    }>`
      SELECT i.id, i.po_id, i.sku_id, s.sku_code, s.name AS sku_name,
             i.quantity, i.unit_cost_cents, i.line_total_cents, s.stock_qty, s.reorder_point
      FROM purchase_order_items i
      JOIN skus s ON s.id = i.sku_id
      WHERE i.po_id = ${po.id}
    `) {
      items.push({
        id: it.id,
        poId: it.po_id,
        skuId: it.sku_id,
        skuCode: it.sku_code,
        skuName: it.sku_name,
        quantity: it.quantity,
        unitCostCents: it.unit_cost_cents,
        lineTotalCents: it.line_total_cents
      });

      if (targetStatus === "received") {
        const newQty = it.stock_qty + it.quantity;
        await tx.exec`
          UPDATE skus SET stock_qty = ${newQty}, updated_at = ${now} WHERE id = ${it.sku_id}
        `;
        await tx.exec`
          INSERT INTO stock_movements
            (id, sku_id, movement_type, quantity_delta, previous_qty, new_qty, reference_type, reference_id, reason, actor_id, actor_email, created_at)
          VALUES
            (${crypto.randomUUID()}, ${it.sku_id}, 'in', ${it.quantity}, ${it.stock_qty}, ${newQty}, 'purchase_order', ${po.po_number}, ${`Received against ${po.po_number}`}, ${claims.sub}, ${claims.email}, ${now})
        `;
        await syncLowStockAlert(tx, {
          id: it.sku_id,
          skuCode: it.sku_code,
          name: it.sku_name,
          stockQty: newQty,
          reorderPoint: it.reorder_point
        });
      }
    }

    await tx.commit();

    const supRow = await erpDb.queryRow<{ name: string }>`
      SELECT name FROM suppliers WHERE id = ${po.supplier_id}
    `;

    return {
      purchaseOrder: {
        id: po.id,
        poNumber: po.po_number,
        supplierId: po.supplier_id,
        supplierName: supRow?.name,
        status: targetStatus,
        expectedDate: po.expected_date,
        notes: nextNotes,
        totalCents: po.total_cents,
        items,
        createdBy: po.created_by,
        orderedAt,
        receivedAt,
        cancelledAt,
        createdAt: po.created_at,
        updatedAt: now
      }
    };
  }
);
