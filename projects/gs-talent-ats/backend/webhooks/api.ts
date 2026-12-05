import crypto from "node:crypto";
import { api, APIError, Header } from "encore.dev/api";
import { Subscription } from "encore.dev/pubsub";
import { requireBearerUser } from "../auth/api.ts";
import { db } from "../core/db.ts";
import { CandidateStageTopic, type CandidateStageChangedEvent } from "../core/events.ts";
import { JobBoardWebhookSchema } from "../shared/schemas.ts";
import { verifyWebhookSignature } from "../shared/security.ts";

function getWebhookSecret(): string {
  const secret = process.env.WEBHOOK_SECRET;
  if (secret && secret.length >= 16) {
    return secret;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("WEBHOOK_SECRET must be configured in production");
  }
  return "dev-ephemeral-webhook-secret-change-me";
}

async function readRawBody(req: AsyncIterable<Uint8Array | string>): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

export const ingestJobBoardWebhook = api.raw(
  { expose: true, method: "POST", path: "/api/webhooks/job-boards" },
  async (req, res) => {
    const rawBody = await readRawBody(req);
    const sigHeader = req.headers["x-gs-signature"];
    const tsHeader = req.headers["x-gs-timestamp"];
    const idempotencyKey =
      typeof req.headers["x-gs-idempotency-key"] === "string"
        ? req.headers["x-gs-idempotency-key"]
        : crypto.createHash("sha256").update(rawBody).digest("hex").slice(0, 24);

    const verification = verifyWebhookSignature({
      rawBody,
      signatureHeader: Array.isArray(sigHeader) ? sigHeader[0] : sigHeader,
      timestampHeader: Array.isArray(tsHeader) ? tsHeader[0] : tsHeader,
      secret: getWebhookSecret(),
    });

    const now = new Date().toISOString();
    if (!verification.valid) {
      await db.exec`
        INSERT INTO webhook_events (
          id, direction, provider, event_type, idempotency_key, signature_valid,
          status, payload_json, response_json, error_message, created_at
        )
        VALUES (
          ${crypto.randomUUID()}, 'inbound', 'unknown', 'job_board', ${idempotencyKey}, false,
          'rejected', ${rawBody}, '{}', ${verification.reason ?? "Invalid signature"}, ${now}
        )
      `;
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: verification.reason ?? "Unauthorized webhook signature" }));
      return;
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawBody);
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Invalid JSON payload" }));
      return;
    }

    const parsed = JobBoardWebhookSchema.safeParse(parsedJson);
    if (!parsed.success) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: parsed.error.issues[0]?.message ?? "Invalid webhook payload" }));
      return;
    }

    const existingIdem = await db.queryRow<{ id: string }>`
      SELECT id FROM webhook_events
      WHERE direction = 'inbound' AND idempotency_key = ${idempotencyKey} AND status = 'processed'
    `;
    if (existingIdem) {
      res.writeHead(202, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ accepted: true, deduplicated: true, idempotency_key: idempotencyKey }));
      return;
    }

    const reqRow = parsed.data.requisition_id
      ? await db.queryRow<{ id: string }>`SELECT id FROM requisitions WHERE id = ${parsed.data.requisition_id}`
      : parsed.data.requisition_code
        ? await db.queryRow<{ id: string }>`SELECT id FROM requisitions WHERE code = ${parsed.data.requisition_code}`
        : await db.queryRow<{ id: string }>`SELECT id FROM requisitions WHERE status = 'open' ORDER BY created_at DESC LIMIT 1`;

    if (!reqRow) {
      res.writeHead(404, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: "Matching requisition not found" }));
      return;
    }

    const email = parsed.data.candidate.email.toLowerCase();
    const existingApp = await db.queryRow<{ id: string }>`
      SELECT id FROM applications WHERE requisition_id = ${reqRow.id} AND candidate_email = ${email}
    `;

    let applicationId = existingApp?.id ?? "";
    if (!applicationId) {
      applicationId = crypto.randomUUID();
      await db.exec`
        INSERT INTO applications (
          id, requisition_id, candidate_name, candidate_email, candidate_phone, location,
          source, current_stage, status, resume_url, linkedin_url, skills_json, notes,
          rating_avg, scorecard_count, external_id, created_at, updated_at
        )
        VALUES (
          ${applicationId}, ${reqRow.id}, ${parsed.data.candidate.name}, ${email},
          ${parsed.data.candidate.phone}, ${parsed.data.candidate.location}, 'webhook',
          'applied', 'active', ${parsed.data.candidate.resume_url}, ${parsed.data.candidate.linkedin_url},
          ${JSON.stringify(parsed.data.candidate.skills)}, ${parsed.data.candidate.notes},
          0, 0, ${parsed.data.candidate.external_id}, ${now}, ${now}
        )
      `;
    }

    await db.exec`
      INSERT INTO webhook_events (
        id, direction, provider, event_type, idempotency_key, signature_valid,
        status, payload_json, response_json, error_message, created_at
      )
      VALUES (
        ${crypto.randomUUID()}, 'inbound', ${parsed.data.provider}, ${parsed.data.event_type},
        ${idempotencyKey}, true, 'processed', ${rawBody},
        ${JSON.stringify({ application_id: applicationId, requisition_id: reqRow.id })}, '', ${now}
      )
    `;

    res.writeHead(202, { "Content-Type": "application/json" });
    res.end(
      JSON.stringify({
        accepted: true,
        application_id: applicationId,
        requisition_id: reqRow.id,
        idempotency_key: idempotencyKey,
      })
    );
  }
);

export const listWebhookEvents = api(
  { expose: true, method: "GET", path: "/api/webhooks/events" },
  async (params: { authorization?: Header<"Authorization"> }) => {
    requireBearerUser(params.authorization, ["admin", "editor"]);
    const events: Array<{
      id: string;
      direction: string;
      provider: string;
      event_type: string;
      idempotency_key: string;
      signature_valid: boolean;
      status: string;
      error_message: string;
      created_at: string;
    }> = [];
    for await (const row of db.query<{
      id: string;
      direction: string;
      provider: string;
      event_type: string;
      idempotency_key: string;
      signature_valid: boolean;
      status: string;
      error_message: string;
      created_at: string;
    }>`
      SELECT id, direction, provider, event_type, idempotency_key, signature_valid,
             status, error_message, created_at
      FROM webhook_events
      ORDER BY created_at DESC
      LIMIT 50
    `) {
      events.push({
        id: row.id,
        direction: row.direction,
        provider: row.provider,
        event_type: row.event_type,
        idempotency_key: row.idempotency_key,
        signature_valid: Boolean(row.signature_valid),
        status: row.status,
        error_message: row.error_message,
        created_at: String(row.created_at),
      });
    }
    return { events };
  }
);

export const stageChangeOutboundRelay = new Subscription(
  CandidateStageTopic,
  "gs-talent-ats-outbound-stage-webhook",
  {
    handler: async (event: CandidateStageChangedEvent) => {
      const now = new Date().toISOString();
      await db.exec`
        INSERT INTO webhook_events (
          id, direction, provider, event_type, idempotency_key, signature_valid,
          status, payload_json, response_json, error_message, created_at
        )
        VALUES (
          ${crypto.randomUUID()}, 'outbound', 'internal_relay', 'application.stage_changed',
          ${`${event.applicationId}:${event.toStage}:${event.occurredAt}`}, true,
          'delivered', ${JSON.stringify(event)}, '{"relayed":true}', '', ${now}
        )
      `;
    },
  }
);
