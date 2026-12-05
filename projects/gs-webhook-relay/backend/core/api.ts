import crypto from "node:crypto";
import { api, APIError, Header } from "encore.dev/api";
import { CronJob } from "encore.dev/cron";
import { db, eventPublishedTopic, dlqRetryTopic } from "./db";
import {
  generateWebhookSecret,
  hasRole,
  maskWebhookSecret,
  matchEventPattern,
  signWebhookPayload,
  verifyJwt,
  type JwtPayload,
  type Role
} from "../shared/security";
import {
  createSubscriptionSchema,
  publishEventSchema,
  updateSubscriptionSchema
} from "../shared/validation";

const JWT_SECRET = process.env.JWT_SECRET || "gs-webhook-relay-dev-jwt-secret-change-me";

function requireAuth(authorization: Header<"Authorization"> | undefined, minRole: Role = "viewer"): JwtPayload {
  if (!authorization || !authorization.startsWith("Bearer ")) {
    throw APIError.unauthenticated("Missing or invalid Authorization header");
  }
  const token = authorization.slice(7).trim();
  const payload = verifyJwt(token, JWT_SECRET);
  if (!payload) {
    throw APIError.unauthenticated("Invalid or expired JWT token");
  }
  if (!hasRole(payload.role, minRole)) {
    throw APIError.permissionDenied(`Requires '${minRole}' role or higher`);
  }
  return payload;
}

export interface HealthResponse {
  status: "ok";
  service: string;
  database: string;
  timestamp: string;
}

export const health = api(
  { expose: true, method: "GET", path: "/api/health" },
  async (): Promise<HealthResponse> => {
    return {
      status: "ok",
      service: "gs-webhook-relay",
      database: "gs_gs_webhook_relay",
      timestamp: new Date().toISOString()
    };
  }
);

export interface SubscriptionDto {
  id: string;
  name: string;
  targetUrl: string;
  description: string;
  eventPatterns: string[];
  customHeaders: Record<string, string>;
  maskedSecret: string;
  maxRetries: number;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

interface SubscriptionRow {
  id: string;
  name: string;
  target_url: string;
  description: string;
  event_patterns: string[] | string;
  custom_headers: Record<string, string> | string;
  signing_secret: string;
  max_retries: number;
  active: boolean;
  created_at: string;
  updated_at: string;
}

function mapSub(row: SubscriptionRow): SubscriptionDto {
  const patterns =
    typeof row.event_patterns === "string"
      ? (JSON.parse(row.event_patterns) as string[])
      : row.event_patterns;
  const headers =
    typeof row.custom_headers === "string"
      ? (JSON.parse(row.custom_headers) as Record<string, string>)
      : row.custom_headers;
  return {
    id: row.id,
    name: row.name,
    targetUrl: row.target_url,
    description: row.description,
    eventPatterns: patterns,
    customHeaders: headers,
    maskedSecret: maskWebhookSecret(row.signing_secret),
    maxRetries: row.max_retries,
    active: Boolean(row.active),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString()
  };
}

export const listSubscriptions = api(
  { expose: true, method: "GET", path: "/api/subscriptions" },
  async (params: { authorization?: Header<"Authorization"> }): Promise<{ subscriptions: SubscriptionDto[] }> => {
    requireAuth(params.authorization, "viewer");
    const rows = await db.queryAll<SubscriptionRow>`
      SELECT id, name, target_url, description, event_patterns, custom_headers,
             signing_secret, max_retries, active, created_at, updated_at
      FROM webhook_subscriptions
      ORDER BY created_at DESC
    `;
    return { subscriptions: rows.map(mapSub) };
  }
);

export interface CreateSubscriptionParams {
  authorization?: Header<"Authorization">;
  name: string;
  targetUrl: string;
  description?: string;
  eventPatterns: string[];
  customHeaders?: Record<string, string>;
  maxRetries?: number;
  active?: boolean;
}

export const createSubscription = api(
  { expose: true, method: "POST", path: "/api/subscriptions" },
  async (params: CreateSubscriptionParams): Promise<{ subscription: SubscriptionDto; signingSecret: string }> => {
    const actor = requireAuth(params.authorization, "editor");
    const parsed = createSubscriptionSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid subscription payload");
    }

    const id = `sub_${crypto.randomUUID().slice(0, 12)}`;
    const secret = generateWebhookSecret();
    const data = parsed.data;

    await db.exec`
      INSERT INTO webhook_subscriptions (
        id, name, target_url, description, event_patterns, custom_headers,
        signing_secret, max_retries, active, created_by
      ) VALUES (
        ${id}, ${data.name}, ${data.targetUrl}, ${data.description},
        ${JSON.stringify(data.eventPatterns)}::jsonb,
        ${JSON.stringify(data.customHeaders)}::jsonb,
        ${secret}, ${data.maxRetries}, ${data.active}, ${actor.sub}
      )
    `;

    await db.exec`
      INSERT INTO audit_logs (id, actor_id, actor_email, actor_role, action, resource_type, resource_id, details)
      VALUES (
        ${`aud_${crypto.randomUUID().slice(0, 12)}`},
        ${actor.sub}, ${actor.email}, ${actor.role},
        'subscription.created', 'webhook_subscription', ${id},
        ${JSON.stringify({ name: data.name, targetUrl: data.targetUrl })}::jsonb
      )
    `;

    const row = await db.queryRow<SubscriptionRow>`
      SELECT id, name, target_url, description, event_patterns, custom_headers,
             signing_secret, max_retries, active, created_at, updated_at
      FROM webhook_subscriptions WHERE id = ${id}
    `;
    if (!row) {
      throw APIError.internal("Failed to persist subscription");
    }
    return { subscription: mapSub(row), signingSecret: secret };
  }
);

