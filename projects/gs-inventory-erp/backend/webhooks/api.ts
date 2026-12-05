import crypto from "node:crypto";
import { api, APIError, type Header } from "encore.dev/api";
import { Subscription } from "encore.dev/pubsub";
import { requireAuth } from "../auth/api.ts";
import { erpDb, lowStockAlertsTopic } from "../core/db.ts";
import { signWebhookPayload, verifyWebhookSignature } from "../shared/security.ts";
import { formatZodError, scannerWebhookSchema } from "../shared/validation.ts";
import type { WebhookEvent } from "../shared/types.ts";

let runtimeFallbackWebhookSecret: string | null = null;

export function getWebhookSecret(): string {
  const envSecret = process.env.WEBHOOK_SECRET;
  if (envSecret && envSecret.length >= 16) {
    return envSecret;
  }
  if (!runtimeFallbackWebhookSecret) {
    runtimeFallbackWebhookSecret = crypto.randomBytes(32).toString("hex");
  }
  return runtimeFallbackWebhookSecret;
}

interface ScannerWebhookReq {
  signature?: Header<"X-GS-Signature">;
  timestamp?: Header<"X-GS-Timestamp">;
  idempotencyKey?: Header<"X-GS-Idempotency-Key">;
  eventId?: string;
  scannerId: string;
  action: "scan_in" | "scan_out" | "cycle_count";
  skuCode: string;
  quantity: number;
  binLocation?: string;
  note?: string;
}

interface ScannerWebhookRes {
  accepted: boolean;
  duplicate?: boolean;
  skuCode: string;
  previousQty: number;
  newQty: number;
  movementType: "in" | "out" | "audit";
}

