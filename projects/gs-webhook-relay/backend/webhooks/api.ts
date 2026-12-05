import crypto from "node:crypto";
import { api, APIError, Header } from "encore.dev/api";
import { Subscription } from "encore.dev/pubsub";
import { db, dlqRetryTopic, eventPublishedTopic, type DlqRetryMessage, type EventPublishedMessage } from "../core/db";
import { buildSignedDeliveryHeaders } from "../core/api";
import {
  hasRole,
  matchEventPattern,
  verifyJwt,
  verifyWebhookSignature,
  type JwtPayload,
  type Role
} from "../shared/security";

const JWT_SECRET = process.env.JWT_SECRET || "gs-webhook-relay-dev-jwt-secret-change-me";
const INBOUND_SECRET = process.env.INBOUND_WEBHOOK_SECRET || "whsec_gs_inbound_default_signing_secret";

function requireAuth(authorization: Header<"Authorization"> | undefined, minRole: Role = "viewer"): JwtPayload {
  if (!authorization || !authorization.startsWith("Bearer ")) {
    throw APIError.unauthenticated("Missing Bearer authorization token");
  }
  const payload = verifyJwt(authorization.slice(7).trim(), JWT_SECRET);
  if (!payload) {
    throw APIError.unauthenticated("Invalid or expired JWT token");
  }
  if (!hasRole(payload.role, minRole)) {
    throw APIError.permissionDenied(`Requires '${minRole}' role or higher`);
  }
  return payload;
}

interface SubRow {
  id: string;
  target_url: string;
  event_patterns: string[] | string;
  custom_headers: Record<string, string> | string;
  signing_secret: string;
  max_retries: number;
  active: boolean;
}

async function dispatchDelivery(
  deliveryId: string,
  eventId: string,
  eventType: string,
  rawBody: string,
  sub: SubRow,
  attemptCount: number
): Promise<void> {
  const signedHeaders = buildSignedDeliveryHeaders(rawBody, sub.signing_secret, eventId, eventType);
  const customHeaders =
    typeof sub.custom_headers === "string"
      ? (JSON.parse(sub.custom_headers) as Record<string, string>)
      : sub.custom_headers;
  const requestHeaders = { ...signedHeaders, ...customHeaders };

  const startedAt = Date.now();
  let status: "delivered" | "failed" | "dead_letter" = "dead_letter";
  let responseStatus: number | null = null;
  let responseBody = "";
  let errorMessage = "";

  try {
    const res = await fetch(sub.target_url, {
      method: "POST",
      headers: requestHeaders,
      body: rawBody,
      signal: AbortSignal.timeout(4000)
    });
    responseStatus = res.status;
    responseBody = (await res.text()).slice(0, 1024);
    if (res.ok) {
      status = "delivered";
    } else {
      status = attemptCount >= sub.max_retries ? "dead_letter" : "failed";
      errorMessage = `HTTP ${res.status}`;
    }
  } catch (err) {
    status = attemptCount >= sub.max_retries ? "dead_letter" : "failed";
    errorMessage = err instanceof Error ? err.message : "Network delivery failed";
  }

  const latencyMs = Date.now() - startedAt;

  await db.exec`
    INSERT INTO delivery_attempts (
      id, event_id, subscription_id, event_type, target_url, status,
      attempt_count, max_retries, response_status, response_body,
      request_headers, signature_header, latency_ms, error_message, last_attempt_at
    ) VALUES (
      ${deliveryId}, ${eventId}, ${sub.id}, ${eventType}, ${sub.target_url}, ${status},
      ${attemptCount}, ${sub.max_retries}, ${responseStatus}, ${responseBody},
      ${JSON.stringify(requestHeaders)}::jsonb, ${signedHeaders["X-GS-Signature"]},
      ${latencyMs}, ${errorMessage}, NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
      status = EXCLUDED.status,
      attempt_count = EXCLUDED.attempt_count,
      response_status = EXCLUDED.response_status,
      response_body = EXCLUDED.response_body,
      request_headers = EXCLUDED.request_headers,
      signature_header = EXCLUDED.signature_header,
      latency_ms = EXCLUDED.latency_ms,
      error_message = EXCLUDED.error_message,
      last_attempt_at = NOW()
  `;
}