export interface UpdateSubscriptionParams {
  authorization?: Header<"Authorization">;
  id: string;
  name?: string;
  targetUrl?: string;
  description?: string;
  eventPatterns?: string[];
  customHeaders?: Record<string, string>;
  maxRetries?: number;
  active?: boolean;
}

export const updateSubscription = api(
  { expose: true, method: "PATCH", path: "/api/subscriptions/:id" },
  async (params: UpdateSubscriptionParams): Promise<{ subscription: SubscriptionDto }> => {
    const actor = requireAuth(params.authorization, "editor");
    const parsed = updateSubscriptionSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid update payload");
    }

    const existing = await db.queryRow<SubscriptionRow>`
      SELECT * FROM webhook_subscriptions WHERE id = ${params.id}
    `;
    if (!existing) {
      throw APIError.notFound("Subscription not found");
    }

    const data = parsed.data;
    const nextName = data.name ?? existing.name;
    const nextUrl = data.targetUrl ?? existing.target_url;
    const nextDesc = data.description ?? existing.description;
    const nextPatterns = data.eventPatterns
      ? JSON.stringify(data.eventPatterns)
      : typeof existing.event_patterns === "string"
        ? existing.event_patterns
        : JSON.stringify(existing.event_patterns);
    const nextHeaders = data.customHeaders
      ? JSON.stringify(data.customHeaders)
      : typeof existing.custom_headers === "string"
        ? existing.custom_headers
        : JSON.stringify(existing.custom_headers);
    const nextRetries = data.maxRetries ?? existing.max_retries;
    const nextActive = data.active ?? existing.active;

    await db.exec`
      UPDATE webhook_subscriptions
      SET name = ${nextName},
          target_url = ${nextUrl},
          description = ${nextDesc},
          event_patterns = ${nextPatterns}::jsonb,
          custom_headers = ${nextHeaders}::jsonb,
          max_retries = ${nextRetries},
          active = ${nextActive},
          updated_at = NOW()
      WHERE id = ${params.id}
    `;

    await db.exec`
      INSERT INTO audit_logs (id, actor_id, actor_email, actor_role, action, resource_type, resource_id, details)
      VALUES (
        ${`aud_${crypto.randomUUID().slice(0, 12)}`},
        ${actor.sub}, ${actor.email}, ${actor.role},
        'subscription.updated', 'webhook_subscription', ${params.id},
        ${JSON.stringify({ active: nextActive, targetUrl: nextUrl })}::jsonb
      )
    `;

    const updated = await db.queryRow<SubscriptionRow>`
      SELECT * FROM webhook_subscriptions WHERE id = ${params.id}
    `;
    if (!updated) throw APIError.notFound("Subscription not found");
    return { subscription: mapSub(updated) };
  }
);

