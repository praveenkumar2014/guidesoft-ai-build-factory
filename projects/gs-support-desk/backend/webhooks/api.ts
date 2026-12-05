import crypto from "node:crypto";
import { api, APIError, type Header } from "encore.dev/api";
import { Subscription } from "encore.dev/pubsub";
import { db, escalationTopic, type EscalationEventMessage } from "../core/db";
import {
  signWebhookPayload,
  verifyWebhookSignature
} from "../shared/security";
import { InboundEscalationWebhookSchema } from "../shared/validation";

export const escalationDispatcher = new Subscription(escalationTopic, "gs-support-desk-escalation-dispatch", {
  handler: async (event: EscalationEventMessage) => {
    const payload = JSON.stringify({
      event: "sla.escalate",
      deliveryId: event.deliveryId,
      ticketId: event.ticketId,
      ticketNumber: event.ticketNumber,
      priority: event.priority,
      reason: event.reason,
      triggeredBy: event.triggeredBy,
      occurredAt: event.occurredAt
    });
    const { signature } = signWebhookPayload(payload);
    const targetUrl = event.targetUrl || process.env.ESCALATION_WEBHOOK_URL || "internal://escalation-sink";
    let statusCode = 202;
    let errorMessage: string | null = null;

    if (targetUrl.startsWith("http://") || targetUrl.startsWith("https://")) {
      try {
        const res = await fetch(targetUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-gs-signature": signature,
            "x-gs-timestamp": String(Math.floor(Date.now() / 1000)),
            "x-gs-delivery-id": event.deliveryId
          },
          body: payload
        });
        statusCode = res.status;
      } catch (err) {
        statusCode = 502;
        errorMessage = err instanceof Error ? err.message : "Webhook delivery failed";
      }
    }

    await db.exec`
      INSERT INTO webhook_events (
        id, delivery_id, direction, event_type, ticket_id, target_url,
        signature, payload_json, status_code, verified, error_message, created_at
      ) VALUES (
        ${crypto.randomUUID()}, ${event.deliveryId}, 'outbound', 'sla.escalate',
        ${event.ticketId}, ${targetUrl}, ${signature}, ${payload},
        ${statusCode}, ${statusCode < 400}, ${errorMessage}, ${new Date().toISOString()}
      )
      ON CONFLICT (delivery_id) DO NOTHING
    `;
  }
});

export const receiveEscalationWebhook = api(
  { expose: true, method: "POST", path: "/api/webhooks/escalation" },
  async (params: {
    signature?: Header<"x-gs-signature">;
    timestamp?: Header<"x-gs-timestamp">;
    deliveryId?: Header<"x-gs-delivery-id">;
    event: "sla.escalate" | "sla.breach_ack" | "ticket.priority_bump";
    ticketId: string;
    reason?: string;
    escalatedBy?: string;
    bumpPriority?: boolean;
  }) => {
    const rawBody = JSON.stringify({
      event: params.event,
      ticketId: params.ticketId,
      reason: params.reason,
      escalatedBy: params.escalatedBy,
      bumpPriority: params.bumpPriority
    });

    const verification = verifyWebhookSignature({
      rawBody,
      signatureHeader: params.signature,
      timestampHeader: params.timestamp
    });
    if (!verification.valid) {
      throw APIError.unauthenticated(verification.reason ?? "Invalid HMAC signature");
    }

    const parsed = InboundEscalationWebhookSchema.safeParse({
      event: params.event,
      ticketId: params.ticketId,
      reason: params.reason,
      escalatedBy: params.escalatedBy,
      bumpPriority: params.bumpPriority
    });
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid webhook payload");
    }

    const deliveryId = params.deliveryId || crypto.randomUUID();
    const nowIso = new Date().toISOString();

    await db.exec`
      INSERT INTO webhook_events (
        id, delivery_id, direction, event_type, ticket_id, target_url,
        signature, payload_json, status_code, verified, created_at
      ) VALUES (
        ${crypto.randomUUID()}, ${deliveryId}, 'inbound', ${parsed.data.event},
        ${parsed.data.ticketId}, '/api/webhooks/escalation', ${params.signature!},
        ${rawBody}, 202, TRUE, ${nowIso}
      )
      ON CONFLICT (delivery_id) DO NOTHING
    `;

    return {
      accepted: true,
      deliveryId,
      event: parsed.data.event,
      ticketId: parsed.data.ticketId
    };
  }
);