export const outboundDispatcher = new Subscription(eventPublishedTopic, "outbound-webhook-dispatcher", {
  handler: async (msg: EventPublishedMessage) => {
    const subs = await db.queryAll<SubRow>`
      SELECT id, target_url, event_patterns, custom_headers, signing_secret, max_retries, active
      FROM webhook_subscriptions WHERE active = TRUE
    `;
    const envelope = JSON.stringify({
      id: msg.eventId,
      type: msg.eventType,
      source: msg.source,
      createdAt: new Date().toISOString(),
      data: JSON.parse(msg.payloadJson) as Record<string, unknown>
    });

    for (const sub of subs) {
      const patterns =
        typeof sub.event_patterns === "string"
          ? (JSON.parse(sub.event_patterns) as string[])
          : sub.event_patterns;
      if (patterns.some((p) => matchEventPattern(p, msg.eventType))) {
        const deliveryId = `dlv_${crypto.randomUUID().slice(0, 12)}`;
        await dispatchDelivery(deliveryId, msg.eventId, msg.eventType, envelope, sub, 1);
      }
    }
  }
});

export const dlqRetrySubscriber = new Subscription(dlqRetryTopic, "dlq-retry-worker", {
  handler: async (msg: DlqRetryMessage) => {
    const row = await db.queryRow<{
      id: string;
      event_id: string;
      subscription_id: string;
      event_type: string;
      attempt_count: number;
    }>`
      SELECT id, event_id, subscription_id, event_type, attempt_count
      FROM delivery_attempts WHERE id = ${msg.deliveryId}
    `;
    if (!row) return;

    const sub = await db.queryRow<SubRow>`
      SELECT id, target_url, event_patterns, custom_headers, signing_secret, max_retries, active
      FROM webhook_subscriptions WHERE id = ${row.subscription_id}
    `;
    const evt = await db.queryRow<{ source: string; payload: unknown }>`
      SELECT source, payload FROM events WHERE id = ${row.event_id}
    `;
    if (!sub || !evt) return;

    const rawBody = JSON.stringify({
      id: row.event_id,
      type: row.event_type,
      source: evt.source,
      retriedAt: new Date().toISOString(),
      data: evt.payload
    });

    await dispatchDelivery(row.id, row.event_id, row.event_type, rawBody, sub, row.attempt_count + 1);
  }
});

export const retryDelivery = api(
  { expose: true, method: "POST", path: "/api/deliveries/:id/retry" },
  async (params: {
    authorization?: Header<"Authorization">;
    id: string;
  }): Promise<{ deliveryId: string; queued: boolean }> => {
    requireAuth(params.authorization, "editor");
    const row = await db.queryRow<{ id: string }>`SELECT id FROM delivery_attempts WHERE id = ${params.id}`;
    if (!row) throw APIError.notFound("Delivery attempt not found");

    await dlqRetryTopic.publish({ deliveryId: params.id, requestedBy: "manual-retry" });
    return { deliveryId: params.id, queued: true };
  }
);

export const verifyInboundWebhook = api(
  { expose: true, method: "POST", path: "/api/webhooks/inbound" },
  async (params: {
    signature?: Header<"X-GS-Signature">;
    eventType?: Header<"X-GS-Event-Type">;
    source?: Header<"X-GS-Source">;
    subscriptionId?: Header<"X-GS-Subscription-Id">;
    payload: Record<string, unknown>;
  }): Promise<{ accepted: boolean; inboundId: string; verified: boolean }> => {
    const rawBody = JSON.stringify(params.payload);
    let secret = INBOUND_SECRET;

    if (params.subscriptionId) {
      const sub = await db.queryRow<{ signing_secret: string }>`
        SELECT signing_secret FROM webhook_subscriptions WHERE id = ${params.subscriptionId}
      `;
      if (sub) secret = sub.signing_secret;
    }

    const result = verifyWebhookSignature(rawBody, params.signature, secret, 300);
    const inboundId = `inb_${crypto.randomUUID().slice(0, 12)}`;

    await db.exec`
      INSERT INTO inbound_webhooks (
        id, source, subscription_id, event_type, signature_header,
        verified, verification_reason, payload, headers
      ) VALUES (
        ${inboundId}, ${params.source || "external"}, ${params.subscriptionId ?? null},
        ${params.eventType || "inbound.webhook"}, ${params.signature || ""},
        ${result.valid}, ${result.reason || "verified"},
        ${rawBody}::jsonb, '{}'::jsonb
      )
    `;

    if (!result.valid) {
      throw APIError.unauthenticated(result.reason || "Invalid webhook HMAC signature");
    }

    return { accepted: true, inboundId, verified: true };
  }
);