export const deleteSubscription = api(
  { expose: true, method: "DELETE", path: "/api/subscriptions/:id" },
  async (params: { authorization?: Header<"Authorization">; id: string }): Promise<{ deleted: boolean }> => {
    const actor = requireAuth(params.authorization, "admin");
    const existing = await db.queryRow<{ id: string }>`
      SELECT id FROM webhook_subscriptions WHERE id = ${params.id}
    `;
    if (!existing) {
      throw APIError.notFound("Subscription not found");
    }

    await db.exec`DELETE FROM webhook_subscriptions WHERE id = ${params.id}`;
    await db.exec`
      INSERT INTO audit_logs (id, actor_id, actor_email, actor_role, action, resource_type, resource_id, details)
      VALUES (
        ${`aud_${crypto.randomUUID().slice(0, 12)}`},
        ${actor.sub}, ${actor.email}, ${actor.role},
        'subscription.deleted', 'webhook_subscription', ${params.id}, '{}'::jsonb
      )
    `;
    return { deleted: true };
  }
);

export interface PublishEventParams {
  authorization?: Header<"Authorization">;
  eventType: string;
  source?: string;
  idempotencyKey?: string;
  payload: Record<string, unknown>;
}

export const publishEvent = api(
  { expose: true, method: "POST", path: "/api/events/publish" },
  async (params: PublishEventParams): Promise<{ eventId: string; matchedSubscriptions: number }> => {
    const actor = requireAuth(params.authorization, "editor");
    const parsed = publishEventSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues[0]?.message ?? "Invalid event payload");
    }

    const data = parsed.data;
    const eventId = `evt_${crypto.randomUUID().slice(0, 12)}`;
    const activeSubs = await db.queryAll<SubscriptionRow>`
      SELECT * FROM webhook_subscriptions WHERE active = TRUE
    `;
    const matched = activeSubs.filter((sub) => {
      const patterns =
        typeof sub.event_patterns === "string"
          ? (JSON.parse(sub.event_patterns) as string[])
          : sub.event_patterns;
      return patterns.some((p) => matchEventPattern(p, data.eventType));
    });

    await db.exec`
      INSERT INTO events (id, event_type, source, idempotency_key, payload, published_by, matched_subscriptions)
      VALUES (
        ${eventId}, ${data.eventType}, ${data.source},
        ${data.idempotencyKey ?? null},
        ${JSON.stringify(data.payload)}::jsonb,
        ${actor.sub}, ${matched.length}
      )
    `;

    await eventPublishedTopic.publish({
      eventId,
      eventType: data.eventType,
      source: data.source,
      payloadJson: JSON.stringify(data.payload),
      publishedBy: actor.sub
    });

    return { eventId, matchedSubscriptions: matched.length };
  }
);

export const sweepDeadLetterRetries = api(
  { expose: false, method: "POST", path: "/internal/dlq-sweep" },
  async (): Promise<{ queued: number }> => {
    const rows = await db.queryAll<{ id: string }>`
      SELECT id FROM delivery_attempts
      WHERE status = 'failed' AND attempt_count < max_retries
      LIMIT 25
    `;
    for (const row of rows) {
      await dlqRetryTopic.publish({
        deliveryId: row.id,
        requestedBy: "cron:dlq-sweep"
      });
    }
    return { queued: rows.length };
  }
);

export const dlqSweepCron = new CronJob("dlq-backoff-sweep", {
  title: "Retry eligible failed webhook deliveries",
  every: "5m",
  endpoint: sweepDeadLetterRetries
});

export function buildSignedDeliveryHeaders(
  rawBody: string,
  secret: string,
  eventId: string,
  eventType: string
): Record<string, string> {
  const signed = signWebhookPayload(rawBody, secret);
  return {
    "Content-Type": "application/json",
    "User-Agent": "GS-Webhook-Relay/1.0",
    "X-GS-Event-Id": eventId,
    "X-GS-Event-Type": eventType,
    "X-GS-Timestamp": String(signed.timestamp),
    "X-GS-Signature": signed.header
  };
}
