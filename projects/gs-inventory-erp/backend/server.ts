import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  hashPassword,
  verifyPassword,
  signJwt,
  verifyJwt,
  hasRole,
  signWebhookPayload,
  verifyWebhookSignature
} from "./shared/security.ts";
import {
  registerSchema,
  loginSchema,
  roleUpdateSchema,
  supplierCreateSchema,
  supplierUpdateSchema,
  skuCreateSchema,
  skuUpdateSchema,
  stockMovementSchema,
  purchaseOrderCreateSchema,
  purchaseOrderTransitionSchema,
  scannerWebhookSchema,
  formatZodError
} from "./shared/validation.ts";
import type {
  AlertStatus,
  DashboardMetrics,
  JwtClaims,
  LowStockAlert,
  MovementType,
  PublicUser,
  PurchaseOrder,
  PurchaseOrderItem,
  PurchaseOrderStatus,
  Sku,
  StockMovement,
  Supplier,
  UserRole,
  WebhookEvent
} from "./shared/types.ts";

class HttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export interface ErpServerOptions {
  port?: number;
  dbPath?: string;
  jwtSecret?: string;
  webhookSecret?: string;
  seedDemoData?: boolean;
  staticDir?: string;
}

export interface ErpServerInstance {
  server: http.Server;
  db: DatabaseSync;
  port: number;
  baseUrl: string;
  webhookSecret: string;
  close: () => Promise<void>;
}

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2"
};

