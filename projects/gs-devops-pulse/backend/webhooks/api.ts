import crypto from "node:crypto";
import { api, APIError, Header } from "encore.dev/api";
import { Subscription } from "encore.dev/pubsub";
import { pulseDb } from "../core/db.ts";
import { monitorAlertTopic, type MonitorAlertEvent } from "../core/events.ts";
import { signWebhookPayload, verifyWebhookSignature } from "../shared/security.ts";
import { inboundAlertWebhookSchema } from "../shared/validation.ts";

function getWebhookSecret(): string {
  return process.env.WEBHOOK_SIGNING_SECRET ?? "encore-dev-webhook-secret-gs-devops-pulse";
}

export const alertWebhookRelay = new Subscription(monitorAlertTopic, "webhook-alert-relay", {
  handler: async (event: MonitorAlertEvent) => {
    const rawPayload = JSON.stringify(event);
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = signWebhookPayload(getWebhookSecret(), ts, rawPayload);
    await pulseDb.exec`
      INSERT INTO webhook_deliveries (id, direction, event_type, delivery_id, endpoint_url, signature, status, http_status, payload_json, verified)
      VALUES (${crypto.randomUUID()}, 'outbound', ${event.eventType}, ${`out_${crypto.randomUUID().slice(0, 10)}`}, 'internal://alert-relay', ${sig}, 'dispatched', 202, ${rawPayload}, TRUE)
    `;
  }
});

interface IngestAlertParams {
  signature?: Header<"X-GS-Signature">;
  timestamp?: Header<"X-GS-Timestamp">;
  deliveryId?: Header<"X-GS-Delivery-Id">;
  eventType: "monitor.down" | "monitor.degraded" | "monitor.recovered" | "alert.fired";
  monitorId?: string;
  monitorName?: string;
  severity?: "critical" | "high" | "medium" | "low";
  title: string;
  description: string;
  latencyMs?: number;
}

export const ingestAlertWebhook = api(
  { expose: true, method: "POST", path: "/api/webhooks/alerts" },
  async (params: IngestAlertParams) => {
    const { signature, timestamp, deliveryId, ...payloadObj } = params;
    const rawBody = JSON.stringify(payloadObj);
    const check = verifyWebhookSignature(getWebhookSecret(), timestamp, signature, rawBody);
    if (!check.valid) {
      throw APIError.unauthenticated(check.reason ?? "Invalid HMAC signature");
    }
    const parsed = inboundAlertWebhookSchema.safeParse(payloadObj);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid webhook payload");
    }

    const d = parsed.data;
    const effectiveDeliveryId = deliveryId ?? `dlv_${crypto.randomUUID().slice(0, 12)}`;
    const incidentId = crypto.randomUUID();
    await pulseDb.exec`
      INSERT INTO incidents (id, monitor_id, title, description, severity, status, source)
      VALUES (${incidentId}, ${d.monitorId ?? null}, ${d.title}, ${d.description}, ${d.severity}, 'open', 'webhook')
    `;
    await pulseDb.exec`
      INSERT INTO webhook_deliveries (id, direction, event_type, delivery_id, endpoint_url, signature, status, http_status, payload_json, verified)
      VALUES (${crypto.randomUUID()}, 'inbound', ${d.eventType}, ${effectiveDeliveryId}, '/api/webhooks/alerts', ${signature ?? ""}, 'accepted', 202, ${rawBody}, TRUE)
    `;

    return { accepted: true, deliveryId: effectiveDeliveryId, incidentId };
  }
);
