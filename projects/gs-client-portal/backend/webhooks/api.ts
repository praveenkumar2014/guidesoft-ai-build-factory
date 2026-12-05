import { api, APIError, Header } from "encore.dev/api";
import { Subscription } from "encore.dev/pubsub";
import { SQLDatabase } from "encore.dev/storage/sqldb";
import crypto from "node:crypto";
import { MilestoneEventsTopic, type MilestoneLifecycleEvent } from "../core/events";
import { requireAuthHeader } from "../auth/api";
import { signWebhookPayload, verifyWebhookSignature } from "../shared/security";
import { InboundWebhookSchema } from "../shared/validation";

const db = SQLDatabase.named("core");

export const milestoneWebhookDispatcher = new Subscription(
  MilestoneEventsTopic,
  "gs-client-portal-webhook-dispatcher",
  {
    handler: async (event: MilestoneLifecycleEvent) => {
      const timestamp = Math.floor(Date.now() / 1000);
      const rawPayload = JSON.stringify(event);
      const signature = signWebhookPayload(rawPayload, timestamp);
      const id = `whk_${crypto.randomUUID()}`;

      await db.exec`
        INSERT INTO webhook_events (id, direction, event_type, idempotency_key, signature, verified, http_status, payload_json, created_at)
        VALUES (${id}, 'outbound', ${event.eventType}, ${event.eventId}, ${signature}, true, 202, ${rawPayload}, ${new Date().toISOString()})
        ON CONFLICT (idempotency_key) DO NOTHING
      `;
    }
  }
);

export const receiveMilestoneWebhook = api.raw(
  { expose: true, method: "POST", path: "/api/webhooks/milestone-events" },
  async (req, resp) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const rawBody = Buffer.concat(chunks).toString("utf8");

    const sig = req.headers["x-gs-signature"];
    const ts = req.headers["x-gs-timestamp"];
    const idempotencyHeader = req.headers["x-gs-idempotency-key"];

    const verification = verifyWebhookSignature({
      rawBody,
      signatureHeader: Array.isArray(sig) ? sig[0] : sig,
      timestampHeader: Array.isArray(ts) ? ts[0] : ts
    });

    const id = `whk_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    if (!verification.valid) {
      await db.exec`
        INSERT INTO webhook_events (id, direction, event_type, idempotency_key, signature, verified, http_status, payload_json, created_at)
        VALUES (${id}, 'inbound', 'unknown', ${null}, ${String(sig ?? "missing")}, false, 401, ${JSON.stringify({ error: verification.reason })}, ${now})
      `;
      resp.statusCode = 401;
      resp.setHeader("content-type", "application/json");
      resp.end(JSON.stringify({ error: verification.reason ?? "Unauthorized webhook signature" }));
      return;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody);
    } catch {
      resp.statusCode = 400;
      resp.setHeader("content-type", "application/json");
      resp.end(JSON.stringify({ error: "Malformed JSON payload" }));
      return;
    }

    const parsed = InboundWebhookSchema.safeParse(parsedJson);
    if (!parsed.success) {
      resp.statusCode = 400;
      resp.setHeader("content-type", "application/json");
      resp.end(JSON.stringify({ error: parsed.error.issues[0]?.message ?? "Invalid webhook payload" }));
      return;
    }

    const idempotencyKey =
      (Array.isArray(idempotencyHeader) ? idempotencyHeader[0] : idempotencyHeader) ||
      `inb_${crypto.createHash("sha256").update(rawBody).digest("hex").slice(0, 24)}`;

    await db.exec`
      INSERT INTO webhook_events (id, direction, event_type, idempotency_key, signature, verified, http_status, payload_json, created_at)
      VALUES (${id}, 'inbound', ${parsed.data.eventType}, ${idempotencyKey}, ${String(sig)}, true, 202, ${rawBody}, ${now})
      ON CONFLICT (idempotency_key) DO NOTHING
    `;

    resp.statusCode = 202;
    resp.setHeader("content-type", "application/json");
    resp.end(
      JSON.stringify({
        accepted: true,
        verified: true,
        eventType: parsed.data.eventType,
        idempotencyKey
      })
    );
  }
);

export const listWebhookEvents = api(
  { expose: true, method: "GET", path: "/api/webhooks/events" },
  async (req: {
    authorization: Header<"Authorization">;
  }): Promise<{
    events: Array<{
      id: string;
      direction: string;
      eventType: string;
      idempotencyKey: string | null;
      signature: string;
      verified: boolean;
      httpStatus: number;
      payloadJson: string;
      createdAt: string;
    }>;
  }> => {
    requireAuthHeader(req.authorization, ["viewer", "editor", "admin"]);
    const rows = await db.queryAll<{
      id: string;
      direction: string;
      event_type: string;
      idempotency_key: string | null;
      signature: string;
      verified: boolean;
      http_status: number;
      payload_json: unknown;
      created_at: string;
    }>`
      SELECT id, direction, event_type, idempotency_key, signature, verified, http_status,
             payload_json::text AS payload_json, created_at::text AS created_at
      FROM webhook_events
      ORDER BY created_at DESC
      LIMIT 50
    `;

    if (!rows) {
      throw APIError.internal("Failed to load webhook events");
    }

    return {
      events: rows.map((r) => ({
        id: r.id,
        direction: r.direction,
        eventType: r.event_type,
        idempotencyKey: r.idempotency_key,
        signature: r.signature,
        verified: Boolean(r.verified),
        httpStatus: r.http_status,
        payloadJson: typeof r.payload_json === "string" ? r.payload_json : JSON.stringify(r.payload_json),
        createdAt: r.created_at
      }))
    };
  }
);