export const receiveScannerWebhook = api(
  { expose: true, method: "POST", path: "/api/webhooks/scanner" },
  async (req: ScannerWebhookReq): Promise<ScannerWebhookRes> => {
    const rawBody = JSON.stringify({
      eventId: req.eventId,
      scannerId: req.scannerId,
      action: req.action,
      skuCode: req.skuCode,
      quantity: req.quantity,
      binLocation: req.binLocation,
      note: req.note
    });

    const sigCheck = verifyWebhookSignature(
      rawBody,
      req.signature,
      req.timestamp,
      getWebhookSecret(),
      300
    );

    const now = new Date().toISOString();
    if (!sigCheck.valid) {
      await erpDb.exec`
        INSERT INTO webhook_events
          (id, direction, event_type, idempotency_key, scanner_id, signature_valid, status_code, payload_json, response_json, created_at)
        VALUES
          (${crypto.randomUUID()}, 'inbound', 'warehouse.scanner', ${req.idempotencyKey ?? null}, ${req.scannerId ?? ''}, FALSE, 401, ${rawBody}::jsonb, ${JSON.stringify({ error: sigCheck.reason })}::jsonb, ${now})
      `;
      throw APIError.unauthenticated(sigCheck.reason ?? "Invalid webhook signature");
    }

    const parsed = scannerWebhookSchema.safeParse(req);
    if (!parsed.success) {
      throw APIError.invalidArgument(formatZodError(parsed.error));
    }

    const d = parsed.data;
    const idemKey = req.idempotencyKey ?? d.eventId ?? null;

    if (idemKey) {
      const existing = await erpDb.queryRow<{ response_json: string }>`
        SELECT response_json::text FROM webhook_events
        WHERE idempotency_key = ${idemKey} AND status_code IN (200, 202)
      `;
      if (existing) {
        const prev = JSON.parse(existing.response_json) as ScannerWebhookRes;
        return { ...prev, duplicate: true };
      }
    }

    const normalizedCode = d.skuCode.toUpperCase();
    await using tx = await erpDb.begin();
    const sku = await tx.queryRow<{
      id: string;
      sku_code: string;
      name: string;
      stock_qty: number;
      reorder_point: number;
    }>`
      SELECT id, sku_code, name, stock_qty, reorder_point
      FROM skus WHERE sku_code = ${normalizedCode} FOR UPDATE
    `;
    if (!sku) {
      throw APIError.notFound(`Unknown SKU '${normalizedCode}'`);
    }

    let movementType: "in" | "out" | "audit" = "in";
    let newQty = sku.stock_qty;
    let delta = 0;

    if (d.action === "scan_in") {
      if (d.quantity <= 0) throw APIError.invalidArgument("scan_in requires quantity > 0");
      movementType = "in";
      delta = d.quantity;
      newQty = sku.stock_qty + d.quantity;
    } else if (d.action === "scan_out") {
      if (d.quantity <= 0) throw APIError.invalidArgument("scan_out requires quantity > 0");
      if (sku.stock_qty < d.quantity) {
        throw APIError.invalidArgument(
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

    await tx.exec`
      UPDATE skus SET stock_qty = ${newQty}, updated_at = ${now} WHERE id = ${sku.id}
    `;
    await tx.exec`
      INSERT INTO stock_movements
        (id, sku_id, movement_type, quantity_delta, previous_qty, new_qty, reference_type, reference_id, reason, actor_id, actor_email, created_at)
      VALUES
        (${crypto.randomUUID()}, ${sku.id}, ${movementType}, ${delta}, ${sku.stock_qty}, ${newQty}, 'scanner_webhook', ${d.scannerId}, ${d.note || `Scanner ${d.action}`}, NULL, ${`scanner:${d.scannerId}`}, ${now})
    `;

    const responseObj: ScannerWebhookRes = {
      accepted: true,
      skuCode: sku.sku_code,
      previousQty: sku.stock_qty,
      newQty,
      movementType
    };

    await tx.exec`
      INSERT INTO webhook_events
        (id, direction, event_type, idempotency_key, scanner_id, signature_valid, status_code, payload_json, response_json, created_at)
      VALUES
        (${crypto.randomUUID()}, 'inbound', ${`warehouse.${d.action}`}, ${idemKey}, ${d.scannerId}, TRUE, 202, ${rawBody}::jsonb, ${JSON.stringify(responseObj)}::jsonb, ${now})
    `;
    await tx.commit();

    return responseObj;
  }
);

export const listWebhookEvents = api(
  { expose: true, method: "GET", path: "/api/webhooks/events" },
  async (req: { authorization?: Header<"Authorization"> }): Promise<{ events: WebhookEvent[] }> => {
    requireAuth(req.authorization, "viewer");
    const events: WebhookEvent[] = [];
    for await (const r of erpDb.query<{
      id: string;
      direction: "inbound" | "outbound";
      event_type: string;
      idempotency_key: string | null;
      scanner_id: string;
      signature_valid: boolean;
      status_code: number;
      payload_json: Record<string, unknown>;
      response_json: Record<string, unknown>;
      created_at: string;
    }>`
      SELECT id, direction, event_type, idempotency_key, scanner_id, signature_valid,
             status_code, payload_json, response_json, created_at::text
      FROM webhook_events
      ORDER BY created_at DESC
      LIMIT 100
    `) {
      events.push({
        id: r.id,
        direction: r.direction,
        eventType: r.event_type,
        idempotencyKey: r.idempotency_key,
        scannerId: r.scanner_id,
        signatureValid: r.signature_valid,
        statusCode: r.status_code,
        payload: r.payload_json,
        response: r.response_json,
        createdAt: r.created_at
      });
    }
    return { events };
  }
);

export const _lowStockWebhookRelay = new Subscription(
  lowStockAlertsTopic,
  "webhook-low-stock-relay",
  {
    handler: async (event) => {
      const payload = JSON.stringify(event);
      const { signature, timestamp } = signWebhookPayload(payload, getWebhookSecret());
      const targetUrl = process.env.OUTBOUND_WEBHOOK_URL;
      let statusCode = 200;
      let responseBody: Record<string, unknown> = { relayed: false, reason: "No OUTBOUND_WEBHOOK_URL configured" };

      if (targetUrl) {
        try {
          const res = await fetch(targetUrl, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-GS-Signature": signature,
              "X-GS-Timestamp": timestamp
            },
            body: payload
          });
          statusCode = res.status;
          responseBody = { relayed: res.ok, status: res.status };
        } catch (err) {
          statusCode = 502;
          responseBody = { relayed: false, error: err instanceof Error ? err.message : "Delivery failed" };
        }
      }

      await erpDb.exec`
        INSERT INTO webhook_events
          (id, direction, event_type, idempotency_key, scanner_id, signature_valid, status_code, payload_json, response_json, created_at)
        VALUES
          (${crypto.randomUUID()}, 'outbound', 'inventory.low_stock_alert', ${`alert:${event.alertId}`}, 'pubsub-relay', TRUE, ${statusCode}, ${payload}::jsonb, ${JSON.stringify(responseBody)}::jsonb, ${new Date().toISOString()})
      `;
    }
  }
);
