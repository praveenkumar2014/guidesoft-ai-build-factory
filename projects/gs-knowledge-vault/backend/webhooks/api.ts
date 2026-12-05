import crypto from "node:crypto";
import { api, APIError, Header } from "encore.dev/api";
import { Subscription } from "encore.dev/pubsub";
import { requireAuthHeader } from "../auth/api";
import { vaultDb } from "../core/db";
import { DocSyncEvent, docEventsTopic } from "../core/events";
import { hasRole, slugify, verifyWebhookSignature } from "../shared/security";
import { docSyncWebhookSchema } from "../shared/validation";

function getWebhookSecret(): string {
  return process.env.WEBHOOK_SIGNING_SECRET || "dev-only-webhook-secret-change-in-production";
}

export const docEventsAuditSubscription = new Subscription(
  docEventsTopic,
  "gs-knowledge-vault-doc-audit",
  {
    handler: async (event: DocSyncEvent) => {
      await vaultDb.exec`
        INSERT INTO audit_logs (id, actor_id, actor_email, action, resource_type, resource_id, details)
        VALUES (${`aud_${crypto.randomUUID()}`}, 'pubsub', ${event.actorEmail}, ${event.eventType}, 'document', ${event.documentId}, ${`Revision ${event.revision}: ${event.title}`})
      `;
    }
  }
);

export const inboundDocSync = api(
  { method: "POST", path: "/api/webhooks/doc-sync", expose: true },
  async (params: {
    event: "doc.sync" | "doc.upsert" | "doc.archive";
    collectionSlug: string;
    docSlug: string;
    title: string;
    summary?: string;
    contentMd: string;
    tags?: string[];
    status?: "draft" | "review" | "published" | "archived";
    sourceSystem?: string;
    signature?: Header<"X-GS-Signature">;
    timestamp?: Header<"X-GS-Timestamp">;
    idempotencyKey?: Header<"X-GS-Idempotency-Key">;
  }): Promise<{ accepted: boolean; documentId: string; revision: number }> => {
    const parsed = docSyncWebhookSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues.map((i) => i.message).join("; "));
    }

    const rawBody = JSON.stringify({
      event: params.event,
      collectionSlug: params.collectionSlug,
      docSlug: params.docSlug,
      title: params.title,
      summary: params.summary,
      contentMd: params.contentMd,
      tags: params.tags,
      status: params.status,
      sourceSystem: params.sourceSystem
    });

    const verification = verifyWebhookSignature({
      secret: getWebhookSecret(),
      signatureHeader: params.signature,
      timestampHeader: params.timestamp,
      rawBody,
      toleranceSeconds: Number(process.env.WEBHOOK_TOLERANCE_SECONDS || 300)
    });

    if (!verification.valid) {
      throw APIError.unauthenticated(verification.reason || "Invalid webhook signature");
    }

    const now = new Date().toISOString();
    const colSlug = slugify(parsed.data.collectionSlug);
    let col = await vaultDb.queryRow<{ id: string }>`
      SELECT id FROM collections WHERE slug = ${colSlug}
    `;
    if (!col) {
      const newColId = `col_${crypto.randomUUID()}`;
      await vaultDb.exec`
        INSERT INTO collections (id, title, slug, description, visibility, color, icon, created_at, updated_at)
        VALUES (${newColId}, ${parsed.data.collectionSlug}, ${colSlug}, 'Auto-provisioned via doc-sync webhook', 'internal', '#6366f1', 'webhook', ${now}, ${now})
      `;
      col = { id: newColId };
    }

    const docSlug = slugify(parsed.data.docSlug);
    const existingDoc = await vaultDb.queryRow<{ id: string; revision: number }>`
      SELECT id, revision FROM documents WHERE collection_id = ${col.id} AND slug = ${docSlug}
    `;

    let documentId: string;
    let revision: number;
    if (existingDoc) {
      documentId = existingDoc.id;
      revision = existingDoc.revision + 1;
      const nextStatus = parsed.data.event === "doc.archive" ? "archived" : parsed.data.status;
      await vaultDb.exec`
        UPDATE documents
        SET title = ${parsed.data.title}, summary = ${parsed.data.summary}, content_md = ${parsed.data.contentMd},
            tags = ${JSON.stringify(parsed.data.tags)}::jsonb, status = ${nextStatus}, revision = ${revision}, updated_at = ${now}
        WHERE id = ${documentId}
      `;
    } else {
      documentId = `doc_${crypto.randomUUID()}`;
      revision = 1;
      await vaultDb.exec`
        INSERT INTO documents (id, collection_id, title, slug, summary, content_md, tags, status, revision, created_at, updated_at)
        VALUES (${documentId}, ${col.id}, ${parsed.data.title}, ${docSlug}, ${parsed.data.summary}, ${parsed.data.contentMd}, ${JSON.stringify(parsed.data.tags)}::jsonb, ${parsed.data.status}, 1, ${now}, ${now})
      `;
    }

    await vaultDb.exec`
      INSERT INTO document_revisions (id, document_id, revision, title, content_md, change_note, created_at)
      VALUES (${`rev_${crypto.randomUUID()}`}, ${documentId}, ${revision}, ${parsed.data.title}, ${parsed.data.contentMd}, ${`Webhook ${parsed.data.event} from ${parsed.data.sourceSystem}`}, ${now})
    `;

    await vaultDb.exec`
      INSERT INTO webhook_deliveries (id, direction, event_type, target_url, idempotency_key, signature, status_code, status, payload, response_note, created_at)
      VALUES (${`wh_${crypto.randomUUID()}`}, 'inbound', ${parsed.data.event}, '/api/webhooks/doc-sync', ${params.idempotencyKey ?? ''}, ${params.signature ?? ''}, 202, 'accepted', ${rawBody}, ${`Synced doc ${documentId} rev ${revision}`}, ${now})
    `;

    return { accepted: true, documentId, revision };
  }
);

export const listWebhookDeliveries = api(
  { method: "GET", path: "/api/webhooks/deliveries", expose: true },
  async (params: { authorization?: Header<"Authorization"> }) => {
    const claims = requireAuthHeader(params.authorization);
    if (!hasRole(claims.role, ["admin", "editor"])) {
      throw APIError.permissionDenied("Editor or Admin role required to inspect webhooks");
    }
    const deliveries: Array<Record<string, unknown>> = [];
    for await (const row of vaultDb.query`
      SELECT id, direction, event_type, target_url, idempotency_key, status_code, status, response_note, created_at::text
      FROM webhook_deliveries
      ORDER BY created_at DESC
      LIMIT 50
    `) {
      deliveries.push(row);
    }
    return { deliveries };
  }
);