function initSqliteSchema(db: DatabaseSync, isMemory: boolean): void {
  if (!isMemory) {
    db.exec("PRAGMA journal_mode = WAL;");
  }
  db.exec("PRAGMA foreign_keys = ON;");

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin', 'editor', 'viewer')),
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);

    CREATE TABLE IF NOT EXISTS suppliers (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      contact_name TEXT NOT NULL DEFAULT '',
      contact_email TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      lead_time_days INTEGER NOT NULL DEFAULT 7,
      payment_terms TEXT NOT NULL DEFAULT 'Net 30',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS skus (
      id TEXT PRIMARY KEY,
      sku_code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      category TEXT NOT NULL,
      bin_location TEXT NOT NULL DEFAULT 'A-01-01',
      unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents >= 0),
      sell_price_cents INTEGER NOT NULL CHECK (sell_price_cents >= 0),
      stock_qty INTEGER NOT NULL DEFAULT 0 CHECK (stock_qty >= 0),
      reorder_point INTEGER NOT NULL DEFAULT 10 CHECK (reorder_point >= 0),
      reorder_qty INTEGER NOT NULL DEFAULT 25 CHECK (reorder_qty > 0),
      supplier_id TEXT REFERENCES suppliers (id) ON DELETE SET NULL,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_by TEXT REFERENCES users (id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_skus_code ON skus (sku_code);
    CREATE INDEX IF NOT EXISTS idx_skus_category ON skus (category);

    CREATE TABLE IF NOT EXISTS stock_movements (
      id TEXT PRIMARY KEY,
      sku_id TEXT NOT NULL REFERENCES skus (id) ON DELETE CASCADE,
      movement_type TEXT NOT NULL CHECK (movement_type IN ('in', 'out', 'audit')),
      quantity_delta INTEGER NOT NULL,
      previous_qty INTEGER NOT NULL,
      new_qty INTEGER NOT NULL CHECK (new_qty >= 0),
      reference_type TEXT NOT NULL DEFAULT 'manual',
      reference_id TEXT NOT NULL DEFAULT '',
      reason TEXT NOT NULL DEFAULT '',
      actor_id TEXT REFERENCES users (id) ON DELETE SET NULL,
      actor_email TEXT NOT NULL DEFAULT 'system',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_movements_sku ON stock_movements (sku_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS low_stock_alerts (
      id TEXT PRIMARY KEY,
      sku_id TEXT NOT NULL REFERENCES skus (id) ON DELETE CASCADE,
      sku_code TEXT NOT NULL,
      sku_name TEXT NOT NULL,
      current_qty INTEGER NOT NULL,
      reorder_point INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('open', 'acknowledged', 'resolved')),
      acknowledged_by TEXT REFERENCES users (id) ON DELETE SET NULL,
      acknowledged_at TEXT,
      resolved_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_alerts_status ON low_stock_alerts (status, created_at DESC);

    CREATE TABLE IF NOT EXISTS purchase_orders (
      id TEXT PRIMARY KEY,
      po_number TEXT NOT NULL UNIQUE,
      supplier_id TEXT NOT NULL REFERENCES suppliers (id) ON DELETE RESTRICT,
      status TEXT NOT NULL CHECK (status IN ('draft', 'ordered', 'received', 'cancelled')),
      expected_date TEXT NOT NULL DEFAULT '',
      notes TEXT NOT NULL DEFAULT '',
      total_cents INTEGER NOT NULL DEFAULT 0,
      created_by TEXT REFERENCES users (id) ON DELETE SET NULL,
      ordered_at TEXT,
      received_at TEXT,
      cancelled_at TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS purchase_order_items (
      id TEXT PRIMARY KEY,
      po_id TEXT NOT NULL REFERENCES purchase_orders (id) ON DELETE CASCADE,
      sku_id TEXT NOT NULL REFERENCES skus (id) ON DELETE RESTRICT,
      quantity INTEGER NOT NULL CHECK (quantity > 0),
      unit_cost_cents INTEGER NOT NULL CHECK (unit_cost_cents >= 0),
      line_total_cents INTEGER NOT NULL CHECK (line_total_cents >= 0)
    );

    CREATE TABLE IF NOT EXISTS webhook_events (
      id TEXT PRIMARY KEY,
      direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
      event_type TEXT NOT NULL,
      idempotency_key TEXT UNIQUE,
      scanner_id TEXT NOT NULL DEFAULT '',
      signature_valid INTEGER NOT NULL DEFAULT 0,
      status_code INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      response_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
  `);
}

function seedDomainData(db: DatabaseSync): void {
  const existingSkus = db.prepare("SELECT COUNT(*) AS count FROM skus").get() as { count: number };
  if (existingSkus.count > 0) return;

  const now = new Date().toISOString();
  const sup1Id = crypto.randomUUID();
  const sup2Id = crypto.randomUUID();
  const sup3Id = crypto.randomUUID();

  const insertSup = db.prepare(`
    INSERT INTO suppliers (id, code, name, contact_name, contact_email, phone, lead_time_days, payment_terms, is_active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `);
  insertSup.run(sup1Id, "SUP-APEX", "Apex Industrial Components", "Elena Vance", "orders@apex-industrial.example", "+1-555-0140", 5, "Net 30", now, now);
  insertSup.run(sup2Id, "SUP-NEXUS", "Nexus Precision Optics", "Marcus Chen", "procurement@nexusoptics.example", "+1-555-0188", 10, "Net 45", now, now);
  insertSup.run(sup3Id, "SUP-VORTEX", "Vortex Packaging & Logistics", "Priya Nair", "supply@vortexpack.example", "+1-555-0192", 3, "Net 15", now, now);

  const skus = [
    {
      id: crypto.randomUUID(),
      code: "SKU-BRG-402",
      name: "Precision Ceramic Bearing 40mm",
      desc: "High-RPM sealed ceramic bearing for CNC spindle assemblies",
      cat: "Mechanical",
      bin: "A-04-12",
      cost: 2450,
      price: 4900,
      qty: 64,
      reorderPt: 20,
      reorderQty: 50,
      supId: sup1Id
    },
    {
      id: crypto.randomUUID(),
      code: "SKU-SNS-118",
      name: "Industrial Optical Proximity Sensor",
      desc: "24VDC IP67 laser proximity sensor with M12 quick-disconnect",
      cat: "Electronics",
      bin: "B-02-05",
      cost: 4800,
      price: 8900,
      qty: 8,
      reorderPt: 15,
      reorderQty: 30,
      supId: sup2Id
    },
    {
      id: crypto.randomUUID(),
      code: "SKU-DRV-900",
      name: "Brushless Servo Controller 48V",
      desc: "Closed-loop CANopen servo drive rated 15A continuous",
      cat: "Electronics",
      bin: "B-05-01",
      cost: 18500,
      price: 31000,
      qty: 19,
      reorderPt: 10,
      reorderQty: 15,
      supId: sup2Id
    },
    {
      id: crypto.randomUUID(),
      code: "SKU-CRT-220",
      name: "Anti-Static ESD Foam Shipping Tray",
      desc: "Conductive corrugated tray 400x300x80mm pack of 20",
      cat: "Packaging",
      bin: "C-01-03",
      cost: 1200,
      price: 2600,
      qty: 5,
      reorderPt: 12,
      reorderQty: 40,
      supId: sup3Id
    },
    {
      id: crypto.randomUUID(),
      code: "SKU-VLV-305",
      name: "Stainless Solenoid Manifold Valve",
      desc: "316L stainless 3/8 NPT pneumatic manifold valve",
      cat: "Hydraulics",
      bin: "A-09-07",
      cost: 6700,
      price: 12400,
      qty: 42,
      reorderPt: 15,
      reorderQty: 25,
      supId: sup1Id
    }
  ];

  const insertSku = db.prepare(`
    INSERT INTO skus (id, sku_code, name, description, category, bin_location, unit_cost_cents, sell_price_cents, stock_qty, reorder_point, reorder_qty, supplier_id, is_active, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, NULL, ?, ?)
  `);
  const insertMove = db.prepare(`
    INSERT INTO stock_movements (id, sku_id, movement_type, quantity_delta, previous_qty, new_qty, reference_type, reference_id, reason, actor_id, actor_email, created_at)
    VALUES (?, ?, 'in', ?, 0, ?, 'initial', ?, 'Opening warehouse ledger balance', NULL, 'system', ?)
  `);
  const insertAlert = db.prepare(`
    INSERT INTO low_stock_alerts (id, sku_id, sku_code, sku_name, current_qty, reorder_point, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)
  `);

  for (const s of skus) {
    insertSku.run(s.id, s.code, s.name, s.desc, s.cat, s.bin, s.cost, s.price, s.qty, s.reorderPt, s.reorderQty, s.supId, now, now);
    insertMove.run(crypto.randomUUID(), s.id, s.qty, s.qty, s.code, now);
    if (s.qty <= s.reorderPt) {
      insertAlert.run(crypto.randomUUID(), s.id, s.code, s.name, s.qty, s.reorderPt, now, now);
    }
  }

  // Seed one active ordered PO for the low-stock optical sensor
  const po1Id = crypto.randomUUID();
  const po1LineCost = skus[1].cost * 30;
  db.prepare(`
    INSERT INTO purchase_orders (id, po_number, supplier_id, status, expected_date, notes, total_cents, created_by, ordered_at, created_at, updated_at)
    VALUES (?, 'PO-2026-1001', ?, 'ordered', '2026-12-12', 'Replenishment for low-stock optical sensors', ?, NULL, ?, ?, ?)
  `).run(po1Id, sup2Id, po1LineCost, now, now, now);
  db.prepare(`
    INSERT INTO purchase_order_items (id, po_id, sku_id, quantity, unit_cost_cents, line_total_cents)
    VALUES (?, ?, ?, 30, ?, ?)
  `).run(crypto.randomUUID(), po1Id, skus[1].id, skus[1].cost, po1LineCost);

  // Seed one draft PO for ESD packaging trays
  const po2Id = crypto.randomUUID();
  const po2LineCost = skus[3].cost * 40;
  db.prepare(`
    INSERT INTO purchase_orders (id, po_number, supplier_id, status, expected_date, notes, total_cents, created_by, created_at, updated_at)
    VALUES (?, 'PO-2026-1002', ?, 'draft', '2026-12-15', 'Pending approval for ESD foam trays', ?, NULL, ?, ?)
  `).run(po2Id, sup3Id, po2LineCost, now, now);
  db.prepare(`
    INSERT INTO purchase_order_items (id, po_id, sku_id, quantity, unit_cost_cents, line_total_cents)
    VALUES (?, ?, ?, 40, ?, ?)
  `).run(crypto.randomUUID(), po2Id, skus[3].id, skus[3].cost, po2LineCost);
}

function mapSku(row: Record<string, unknown>): Sku {
  const stockQty = Number(row.stock_qty);
  const reorderPoint = Number(row.reorder_point);
  return {
    id: String(row.id),
    skuCode: String(row.sku_code),
    name: String(row.name),
    description: String(row.description ?? ""),
    category: String(row.category),
    binLocation: String(row.bin_location),
    unitCostCents: Number(row.unit_cost_cents),
    sellPriceCents: Number(row.sell_price_cents),
    stockQty,
    reorderPoint,
    reorderQty: Number(row.reorder_qty),
    supplierId: row.supplier_id ? String(row.supplier_id) : null,
    supplierName: row.supplier_name ? String(row.supplier_name) : null,
    isActive: Boolean(row.is_active),
    isLowStock: stockQty <= reorderPoint,
    createdBy: row.created_by ? String(row.created_by) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at)
  };
}

function syncLowStockAlertSqlite(
  db: DatabaseSync,
  sku: { id: string; skuCode: string; name: string; stockQty: number; reorderPoint: number }
): void {
  const now = new Date().toISOString();
  const existing = db
    .prepare(
      `SELECT id, status FROM low_stock_alerts
       WHERE sku_id = ? AND status IN ('open', 'acknowledged')
       ORDER BY created_at DESC LIMIT 1`
    )
    .get(sku.id) as { id: string; status: string } | undefined;

  if (sku.stockQty <= sku.reorderPoint) {
    if (existing) {
      db.prepare(
        `UPDATE low_stock_alerts
         SET current_qty = ?, reorder_point = ?, sku_code = ?, sku_name = ?, updated_at = ?
         WHERE id = ?`
      ).run(sku.stockQty, sku.reorderPoint, sku.skuCode, sku.name, now, existing.id);
    } else {
      const alertId = crypto.randomUUID();
      db.prepare(
        `INSERT INTO low_stock_alerts
         (id, sku_id, sku_code, sku_name, current_qty, reorder_point, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)`
      ).run(alertId, sku.id, sku.skuCode, sku.name, sku.stockQty, sku.reorderPoint, now, now);

      const outboundPayload = {
        alertId,
        skuId: sku.id,
        skuCode: sku.skuCode,
        skuName: sku.name,
        currentQty: sku.stockQty,
        reorderPoint: sku.reorderPoint,
        status: "open",
        occurredAt: now
      };
      db.prepare(
        `INSERT INTO webhook_events
         (id, direction, event_type, idempotency_key, scanner_id, signature_valid, status_code, payload_json, response_json, created_at)
         VALUES (?, 'outbound', 'inventory.low_stock_alert', ?, 'alert-engine', 1, 200, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        `alert:${alertId}`,
        JSON.stringify(outboundPayload),
        JSON.stringify({ queued: true }),
        now
      );
    }
  } else if (existing) {
    db.prepare(
      `UPDATE low_stock_alerts
       SET status = 'resolved', current_qty = ?, resolved_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(sku.stockQty, now, now, existing.id);
  }
}

async function readRawBody(req: http.IncomingMessage, maxBytes = 1_048_576): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new HttpError(413, "Request payload exceeds 1MB limit"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", (err) => reject(err));
  });
}

function parseJsonBody(raw: string): unknown {
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    throw new HttpError(400, "Malformed JSON request body");
  }
}

function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "strict-origin-when-cross-origin"
  });
  res.end(payload);
}

export async function createErpServer(options: ErpServerOptions = {}): Promise<ErpServerInstance> {
  const dbPath =
    options.dbPath ??
    process.env.SQLITE_DB_PATH ??
    path.resolve(process.cwd(), "data/gs_gs_inventory_erp.sqlite");

  const isMemory = dbPath === ":memory:";
  if (!isMemory) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  initSqliteSchema(db, isMemory);

  if (options.seedDemoData !== false) {
    seedDomainData(db);
  }

  const jwtSecret =
    options.jwtSecret ??
    (process.env.JWT_SECRET && process.env.JWT_SECRET.length >= 16
      ? process.env.JWT_SECRET
      : crypto.randomBytes(32).toString("hex"));

  const webhookSecret =
    options.webhookSecret ??
    (process.env.WEBHOOK_SECRET && process.env.WEBHOOK_SECRET.length >= 16
      ? process.env.WEBHOOK_SECRET
      : crypto.randomBytes(32).toString("hex"));

  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const staticDir = path.resolve(options.staticDir ?? path.resolve(__dirname, "../dist/frontend"));
  const allowedOrigin = process.env.APP_ORIGIN ?? "http://localhost:4110";

  function authenticate(req: http.IncomingMessage, minRole: UserRole = "viewer"): JwtClaims {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      throw new HttpError(401, "Missing or malformed Authorization Bearer token");
    }
    const token = authHeader.slice("Bearer ".length).trim();
    const claims = verifyJwt(token, jwtSecret);
    if (!claims) {
      throw new HttpError(401, "Invalid or expired session token");
    }
    const userRow = db
      .prepare("SELECT role, is_active FROM users WHERE id = ?")
      .get(claims.sub) as { role: UserRole; is_active: number } | undefined;
    if (!userRow || !userRow.is_active) {
      throw new HttpError(401, "User account is inactive or missing");
    }
    const effectiveClaims: JwtClaims = { ...claims, role: userRow.role };
    if (!hasRole(effectiveClaims.role, minRole)) {
      throw new HttpError(403, `Role '${effectiveClaims.role}' lacks '${minRole}' permission`);
    }
    return effectiveClaims;
  }

  function processScannerWebhook(
    rawBody: string,
    signatureHeader: string | undefined,
    timestampHeader: string | undefined,
    idempotencyKeyHeader: string | undefined
  ): { status: number; body: Record<string, unknown> } {
    const now = new Date().toISOString();
    const sigResult = verifyWebhookSignature(
      rawBody,
      signatureHeader,
      timestampHeader,
      webhookSecret,
      300
    );

    let parsedRaw: Record<string, unknown> = {};
    try {
      parsedRaw = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
    } catch {
      parsedRaw = { raw: rawBody.slice(0, 200) };
    }

    if (!sigResult.valid) {
      db.prepare(
        `INSERT INTO webhook_events
         (id, direction, event_type, idempotency_key, scanner_id, signature_valid, status_code, payload_json, response_json, created_at)
         VALUES (?, 'inbound', 'warehouse.scanner', ?, ?, 0, 401, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        idempotencyKeyHeader ?? null,
        String(parsedRaw.scannerId ?? ""),
        JSON.stringify(parsedRaw),
        JSON.stringify({ error: sigResult.reason }),
        now
      );
      throw new HttpError(401, sigResult.reason ?? "Invalid webhook signature");
    }

    const parsed = scannerWebhookSchema.safeParse(parsedRaw);
    if (!parsed.success) {
      throw new HttpError(400, formatZodError(parsed.error));
    }

    const d = parsed.data;
    const idemKey = idempotencyKeyHeader || d.eventId || null;

    if (idemKey) {
      const existing = db
        .prepare("SELECT response_json FROM webhook_events WHERE idempotency_key = ? AND status_code IN (200, 202)")
        .get(idemKey) as { response_json: string } | undefined;
      if (existing) {
        const prev = JSON.parse(existing.response_json) as Record<string, unknown>;
        return { status: 202, body: { ...prev, duplicate: true } };
      }
    }

    const normalizedCode = d.skuCode.toUpperCase();
    db.exec("BEGIN");
    try {
      const sku = db
        .prepare("SELECT id, sku_code, name, stock_qty, reorder_point FROM skus WHERE sku_code = ?")
        .get(normalizedCode) as
        | { id: string; sku_code: string; name: string; stock_qty: number; reorder_point: number }
        | undefined;

      if (!sku) {
        throw new HttpError(400, `Unknown SKU '${normalizedCode}'`);
      }

      let movementType: MovementType = "in";
      let newQty = sku.stock_qty;
      let delta = 0;

      if (d.action === "scan_in") {
        if (d.quantity <= 0) throw new HttpError(400, "scan_in requires quantity > 0");
        movementType = "in";
        delta = d.quantity;
        newQty = sku.stock_qty + d.quantity;
      } else if (d.action === "scan_out") {
        if (d.quantity <= 0) throw new HttpError(400, "scan_out requires quantity > 0");
        if (sku.stock_qty < d.quantity) {
          throw new HttpError(
            400,
            `Insufficient stock for ${sku.sku_code}: available ${sku.stock_qty}, requested ${d.quantity}`
          );
        }
        movementType = "out";
        delta = -d.quantity;
        newQty = sku.stock_qty - d.quantity;
      } else {
        movementType = "audit";
        newQty = d.quantity;
        delta = newQty - sku.stock_qty;
      }

      db.prepare("UPDATE skus SET stock_qty = ?, updated_at = ? WHERE id = ?").run(newQty, now, sku.id);
      db.prepare(
        `INSERT INTO stock_movements
         (id, sku_id, movement_type, quantity_delta, previous_qty, new_qty, reference_type, reference_id, reason, actor_id, actor_email, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'scanner_webhook', ?, ?, NULL, ?, ?)`
      ).run(
        crypto.randomUUID(),
        sku.id,
        movementType,
        delta,
        sku.stock_qty,
        newQty,
        d.scannerId,
        d.note || `Scanner ${d.action}`,
        `scanner:${d.scannerId}`,
        now
      );

      syncLowStockAlertSqlite(db, {
        id: sku.id,
        skuCode: sku.sku_code,
        name: sku.name,
        stockQty: newQty,
        reorderPoint: sku.reorder_point
      });

      const responseObj = {
        accepted: true,
        skuCode: sku.sku_code,
        previousQty: sku.stock_qty,
        newQty,
        movementType
      };

      db.prepare(
        `INSERT INTO webhook_events
         (id, direction, event_type, idempotency_key, scanner_id, signature_valid, status_code, payload_json, response_json, created_at)
         VALUES (?, 'inbound', ?, ?, ?, 1, 202, ?, ?, ?)`
      ).run(
        crypto.randomUUID(),
        `warehouse.${d.action}`,
        idemKey,
        d.scannerId,
        rawBody,
        JSON.stringify(responseObj),
        now
      );

      db.exec("COMMIT");
      return { status: 202, body: responseObj };
    } catch (err) {
      db.exec("ROLLBACK");
      throw err;
    }
  }

  function fetchPurchaseOrders(): PurchaseOrder[] {
    const pos = db
      .prepare(
        `SELECT po.*, sup.name AS supplier_name
         FROM purchase_orders po
         JOIN suppliers sup ON sup.id = po.supplier_id
         ORDER BY po.created_at DESC`
      )
      .all() as Record<string, unknown>[];

    const itemsStmt = db.prepare(
      `SELECT i.*, s.sku_code, s.name AS sku_name
       FROM purchase_order_items i
       JOIN skus s ON s.id = i.sku_id
       WHERE i.po_id = ?`
    );

    return pos.map((po) => {
      const items = (itemsStmt.all(String(po.id)) as Record<string, unknown>[]).map(
        (it): PurchaseOrderItem => ({
          id: String(it.id),
          poId: String(it.po_id),
          skuId: String(it.sku_id),
          skuCode: String(it.sku_code),
          skuName: String(it.sku_name),
          quantity: Number(it.quantity),
          unitCostCents: Number(it.unit_cost_cents),
          lineTotalCents: Number(it.line_total_cents)
        })
      );
      return {
        id: String(po.id),
        poNumber: String(po.po_number),
        supplierId: String(po.supplier_id),
        supplierName: String(po.supplier_name),
        status: String(po.status) as PurchaseOrderStatus,
        expectedDate: String(po.expected_date ?? ""),
        notes: String(po.notes ?? ""),
        totalCents: Number(po.total_cents),
        items,
        createdBy: po.created_by ? String(po.created_by) : null,
        orderedAt: po.ordered_at ? String(po.ordered_at) : null,
        receivedAt: po.received_at ? String(po.received_at) : null,
        cancelledAt: po.cancelled_at ? String(po.cancelled_at) : null,
        createdAt: String(po.created_at),
        updatedAt: String(po.updated_at)
      };
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      const origin = req.headers.origin;
      if (origin && (origin === allowedOrigin || origin.startsWith("http://localhost:"))) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
      }
      res.setHeader("Access-Control-Allow-Methods", "GET,POST,PATCH,DELETE,OPTIONS");
      res.setHeader(
        "Access-Control-Allow-Headers",
        "Content-Type, Authorization, X-GS-Signature, X-GS-Timestamp, X-GS-Idempotency-Key"
      );

      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      const rawUrl = req.url ?? "/";
      const url = new URL(rawUrl, "http://localhost");
      const pathname = url.pathname;
      const method = (req.method ?? "GET").toUpperCase();

      // Health
      if (method === "GET" && pathname === "/api/health") {
        db.prepare("SELECT 1 AS ok").get();
        return sendJson(res, 200, {
          status: "ok",
          service: "gs-inventory-erp",
          runtime: "node-sqlite",
          timestamp: new Date().toISOString()
        });
      }

      // Auth: Register
      if (method === "POST" && pathname === "/api/auth/register") {
        const body = parseJsonBody(await readRawBody(req));
        const parsed = registerSchema.safeParse(body);
        if (!parsed.success) {
          throw new HttpError(400, formatZodError(parsed.error));
        }
        const email = parsed.data.email.toLowerCase();
        const existing = db.prepare("SELECT id FROM users WHERE email = ?").get(email);
        if (existing) {
          throw new HttpError(409, "An account with this email already exists");
        }
        const countRow = db.prepare("SELECT COUNT(*) AS count FROM users").get() as { count: number };
        const role: UserRole = countRow.count === 0 ? "admin" : "viewer";
        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        const passwordHash = hashPassword(parsed.data.password);

        db.prepare(
          `INSERT INTO users (id, email, name, password_hash, role, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?)`
        ).run(id, email, parsed.data.name, passwordHash, role, now, now);

        const user: PublicUser = {
          id,
          email,
          name: parsed.data.name,
          role,
          isActive: true,
          createdAt: now
        };
        const token = signJwt(
          { sub: user.id, email: user.email, name: user.name, role: user.role },
          jwtSecret,
          Number(process.env.JWT_TTL_SECONDS ?? 86400)
        );
        return sendJson(res, 201, { token, user });
      }

      // Auth: Login
      if (method === "POST" && pathname === "/api/auth/login") {
        const body = parseJsonBody(await readRawBody(req));
        const parsed = loginSchema.safeParse(body);
        if (!parsed.success) {
          throw new HttpError(400, formatZodError(parsed.error));
        }
        const email = parsed.data.email.toLowerCase();
        const row = db
          .prepare("SELECT * FROM users WHERE email = ?")
          .get(email) as Record<string, unknown> | undefined;

        if (
          !row ||
          !row.is_active ||
          !verifyPassword(parsed.data.password, String(row.password_hash))
        ) {
          throw new HttpError(401, "Invalid email or password");
        }

        const user: PublicUser = {
          id: String(row.id),
          email: String(row.email),
          name: String(row.name),
          role: String(row.role) as UserRole,
          isActive: Boolean(row.is_active),
          createdAt: String(row.created_at)
        };
        const token = signJwt(
          { sub: user.id, email: user.email, name: user.name, role: user.role },
          jwtSecret,
          Number(process.env.JWT_TTL_SECONDS ?? 86400)
        );
        return sendJson(res, 200, { token, user });
      }

      // Auth: Me
      if (method === "GET" && pathname === "/api/auth/me") {
        const claims = authenticate(req, "viewer");
        const row = db
          .prepare("SELECT id, email, name, role, is_active, created_at FROM users WHERE id = ?")
          .get(claims.sub) as Record<string, unknown>;
        return sendJson(res, 200, {
          user: {
            id: String(row.id),
            email: String(row.email),
            name: String(row.name),
            role: String(row.role) as UserRole,
            isActive: Boolean(row.is_active),
            createdAt: String(row.created_at)
          }
        });
      }

      // Users list (admin)
      if (method === "GET" && pathname === "/api/users") {
        authenticate(req, "admin");
        const rows = db
          .prepare("SELECT id, email, name, role, is_active, created_at FROM users ORDER BY created_at ASC")
          .all() as Record<string, unknown>[];
        return sendJson(res, 200, {
          users: rows.map((r) => ({
            id: String(r.id),
            email: String(r.email),
            name: String(r.name),
            role: String(r.role) as UserRole,
            isActive: Boolean(r.is_active),
            createdAt: String(r.created_at)
          }))
        });
      }

      // Update user role (admin)
      const userRoleMatch = pathname.match(/^\/api\/users\/([^/]+)\/role$/);
      if (method === "PATCH" && userRoleMatch) {
        authenticate(req, "admin");
        const userId = decodeURIComponent(userRoleMatch[1]);
        const body = parseJsonBody(await readRawBody(req));
        const parsed = roleUpdateSchema.safeParse(body);
        if (!parsed.success) {
          throw new HttpError(400, formatZodError(parsed.error));
        }
        const now = new Date().toISOString();
        const result = db
          .prepare("UPDATE users SET role = ?, updated_at = ? WHERE id = ?")
          .run(parsed.data.role, now, userId);
        if (result.changes === 0) {
          throw new HttpError(404, "User not found");
        }
        const row = db
          .prepare("SELECT id, email, name, role, is_active, created_at FROM users WHERE id = ?")
          .get(userId) as Record<string, unknown>;
        return sendJson(res, 200, {
          user: {
            id: String(row.id),
            email: String(row.email),
            name: String(row.name),
            role: String(row.role) as UserRole,
            isActive: Boolean(row.is_active),
            createdAt: String(row.created_at)
          }
        });
      }

      // Dashboard metrics
      if (method === "GET" && pathname === "/api/dashboard") {
        authenticate(req, "viewer");
        const skuRow = db
          .prepare(
            `SELECT
              COUNT(*) AS total_skus,
              COALESCE(SUM(stock_qty), 0) AS total_units,
              COALESCE(SUM(stock_qty * unit_cost_cents), 0) AS inventory_value_cents,
              COALESCE(SUM(CASE WHEN stock_qty <= reorder_point THEN 1 ELSE 0 END), 0) AS low_stock_count
             FROM skus WHERE is_active = 1`
          )
          .get() as Record<string, number>;
        const alertRow = db
          .prepare("SELECT COUNT(*) AS open_count FROM low_stock_alerts WHERE status = 'open'")
          .get() as { open_count: number };
        const poRow = db
          .prepare("SELECT COUNT(*) AS active_count FROM purchase_orders WHERE status IN ('draft', 'ordered')")
          .get() as { active_count: number };
        const moveRow = db
          .prepare("SELECT COUNT(*) AS move_count FROM stock_movements")
          .get() as { move_count: number };

        const metrics: DashboardMetrics = {
          totalSkus: Number(skuRow.total_skus ?? 0),
          totalUnitsOnHand: Number(skuRow.total_units ?? 0),
          inventoryValueCents: Number(skuRow.inventory_value_cents ?? 0),
          lowStockCount: Number(skuRow.low_stock_count ?? 0),
          openAlertsCount: Number(alertRow.open_count ?? 0),
          activePurchaseOrdersCount: Number(poRow.active_count ?? 0),
          recentMovementsCount: Number(moveRow.move_count ?? 0)
        };
        return sendJson(res, 200, { metrics });
      }

      // Suppliers GET / POST
      if (method === "GET" && pathname === "/api/suppliers") {
        authenticate(req, "viewer");
        const rows = db.prepare("SELECT * FROM suppliers ORDER BY name ASC").all() as Record<
          string,
          unknown
        >[];
        const suppliers: Supplier[] = rows.map((r) => ({
          id: String(r.id),
          code: String(r.code),
          name: String(r.name),
          contactName: String(r.contact_name ?? ""),
          contactEmail: String(r.contact_email ?? ""),
          phone: String(r.phone ?? ""),
          leadTimeDays: Number(r.lead_time_days),
          paymentTerms: String(r.payment_terms ?? "Net 30"),
          isActive: Boolean(r.is_active),
          createdAt: String(r.created_at),
          updatedAt: String(r.updated_at)
        }));
        return sendJson(res, 200, { suppliers });
      }

      if (method === "POST" && pathname === "/api/suppliers") {
        authenticate(req, "editor");
        const body = parseJsonBody(await readRawBody(req));
        const parsed = supplierCreateSchema.safeParse(body);
        if (!parsed.success) {
          throw new HttpError(400, formatZodError(parsed.error));
        }
        const d = parsed.data;
        const code = d.code.toUpperCase();
        const existing = db.prepare("SELECT id FROM suppliers WHERE code = ?").get(code);
        if (existing) {
          throw new HttpError(409, `Supplier code '${code}' already exists`);
        }
        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        db.prepare(
          `INSERT INTO suppliers (id, code, name, contact_name, contact_email, phone, lead_time_days, payment_terms, is_active, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
        ).run(id, code, d.name, d.contactName, d.contactEmail, d.phone, d.leadTimeDays, d.paymentTerms, now, now);

        return sendJson(res, 201, {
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
        });
      }

      const supplierMatch = pathname.match(/^\/api\/suppliers\/([^/]+)$/);
      if (method === "PATCH" && supplierMatch) {
        authenticate(req, "editor");
        const id = decodeURIComponent(supplierMatch[1]);
        const existing = db.prepare("SELECT * FROM suppliers WHERE id = ?").get(id) as
          | Record<string, unknown>
          | undefined;
        if (!existing) throw new HttpError(404, "Supplier not found");
        const body = parseJsonBody(await readRawBody(req));
        const parsed = supplierUpdateSchema.safeParse(body);
        if (!parsed.success) throw new HttpError(400, formatZodError(parsed.error));
        const d = parsed.data;
        const now = new Date().toISOString();
        db.prepare(
          `UPDATE suppliers SET code = ?, name = ?, contact_name = ?, contact_email = ?, phone = ?,
           lead_time_days = ?, payment_terms = ?, is_active = ?, updated_at = ? WHERE id = ?`
        ).run(
          d.code ? d.code.toUpperCase() : String(existing.code),
          d.name ?? String(existing.name),
          d.contactName ?? String(existing.contact_name),
          d.contactEmail ?? String(existing.contact_email),
          d.phone ?? String(existing.phone),
          d.leadTimeDays ?? Number(existing.lead_time_days),
          d.paymentTerms ?? String(existing.payment_terms),
          d.isActive !== undefined ? (d.isActive ? 1 : 0) : Number(existing.is_active),
          now,
          id
        );
        const updated = db.prepare("SELECT * FROM suppliers WHERE id = ?").get(id) as Record<
          string,
          unknown
        >;
        return sendJson(res, 200, {
          supplier: {
            id: String(updated.id),
            code: String(updated.code),
            name: String(updated.name),
            contactName: String(updated.contact_name),
            contactEmail: String(updated.contact_email),
            phone: String(updated.phone),
            leadTimeDays: Number(updated.lead_time_days),
            paymentTerms: String(updated.payment_terms),
            isActive: Boolean(updated.is_active),
            createdAt: String(updated.created_at),
            updatedAt: String(updated.updated_at)
          }
        });
      }

      // SKUs GET / POST
      if (method === "GET" && pathname === "/api/skus") {
        authenticate(req, "viewer");
        const category = (url.searchParams.get("category") ?? "").trim().toLowerCase();
        const search = (url.searchParams.get("search") ?? "").trim().toLowerCase();
        const lowOnly = url.searchParams.get("lowStockOnly") === "true";

        const rows = db
          .prepare(
            `SELECT s.*, sup.name AS supplier_name
             FROM skus s LEFT JOIN suppliers sup ON sup.id = s.supplier_id
             ORDER BY s.created_at DESC`
          )
          .all() as Record<string, unknown>[];

        const skus = rows.map(mapSku).filter((s) => {
          if (category && s.category.toLowerCase() !== category) return false;
          if (lowOnly && !s.isLowStock) return false;
          if (
            search &&
            !s.skuCode.toLowerCase().includes(search) &&
            !s.name.toLowerCase().includes(search) &&
            !s.binLocation.toLowerCase().includes(search)
          ) {
            return false;
          }
          return true;
        });

        return sendJson(res, 200, { skus });
      }

      if (method === "POST" && pathname === "/api/skus") {
        const claims = authenticate(req, "editor");
        const body = parseJsonBody(await readRawBody(req));
        const parsed = skuCreateSchema.safeParse(body);
        if (!parsed.success) {
          throw new HttpError(400, formatZodError(parsed.error));
        }
        const d = parsed.data;
        const skuCode = d.skuCode.toUpperCase();
        const existing = db.prepare("SELECT id FROM skus WHERE sku_code = ?").get(skuCode);
        if (existing) {
          throw new HttpError(409, `SKU code '${skuCode}' already exists`);
        }
        if (d.supplierId) {
          const sup = db.prepare("SELECT id FROM suppliers WHERE id = ?").get(d.supplierId);
          if (!sup) throw new HttpError(400, "Referenced supplierId does not exist");
        }

        const id = crypto.randomUUID();
        const now = new Date().toISOString();
        db.exec("BEGIN");
        try {
          db.prepare(
            `INSERT INTO skus
             (id, sku_code, name, description, category, bin_location, unit_cost_cents, sell_price_cents,
              stock_qty, reorder_point, reorder_qty, supplier_id, is_active, created_by, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`
          ).run(
            id,
            skuCode,
            d.name,
            d.description,
            d.category,
            d.binLocation,
            d.unitCostCents,
            d.sellPriceCents,
            d.stockQty,
            d.reorderPoint,
            d.reorderQty,
            d.supplierId,
            claims.sub,
            now,
            now
          );

          if (d.stockQty > 0) {
            db.prepare(
              `INSERT INTO stock_movements
               (id, sku_id, movement_type, quantity_delta, previous_qty, new_qty, reference_type, reference_id, reason, actor_id, actor_email, created_at)
               VALUES (?, ?, 'in', ?, 0, ?, 'initial', ?, 'Initial SKU opening stock', ?, ?, ?)`
            ).run(crypto.randomUUID(), id, d.stockQty, d.stockQty, skuCode, claims.sub, claims.email, now);
          }

          syncLowStockAlertSqlite(db, {
            id,
            skuCode,
            name: d.name,
            stockQty: d.stockQty,
            reorderPoint: d.reorderPoint
          });
          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }

        const created = db
          .prepare(
            `SELECT s.*, sup.name AS supplier_name FROM skus s
             LEFT JOIN suppliers sup ON sup.id = s.supplier_id WHERE s.id = ?`
          )
          .get(id) as Record<string, unknown>;
        return sendJson(res, 201, { sku: mapSku(created) });
      }

      // SKUs PATCH / DELETE
      const skuMatch = pathname.match(/^\/api\/skus\/([^/]+)$/);
      if (method === "PATCH" && skuMatch) {
        authenticate(req, "editor");
        const id = decodeURIComponent(skuMatch[1]);
        const existing = db.prepare("SELECT * FROM skus WHERE id = ?").get(id) as
          | Record<string, unknown>
          | undefined;
        if (!existing) throw new HttpError(404, "SKU not found");

        const body = parseJsonBody(await readRawBody(req));
        const parsed = skuUpdateSchema.safeParse(body);
        if (!parsed.success) throw new HttpError(400, formatZodError(parsed.error));
        const d = parsed.data;
        const now = new Date().toISOString();

        const nextCode = d.skuCode ? d.skuCode.toUpperCase() : String(existing.sku_code);
        const nextName = d.name ?? String(existing.name);
        const nextReorderPt = d.reorderPoint ?? Number(existing.reorder_point);

        db.exec("BEGIN");
        try {
          db.prepare(
            `UPDATE skus
             SET sku_code = ?, name = ?, description = ?, category = ?, bin_location = ?,
                 unit_cost_cents = ?, sell_price_cents = ?, reorder_point = ?, reorder_qty = ?,
                 supplier_id = ?, is_active = ?, updated_at = ?
             WHERE id = ?`
          ).run(
            nextCode,
            nextName,
            d.description ?? String(existing.description),
            d.category ?? String(existing.category),
            d.binLocation ?? String(existing.bin_location),
            d.unitCostCents ?? Number(existing.unit_cost_cents),
            d.sellPriceCents ?? Number(existing.sell_price_cents),
            nextReorderPt,
            d.reorderQty ?? Number(existing.reorder_qty),
            d.supplierId !== undefined ? d.supplierId : existing.supplier_id ? String(existing.supplier_id) : null,
            d.isActive !== undefined ? (d.isActive ? 1 : 0) : Number(existing.is_active),
            now,
            id
          );
          syncLowStockAlertSqlite(db, {
            id,
            skuCode: nextCode,
            name: nextName,
            stockQty: Number(existing.stock_qty),
            reorderPoint: nextReorderPt
          });
          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }

        const updated = db
          .prepare(
            `SELECT s.*, sup.name AS supplier_name FROM skus s
             LEFT JOIN suppliers sup ON sup.id = s.supplier_id WHERE s.id = ?`
          )
          .get(id) as Record<string, unknown>;
        return sendJson(res, 200, { sku: mapSku(updated) });
      }

      if (method === "DELETE" && skuMatch) {
        authenticate(req, "admin");
        const id = decodeURIComponent(skuMatch[1]);
        const poItemRef = db
          .prepare("SELECT id FROM purchase_order_items WHERE sku_id = ? LIMIT 1")
          .get(id);
        if (poItemRef) {
          throw new HttpError(409, "Cannot delete SKU referenced by existing purchase orders");
        }
        const result = db.prepare("DELETE FROM skus WHERE id = ?").run(id);
        if (result.changes === 0) throw new HttpError(404, "SKU not found");
        return sendJson(res, 200, { deleted: true, id });
      }

      // Stock Movements GET / POST
      if (method === "GET" && pathname === "/api/movements") {
        authenticate(req, "viewer");
        const skuFilter = url.searchParams.get("skuId");
        const typeFilter = url.searchParams.get("type");
        const rows = db
          .prepare(
            `SELECT m.*, s.sku_code, s.name AS sku_name
             FROM stock_movements m
             JOIN skus s ON s.id = m.sku_id
             ORDER BY m.created_at DESC
             LIMIT 250`
          )
          .all() as Record<string, unknown>[];

        const movements: StockMovement[] = rows
          .filter((r) => {
            if (skuFilter && String(r.sku_id) !== skuFilter) return false;
            if (typeFilter && String(r.movement_type) !== typeFilter) return false;
            return true;
          })
          .map((r) => ({
            id: String(r.id),
            skuId: String(r.sku_id),
            skuCode: String(r.sku_code),
            skuName: String(r.sku_name),
            movementType: String(r.movement_type) as MovementType,
            quantityDelta: Number(r.quantity_delta),
            previousQty: Number(r.previous_qty),
            newQty: Number(r.new_qty),
            referenceType: String(r.reference_type),
            referenceId: String(r.reference_id),
            reason: String(r.reason),
            actorId: r.actor_id ? String(r.actor_id) : null,
            actorEmail: String(r.actor_email),
            createdAt: String(r.created_at)
          }));
        return sendJson(res, 200, { movements });
      }

      if (method === "POST" && pathname === "/api/movements") {
        const claims = authenticate(req, "editor");
        const body = parseJsonBody(await readRawBody(req));
        const parsed = stockMovementSchema.safeParse(body);
        if (!parsed.success) {
          throw new HttpError(400, formatZodError(parsed.error));
        }
        const d = parsed.data;
        if ((d.movementType === "in" || d.movementType === "out") && d.quantity <= 0) {
          throw new HttpError(400, "Quantity must be greater than 0 for 'in' and 'out' movements");
        }

        db.exec("BEGIN");
        let movementId = "";
        let delta = 0;
        let previousQty = 0;
        let newQty = 0;
        const now = new Date().toISOString();

        try {
          const skuRow = db.prepare("SELECT * FROM skus WHERE id = ?").get(d.skuId) as
            | Record<string, unknown>
            | undefined;
          if (!skuRow) throw new HttpError(404, "SKU not found");

          previousQty = Number(skuRow.stock_qty);
          if (d.movementType === "in") {
            delta = d.quantity;
            newQty = previousQty + d.quantity;
          } else if (d.movementType === "out") {
            if (previousQty < d.quantity) {
              throw new HttpError(
                400,
                `Insufficient stock for ${String(skuRow.sku_code)}: available ${previousQty}, requested ${d.quantity}`
              );
            }
            delta = -d.quantity;
            newQty = previousQty - d.quantity;
          } else {
            newQty = d.quantity;
            delta = newQty - previousQty;
          }

          movementId = crypto.randomUUID();
          db.prepare("UPDATE skus SET stock_qty = ?, updated_at = ? WHERE id = ?").run(
            newQty,
            now,
            d.skuId
          );
          db.prepare(
            `INSERT INTO stock_movements
             (id, sku_id, movement_type, quantity_delta, previous_qty, new_qty, reference_type, reference_id, reason, actor_id, actor_email, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
          ).run(
            movementId,
            d.skuId,
            d.movementType,
            delta,
            previousQty,
            newQty,
            d.referenceType,
            d.referenceId,
            d.reason,
            claims.sub,
            claims.email,
            now
          );

          syncLowStockAlertSqlite(db, {
            id: d.skuId,
            skuCode: String(skuRow.sku_code),
            name: String(skuRow.name),
            stockQty: newQty,
            reorderPoint: Number(skuRow.reorder_point)
          });

          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }

        const updatedSkuRow = db
          .prepare(
            `SELECT s.*, sup.name AS supplier_name FROM skus s
             LEFT JOIN suppliers sup ON sup.id = s.supplier_id WHERE s.id = ?`
          )
          .get(d.skuId) as Record<string, unknown>;
        const updatedSku = mapSku(updatedSkuRow);

        return sendJson(res, 201, {
          movement: {
            id: movementId,
            skuId: updatedSku.id,
            skuCode: updatedSku.skuCode,
            skuName: updatedSku.name,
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
        });
      }

      // Low-stock alerts
      if (method === "GET" && pathname === "/api/alerts") {
        authenticate(req, "viewer");
        const rows = db
          .prepare(
            `SELECT * FROM low_stock_alerts
             ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'acknowledged' THEN 1 ELSE 2 END, created_at DESC`
          )
          .all() as Record<string, unknown>[];
        const alerts: LowStockAlert[] = rows.map((r) => ({
          id: String(r.id),
          skuId: String(r.sku_id),
          skuCode: String(r.sku_code),
          skuName: String(r.sku_name),
          currentQty: Number(r.current_qty),
          reorderPoint: Number(r.reorder_point),
          status: String(r.status) as AlertStatus,
          acknowledgedBy: r.acknowledged_by ? String(r.acknowledged_by) : null,
          acknowledgedAt: r.acknowledged_at ? String(r.acknowledged_at) : null,
          resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
          createdAt: String(r.created_at),
          updatedAt: String(r.updated_at)
        }));
        return sendJson(res, 200, { alerts });
      }

      const alertAckMatch = pathname.match(/^\/api\/alerts\/([^/]+)\/acknowledge$/);
      if (method === "POST" && alertAckMatch) {
        const claims = authenticate(req, "editor");
        const id = decodeURIComponent(alertAckMatch[1]);
        const now = new Date().toISOString();
        const result = db
          .prepare(
            `UPDATE low_stock_alerts
             SET status = 'acknowledged', acknowledged_by = ?, acknowledged_at = ?, updated_at = ?
             WHERE id = ? AND status = 'open'`
          )
          .run(claims.sub, now, now, id);
        if (result.changes === 0) {
          throw new HttpError(404, "Open alert not found");
        }
        const r = db.prepare("SELECT * FROM low_stock_alerts WHERE id = ?").get(id) as Record<
          string,
          unknown
        >;
        return sendJson(res, 200, {
          alert: {
            id: String(r.id),
            skuId: String(r.sku_id),
            skuCode: String(r.sku_code),
            skuName: String(r.sku_name),
            currentQty: Number(r.current_qty),
            reorderPoint: Number(r.reorder_point),
            status: String(r.status) as AlertStatus,
            acknowledgedBy: r.acknowledged_by ? String(r.acknowledged_by) : null,
            acknowledgedAt: r.acknowledged_at ? String(r.acknowledged_at) : null,
            resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
            createdAt: String(r.created_at),
            updatedAt: String(r.updated_at)
          }
        });
      }

      // Purchase Orders GET / POST
      if (method === "GET" && pathname === "/api/purchase-orders") {
        authenticate(req, "viewer");
        return sendJson(res, 200, { purchaseOrders: fetchPurchaseOrders() });
      }

      if (method === "POST" && pathname === "/api/purchase-orders") {
        const claims = authenticate(req, "editor");
        const body = parseJsonBody(await readRawBody(req));
        const parsed = purchaseOrderCreateSchema.safeParse(body);
        if (!parsed.success) throw new HttpError(400, formatZodError(parsed.error));
        const d = parsed.data;

        const supplier = db
          .prepare("SELECT id, name FROM suppliers WHERE id = ?")
          .get(d.supplierId) as { id: string; name: string } | undefined;
        if (!supplier) throw new HttpError(404, "Supplier not found");

        const poId = crypto.randomUUID();
        const poNumber = `PO-${new Date().getUTCFullYear()}-${crypto.randomInt(1000, 9999)}`;
        const now = new Date().toISOString();
        let totalCents = 0;
        const resolvedItems: PurchaseOrderItem[] = [];

        db.exec("BEGIN");
        try {
          for (const item of d.items) {
            const sku = db
              .prepare("SELECT id, sku_code, name, unit_cost_cents FROM skus WHERE id = ?")
              .get(item.skuId) as
              | { id: string; sku_code: string; name: string; unit_cost_cents: number }
              | undefined;
            if (!sku) throw new HttpError(404, `SKU '${item.skuId}' not found`);

            const unitCost = item.unitCostCents ?? sku.unit_cost_cents;
            const lineTotal = unitCost * item.quantity;
            totalCents += lineTotal;
            resolvedItems.push({
              id: crypto.randomUUID(),
              poId,
              skuId: sku.id,
              skuCode: sku.sku_code,
              skuName: sku.name,
              quantity: item.quantity,
              unitCostCents: unitCost,
              lineTotalCents: lineTotal
            });
          }

          db.prepare(
            `INSERT INTO purchase_orders (id, po_number, supplier_id, status, expected_date, notes, total_cents, created_by, created_at, updated_at)
             VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?)`
          ).run(poId, poNumber, supplier.id, d.expectedDate, d.notes, totalCents, claims.sub, now, now);

          const itemInsert = db.prepare(
            `INSERT INTO purchase_order_items (id, po_id, sku_id, quantity, unit_cost_cents, line_total_cents)
             VALUES (?, ?, ?, ?, ?, ?)`
          );
          for (const it of resolvedItems) {
            itemInsert.run(it.id, poId, it.skuId, it.quantity, it.unitCostCents, it.lineTotalCents);
          }

          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }

        return sendJson(res, 201, {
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
        });
      }

      // Purchase Order status transition
      const poTransitionMatch = pathname.match(/^\/api\/purchase-orders\/([^/]+)\/transition$/);
      if (method === "POST" && poTransitionMatch) {
        const claims = authenticate(req, "editor");
        const poId = decodeURIComponent(poTransitionMatch[1]);
        const body = parseJsonBody(await readRawBody(req));
        const parsed = purchaseOrderTransitionSchema.safeParse(body);
        if (!parsed.success) throw new HttpError(400, formatZodError(parsed.error));

        const targetStatus = parsed.data.status;
        const allowed: Record<PurchaseOrderStatus, PurchaseOrderStatus[]> = {
          draft: ["ordered", "cancelled"],
          ordered: ["received", "cancelled"],
          received: [],
          cancelled: []
        };

        db.exec("BEGIN");
        try {
          const po = db
            .prepare("SELECT * FROM purchase_orders WHERE id = ?")
            .get(poId) as Record<string, unknown> | undefined;
          if (!po) throw new HttpError(404, "Purchase order not found");

          const currentStatus = String(po.status) as PurchaseOrderStatus;
          if (!allowed[currentStatus].includes(targetStatus)) {
            throw new HttpError(
              400,
              `Invalid purchase order transition from '${currentStatus}' to '${targetStatus}'`
            );
          }

          const now = new Date().toISOString();
          const nextNotes = parsed.data.notes ?? String(po.notes ?? "");
          const orderedAt = targetStatus === "ordered" ? now : po.ordered_at ? String(po.ordered_at) : null;
          const receivedAt = targetStatus === "received" ? now : po.received_at ? String(po.received_at) : null;
          const cancelledAt = targetStatus === "cancelled" ? now : po.cancelled_at ? String(po.cancelled_at) : null;

          db.prepare(
            `UPDATE purchase_orders
             SET status = ?, notes = ?, ordered_at = ?, received_at = ?, cancelled_at = ?, updated_at = ?
             WHERE id = ?`
          ).run(targetStatus, nextNotes, orderedAt, receivedAt, cancelledAt, now, poId);

          if (targetStatus === "received") {
            const poItems = db
              .prepare(
                `SELECT i.*, s.sku_code, s.name AS sku_name, s.stock_qty, s.reorder_point
                 FROM purchase_order_items i
                 JOIN skus s ON s.id = i.sku_id
                 WHERE i.po_id = ?`
              )
              .all(poId) as Record<string, unknown>[];

            for (const it of poItems) {
              const prevQty = Number(it.stock_qty);
              const addQty = Number(it.quantity);
              const newQty = prevQty + addQty;
              const skuId = String(it.sku_id);

              db.prepare("UPDATE skus SET stock_qty = ?, updated_at = ? WHERE id = ?").run(
                newQty,
                now,
                skuId
              );
              db.prepare(
                `INSERT INTO stock_movements
                 (id, sku_id, movement_type, quantity_delta, previous_qty, new_qty, reference_type, reference_id, reason, actor_id, actor_email, created_at)
                 VALUES (?, ?, 'in', ?, ?, ?, 'purchase_order', ?, ?, ?, ?, ?)`
              ).run(
                crypto.randomUUID(),
                skuId,
                addQty,
                prevQty,
                newQty,
                String(po.po_number),
                `Received against ${String(po.po_number)}`,
                claims.sub,
                claims.email,
                now
              );
              syncLowStockAlertSqlite(db, {
                id: skuId,
                skuCode: String(it.sku_code),
                name: String(it.sku_name),
                stockQty: newQty,
                reorderPoint: Number(it.reorder_point)
              });
            }
          }
          db.exec("COMMIT");
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }

        const updatedPo = fetchPurchaseOrders().find((p) => p.id === poId);
        return sendJson(res, 200, { purchaseOrder: updatedPo });
      }

      // Inbound HMAC-SHA256 Warehouse Scanner Webhook
      if (method === "POST" && pathname === "/api/webhooks/scanner") {
        const rawBody = await readRawBody(req);
        const signature = req.headers["x-gs-signature"] as string | undefined;
        const timestamp = req.headers["x-gs-timestamp"] as string | undefined;
        const idempotencyKey = req.headers["x-gs-idempotency-key"] as string | undefined;
        const result = processScannerWebhook(rawBody, signature, timestamp, idempotencyKey);
        return sendJson(res, result.status, result.body);
      }

      // Authenticated UI Simulator for Warehouse Scanner Webhook (signs server-side)
      if (method === "POST" && pathname === "/api/webhooks/scanner/simulate") {
        authenticate(req, "editor");
        const rawBody = await readRawBody(req);
        const { signature, timestamp } = signWebhookPayload(rawBody, webhookSecret);
        const idemKey = `sim-${crypto.randomUUID()}`;
        const result = processScannerWebhook(rawBody, signature, timestamp, idemKey);
        return sendJson(res, result.status, {
          ...result.body,
          signedHeaders: {
            "X-GS-Signature": signature,
            "X-GS-Timestamp": timestamp,
            "X-GS-Idempotency-Key": idemKey
          }
        });
      }

      // Webhook Events Inspector
      if (method === "GET" && pathname === "/api/webhooks/events") {
        authenticate(req, "viewer");
        const rows = db
          .prepare("SELECT * FROM webhook_events ORDER BY created_at DESC LIMIT 100")
          .all() as Record<string, unknown>[];
        const events: WebhookEvent[] = rows.map((r) => ({
          id: String(r.id),
          direction: String(r.direction) as "inbound" | "outbound",
          eventType: String(r.event_type),
          idempotencyKey: r.idempotency_key ? String(r.idempotency_key) : null,
          scannerId: String(r.scanner_id),
          signatureValid: Boolean(r.signature_valid),
          statusCode: Number(r.status_code),
          payload: JSON.parse(String(r.payload_json)) as Record<string, unknown>,
          response: JSON.parse(String(r.response_json)) as Record<string, unknown>,
          createdAt: String(r.created_at)
        }));
        return sendJson(res, 200, { events });
      }

      if (pathname.startsWith("/api/")) {
        throw new HttpError(404, `API route not found: ${method} ${pathname}`);
      }

      // Static Frontend Serving with Path Traversal Protection
      if (method === "GET" && fs.existsSync(staticDir)) {
        const decodedPath = decodeURIComponent(pathname);
        if (decodedPath.includes("\0") || decodedPath.includes("..")) {
          throw new HttpError(403, "Path traversal rejected");
        }
        const relativePath = decodedPath === "/" ? "index.html" : decodedPath.replace(/^\/+/, "");
        const candidate = path.resolve(staticDir, relativePath);
        if (!candidate.startsWith(staticDir + path.sep) && candidate !== staticDir) {
          throw new HttpError(403, "Path traversal rejected");
        }
        const targetFile =
          fs.existsSync(candidate) && fs.statSync(candidate).isFile()
            ? candidate
            : path.resolve(staticDir, "index.html");

        if (fs.existsSync(targetFile) && fs.statSync(targetFile).isFile()) {
          const ext = path.extname(targetFile);
          res.writeHead(200, {
            "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
            "X-Content-Type-Options": "nosniff"
          });
          fs.createReadStream(targetFile).pipe(res);
          return;
        }
      }

      return sendJson(res, 404, { error: "Not Found" });
    } catch (err) {
      if (err instanceof HttpError) {
        return sendJson(res, err.status, { error: err.message });
      }
      const message = err instanceof Error ? err.message : "Internal server error";
      return sendJson(res, 500, { error: message });
    }
  });

  const listenPort = options.port ?? Number(process.env.PORT ?? 4110);
  await new Promise<void>((resolve) => {
    server.listen(listenPort, "127.0.0.1", () => resolve());
  });

  const addr = server.address();
  const actualPort = typeof addr === "object" && addr ? addr.port : listenPort;

  return {
    server,
    db,
    port: actualPort,
    baseUrl: `http://127.0.0.1:${actualPort}`,
    webhookSecret,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => {
          try {
            db.close();
          } catch {
            // ignore already closed
          }
          if (err) reject(err);
          else resolve();
        });
      })
  };
}

const isDirectEntry =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  createErpServer()
    .then((instance) => {
      console.log(`GS Inventory & Purchase Order ERP listening on ${instance.baseUrl}`);
    })
    .catch((err) => {
      console.error("Failed to start GS Inventory ERP server:", err);
      process.exit(1);
    });
}
