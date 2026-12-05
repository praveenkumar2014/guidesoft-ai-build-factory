import crypto from "node:crypto";
import { api } from "encore.dev/api";
import { Subscription } from "encore.dev/pubsub";
import { billingDb, billingEventsTopic, type BillingDomainEvent } from "../core/db.ts";
import { canTransitionInvoice, type InvoiceStatus } from "../shared/billing.ts";
import { PaymentWebhookSchema } from "../shared/schemas.ts";
import { getSecurityConfig, verifyWebhookSignature } from "../shared/security.ts";

export const billingEventsSubscriber = new Subscription(
  billingEventsTopic,
  "billing-audit-sink",
  {
    handler: async (event: BillingDomainEvent) => {
      const id = `aud_${crypto.randomUUID().slice(0, 12)}`;
      await billingDb.exec`
        INSERT INTO audit_logs (id, actor_email, actor_role, action, entity_type, entity_id, details_json)
        VALUES (
          ${id},
          'pubsub@gs-billing-hub',
          'system',
          ${event.eventType},
          ${event.invoiceId ? "invoice" : "subscription"},
          ${event.invoiceId ?? event.subscriptionId ?? event.eventId},
          ${JSON.stringify(event)}
        )
      `;
    }
  }
);

function readRawBody(req: NodeJS.ReadableStream): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer | string) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export const receivePaymentWebhook = api.raw(
  { expose: true, method: "POST", path: "/api/webhooks/payment" },
  async (req, res) => {
    const rawBody = await readRawBody(req);
    const cfg = getSecurityConfig();

    const sigHeader = typeof req.headers["x-gs-signature"] === "string"
      ? req.headers["x-gs-signature"]
      : undefined;
    const tsHeader = typeof req.headers["x-gs-timestamp"] === "string"
      ? req.headers["x-gs-timestamp"]
      : undefined;

    const verification = verifyWebhookSignature({
      rawBody,
      signatureHeader: sigHeader,
      timestampHeader: tsHeader,
      secret: cfg.webhookSecret,
      toleranceSec: cfg.webhookToleranceSec
    });

    if (!verification.valid) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: verification.reason ?? "Unauthorized webhook" }));
      return;
    }

    let bodyJson: unknown;
    try {
      bodyJson = JSON.parse(rawBody);
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON payload" }));
      return;
    }

    const parsed = PaymentWebhookSchema.safeParse(bodyJson);
    if (!parsed.success) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: parsed.error.issues[0]?.message ?? "Invalid webhook schema" }));
      return;
    }

    const idemHeader = typeof req.headers["x-idempotency-key"] === "string"
      ? req.headers["x-idempotency-key"].trim()
      : "";
    const idempotencyKey = idemHeader || parsed.data.eventId;

    const existing = await billingDb.queryRow<{
      id: string;
      status: string;
      invoice_id: string | null;
      response_json: string;
    }>`
      SELECT id, status, invoice_id, response_json::text
      FROM webhook_events
      WHERE idempotency_key = ${idempotencyKey}
    `;

    if (existing) {
      res.writeHead(202, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        accepted: true,
        idempotent: true,
        eventId: parsed.data.eventId,
        idempotencyKey,
        invoiceId: existing.invoice_id
      }));
      return;
    }

    const invoice = await billingDb.queryRow<{
      id: string;
      status: InvoiceStatus;
      subscription_id: string | null;
    }>`
      SELECT id, status, subscription_id FROM invoices WHERE id = ${parsed.data.invoiceId}
    `;

    if (!invoice) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Referenced invoice not found" }));
      return;
    }

    const targetStatus: InvoiceStatus =
      parsed.data.eventType === "payment.authorized"
        ? "authorized"
        : parsed.data.eventType === "payment.failed"
          ? "failed"
          : parsed.data.eventType === "payment.refunded"
            ? "refunded"
            : "paid";

    let nextStatus = invoice.status;
    if (canTransitionInvoice(invoice.status, targetStatus)) {
      nextStatus = targetStatus;
      await billingDb.exec`
        UPDATE invoices
        SET status = ${nextStatus},
            gateway_payment_ref = ${parsed.data.gatewayTxId},
            paid_at = CASE WHEN ${nextStatus} = 'paid' THEN NOW() ELSE paid_at END,
            updated_at = NOW()
        WHERE id = ${invoice.id}
      `;
    }

    const eventRowId = `wh_${crypto.randomUUID().slice(0, 12)}`;
    const responseObj = {
      accepted: true,
      idempotent: false,
      eventId: parsed.data.eventId,
      idempotencyKey,
      invoiceId: invoice.id,
      status: nextStatus
    };

    await billingDb.exec`
      INSERT INTO webhook_events (
        id, idempotency_key, event_type, gateway, invoice_id, subscription_id,
        gateway_tx_id, signature_valid, status, payload_json, response_json, processed_at
      ) VALUES (
        ${eventRowId}, ${idempotencyKey}, ${parsed.data.eventType}, ${parsed.data.gateway},
        ${invoice.id}, ${invoice.subscription_id}, ${parsed.data.gatewayTxId}, TRUE, 'processed',
        ${rawBody}, ${JSON.stringify(responseObj)}, NOW()
      )
    `;

    await billingEventsTopic.publish({
      eventId: parsed.data.eventId,
      eventType: nextStatus === "paid" ? "invoice.settled" : nextStatus === "failed" ? "invoice.failed" : "invoice.refunded",
      gateway: parsed.data.gateway,
      invoiceId: invoice.id,
      subscriptionId: invoice.subscription_id ?? undefined,
      status: nextStatus,
      occurredAt: new Date().toISOString()
    });

    res.writeHead(202, { "Content-Type": "application/json" });
    res.end(JSON.stringify(responseObj));
  }
);
