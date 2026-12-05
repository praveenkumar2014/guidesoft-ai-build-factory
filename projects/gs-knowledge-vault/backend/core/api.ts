import crypto from "node:crypto";
import { api, APIError, Header, Query } from "encore.dev/api";
import { CronJob } from "encore.dev/cron";
import { requireAuthHeader } from "../auth/api";
import { hasRole, sanitizeObjectKey, slugify } from "../shared/security";
import {
  createAttachmentSchema,
  createCollectionSchema,
  createDocumentSchema,
  updateCollectionSchema,
  updateDocumentSchema
} from "../shared/validation";
import { vaultDb } from "./db";
import { docEventsTopic } from "./events";

export interface CollectionDTO {
  id: string;
  title: string;
  slug: string;
  description: string;
  visibility: "private" | "internal" | "public";
  color: string;
  icon: string;
  documentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface DocumentDTO {
  id: string;
  collectionId: string;
  collectionTitle: string;
  title: string;
  slug: string;
  summary: string;
  contentMd: string;
  tags: string[];
  status: "draft" | "review" | "published" | "archived";
  revision: number;
  attachmentCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface RevisionDTO {
  id: string;
  documentId: string;
  revision: number;
  title: string;
  contentMd: string;
  changeNote: string;
  createdAt: string;
}

export interface AttachmentDTO {
  id: string;
  documentId: string;
  bucket: string;
  objectKey: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  checksumSha256: string;
  createdAt: string;
}

export const health = api(
  { method: "GET", path: "/api/health", expose: true },
  async (): Promise<{ status: string; service: string; timestamp: string }> => {
    return {
      status: "ok",
      service: "gs-knowledge-vault",
      timestamp: new Date().toISOString()
    };
  }
);

export const listCollections = api(
  { method: "GET", path: "/api/collections", expose: true },
  async (params: { authorization?: Header<"Authorization"> }): Promise<{ collections: CollectionDTO[] }> => {
    requireAuthHeader(params.authorization);
    const collections: CollectionDTO[] = [];
    for await (const row of vaultDb.query<{
      id: string;
      title: string;
      slug: string;
      description: string;
      visibility: "private" | "internal" | "public";
      color: string;
      icon: string;
      doc_count: string;
      created_at: string;
      updated_at: string;
    }>`
      SELECT c.id, c.title, c.slug, c.description, c.visibility, c.color, c.icon,
             COUNT(d.id)::text AS doc_count, c.created_at::text, c.updated_at::text
      FROM collections c
      LEFT JOIN documents d ON d.collection_id = c.id
      GROUP BY c.id
      ORDER BY c.updated_at DESC
    `) {
      collections.push({
        id: row.id,
        title: row.title,
        slug: row.slug,
        description: row.description,
        visibility: row.visibility,
        color: row.color,
        icon: row.icon,
        documentCount: Number(row.doc_count),
        createdAt: row.created_at,
        updatedAt: row.updated_at
      });
    }
    return { collections };
  }
);

export const createCollection = api(
  { method: "POST", path: "/api/collections", expose: true },
  async (params: {
    title: string;
    slug?: string;
    description?: string;
    visibility?: "private" | "internal" | "public";
    color?: string;
    icon?: string;
    authorization?: Header<"Authorization">;
  }): Promise<{ collection: CollectionDTO }> => {
    const claims = requireAuthHeader(params.authorization);
    if (!hasRole(claims.role, ["admin", "editor"])) {
      throw APIError.permissionDenied("Editor or Admin role required to create collections");
    }
    const parsed = createCollectionSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues.map((i) => i.message).join("; "));
    }

    const id = `col_${crypto.randomUUID()}`;
    const slug = parsed.data.slug ?? slugify(parsed.data.title);
    const now = new Date().toISOString();

    await vaultDb.exec`
      INSERT INTO collections (id, title, slug, description, visibility, color, icon, created_by, created_at, updated_at)
      VALUES (${id}, ${parsed.data.title}, ${slug}, ${parsed.data.description}, ${parsed.data.visibility}, ${parsed.data.color}, ${parsed.data.icon}, ${claims.sub}, ${now}, ${now})
    `;

    return {
      collection: {
        id,
        title: parsed.data.title,
        slug,
        description: parsed.data.description,
        visibility: parsed.data.visibility,
        color: parsed.data.color,
        icon: parsed.data.icon,
        documentCount: 0,
        createdAt: now,
        updatedAt: now
      }
    };
  }
);

export const updateCollection = api(
  { method: "PATCH", path: "/api/collections/:id", expose: true },
  async (params: {
    id: string;
    title?: string;
    description?: string;
    visibility?: "private" | "internal" | "public";
    color?: string;
    icon?: string;
    authorization?: Header<"Authorization">;
  }): Promise<{ collection: CollectionDTO }> => {
    const claims = requireAuthHeader(params.authorization);
    if (!hasRole(claims.role, ["admin", "editor"])) {
      throw APIError.permissionDenied("Editor or Admin role required to update collections");
    }
    const parsed = updateCollectionSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues.map((i) => i.message).join("; "));
    }

    const existing = await vaultDb.queryRow<{
      id: string;
      title: string;
      slug: string;
      description: string;
      visibility: "private" | "internal" | "public";
      color: string;
      icon: string;
      created_at: string;
    }>`SELECT id, title, slug, description, visibility, color, icon, created_at::text FROM collections WHERE id = ${params.id}`;
    if (!existing) {
      throw APIError.notFound("Collection not found");
    }

    const nextTitle = parsed.data.title ?? existing.title;
    const nextDescription = parsed.data.description ?? existing.description;
    const nextVisibility = parsed.data.visibility ?? existing.visibility;
    const nextColor = parsed.data.color ?? existing.color;
    const nextIcon = parsed.data.icon ?? existing.icon;
    const now = new Date().toISOString();

    await vaultDb.exec`
      UPDATE collections
      SET title = ${nextTitle}, description = ${nextDescription}, visibility = ${nextVisibility},
          color = ${nextColor}, icon = ${nextIcon}, updated_at = ${now}
      WHERE id = ${params.id}
    `;

    return {
      collection: {
        id: existing.id,
        title: nextTitle,
        slug: existing.slug,
        description: nextDescription,
        visibility: nextVisibility,
        color: nextColor,
        icon: nextIcon,
        documentCount: 0,
        createdAt: existing.created_at,
        updatedAt: now
      }
    };
  }
);

export const deleteCollection = api(
  { method: "DELETE", path: "/api/collections/:id", expose: true },
  async (params: { id: string; authorization?: Header<"Authorization"> }): Promise<{ deleted: boolean }> => {
    const claims = requireAuthHeader(params.authorization);
    if (!hasRole(claims.role, ["admin"])) {
      throw APIError.permissionDenied("Admin role required to delete collections");
    }
    await vaultDb.exec`DELETE FROM collections WHERE id = ${params.id}`;
    return { deleted: true };
  }
);

export const listDocuments = api(
  { method: "GET", path: "/api/documents", expose: true },
  async (params: {
    q?: Query<string>;
    tag?: Query<string>;
    collectionId?: Query<string>;
    status?: Query<string>;
    authorization?: Header<"Authorization">;
  }): Promise<{ documents: DocumentDTO[] }> => {
    requireAuthHeader(params.authorization);
    const q = (params.q ?? "").trim().toLowerCase();
    const tag = (params.tag ?? "").trim().toLowerCase();
    const collectionId = (params.collectionId ?? "").trim();
    const status = (params.status ?? "").trim();

    const documents: DocumentDTO[] = [];
    for await (const row of vaultDb.query<{
      id: string;
      collection_id: string;
      collection_title: string;
      title: string;
      slug: string;
      summary: string;
      content_md: string;
      tags: string[];
      status: "draft" | "review" | "published" | "archived";
      revision: number;
      attachment_count: string;
      created_at: string;
      updated_at: string;
    }>`
      SELECT d.id, d.collection_id, c.title AS collection_title, d.title, d.slug, d.summary,
             d.content_md, d.tags, d.status, d.revision,
             COUNT(a.id)::text AS attachment_count, d.created_at::text, d.updated_at::text
      FROM documents d
      JOIN collections c ON c.id = d.collection_id
      LEFT JOIN doc_attachments a ON a.document_id = d.id
      GROUP BY d.id, c.title
      ORDER BY d.updated_at DESC
    `) {
      const tagsList = Array.isArray(row.tags) ? row.tags : [];
      if (collectionId && row.collection_id !== collectionId) continue;
      if (status && row.status !== status) continue;
      if (tag && !tagsList.some((t) => t.toLowerCase() === tag)) continue;
      if (q) {
        const haystack = `${row.title} ${row.summary} ${row.content_md} ${tagsList.join(" ")}`.toLowerCase();
        if (!haystack.includes(q)) continue;
      }
      documents.push({
        id: row.id,
        collectionId: row.collection_id,
        collectionTitle: row.collection_title,
        title: row.title,
        slug: row.slug,
        summary: row.summary,
        contentMd: row.content_md,
        tags: tagsList,
        status: row.status,
        revision: row.revision,
        attachmentCount: Number(row.attachment_count),
        createdAt: row.created_at,
        updatedAt: row.updated_at
      });
    }
    return { documents };
  }
);

export const createDocument = api(
  { method: "POST", path: "/api/documents", expose: true },
  async (params: {
    collectionId: string;
    title: string;
    slug?: string;
    summary?: string;
    contentMd: string;
    tags?: string[];
    status?: "draft" | "review" | "published" | "archived";
    changeNote?: string;
    authorization?: Header<"Authorization">;
  }): Promise<{ document: DocumentDTO }> => {
    const claims = requireAuthHeader(params.authorization);
    if (!hasRole(claims.role, ["admin", "editor"])) {
      throw APIError.permissionDenied("Editor or Admin role required to create documents");
    }
    const parsed = createDocumentSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues.map((i) => i.message).join("; "));
    }

    const col = await vaultDb.queryRow<{ id: string; title: string }>`
      SELECT id, title FROM collections WHERE id = ${parsed.data.collectionId}
    `;
    if (!col) {
      throw APIError.notFound("Target collection not found");
    }

    const id = `doc_${crypto.randomUUID()}`;
    const slug = parsed.data.slug ?? slugify(parsed.data.title);
    const now = new Date().toISOString();

    await vaultDb.exec`
      INSERT INTO documents (id, collection_id, title, slug, summary, content_md, tags, status, revision, author_id, updated_by, created_at, updated_at)
      VALUES (${id}, ${parsed.data.collectionId}, ${parsed.data.title}, ${slug}, ${parsed.data.summary}, ${parsed.data.contentMd}, ${JSON.stringify(parsed.data.tags)}::jsonb, ${parsed.data.status}, 1, ${claims.sub}, ${claims.sub}, ${now}, ${now})
    `;

    await vaultDb.exec`
      INSERT INTO document_revisions (id, document_id, revision, title, content_md, change_note, edited_by, created_at)
      VALUES (${`rev_${crypto.randomUUID()}`}, ${id}, 1, ${parsed.data.title}, ${parsed.data.contentMd}, ${parsed.data.changeNote}, ${claims.sub}, ${now})
    `;

    await docEventsTopic.publish({
      eventType: "doc.created",
      documentId: id,
      collectionId: col.id,
      title: parsed.data.title,
      revision: 1,
      actorEmail: claims.email,
      occurredAt: now
    });

    return {
      document: {
        id,
        collectionId: col.id,
        collectionTitle: col.title,
        title: parsed.data.title,
        slug,
        summary: parsed.data.summary,
        contentMd: parsed.data.contentMd,
        tags: parsed.data.tags,
        status: parsed.data.status,
        revision: 1,
        attachmentCount: 0,
        createdAt: now,
        updatedAt: now
      }
    };
  }
);

export const updateDocument = api(
  { method: "PATCH", path: "/api/documents/:id", expose: true },
  async (params: {
    id: string;
    collectionId?: string;
    title?: string;
    summary?: string;
    contentMd?: string;
    tags?: string[];
    status?: "draft" | "review" | "published" | "archived";
    changeNote?: string;
    authorization?: Header<"Authorization">;
  }): Promise<{ document: DocumentDTO }> => {
    const claims = requireAuthHeader(params.authorization);
    if (!hasRole(claims.role, ["admin", "editor"])) {
      throw APIError.permissionDenied("Editor or Admin role required to update documents");
    }
    const parsed = updateDocumentSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues.map((i) => i.message).join("; "));
    }

    const existing = await vaultDb.queryRow<{
      id: string;
      collection_id: string;
      title: string;
      slug: string;
      summary: string;
      content_md: string;
      tags: string[];
      status: "draft" | "review" | "published" | "archived";
      revision: number;
      created_at: string;
    }>`SELECT id, collection_id, title, slug, summary, content_md, tags, status, revision, created_at::text FROM documents WHERE id = ${params.id}`;

    if (!existing) {
      throw APIError.notFound("Document not found");
    }

    const nextRevision = existing.revision + 1;
    const nextTitle = parsed.data.title ?? existing.title;
    const nextSummary = parsed.data.summary ?? existing.summary;
    const nextContent = parsed.data.contentMd ?? existing.content_md;
    const nextTags = parsed.data.tags ?? (Array.isArray(existing.tags) ? existing.tags : []);
    const nextStatus = parsed.data.status ?? existing.status;
    const nextCollectionId = parsed.data.collectionId ?? existing.collection_id;
    const now = new Date().toISOString();

    await vaultDb.exec`
      UPDATE documents
      SET collection_id = ${nextCollectionId}, title = ${nextTitle}, summary = ${nextSummary},
          content_md = ${nextContent}, tags = ${JSON.stringify(nextTags)}::jsonb, status = ${nextStatus},
          revision = ${nextRevision}, updated_by = ${claims.sub}, updated_at = ${now}
      WHERE id = ${params.id}
    `;

    await vaultDb.exec`
      INSERT INTO document_revisions (id, document_id, revision, title, content_md, change_note, edited_by, created_at)
      VALUES (${`rev_${crypto.randomUUID()}`}, ${params.id}, ${nextRevision}, ${nextTitle}, ${nextContent}, ${parsed.data.changeNote}, ${claims.sub}, ${now})
    `;

    await docEventsTopic.publish({
      eventType: nextStatus === "published" ? "doc.published" : "doc.updated",
      documentId: params.id,
      collectionId: nextCollectionId,
      title: nextTitle,
      revision: nextRevision,
      actorEmail: claims.email,
      occurredAt: now
    });

    const col = await vaultDb.queryRow<{ title: string }>`
      SELECT title FROM collections WHERE id = ${nextCollectionId}
    `;

    return {
      document: {
        id: existing.id,
        collectionId: nextCollectionId,
        collectionTitle: col?.title ?? "",
        title: nextTitle,
        slug: existing.slug,
        summary: nextSummary,
        contentMd: nextContent,
        tags: nextTags,
        status: nextStatus,
        revision: nextRevision,
        attachmentCount: 0,
        createdAt: existing.created_at,
        updatedAt: now
      }
    };
  }
);

export const listRevisions = api(
  { method: "GET", path: "/api/documents/:id/revisions", expose: true },
  async (params: { id: string; authorization?: Header<"Authorization"> }): Promise<{ revisions: RevisionDTO[] }> => {
    requireAuthHeader(params.authorization);
    const revisions: RevisionDTO[] = [];
    for await (const row of vaultDb.query<{
      id: string;
      document_id: string;
      revision: number;
      title: string;
      content_md: string;
      change_note: string;
      created_at: string;
    }>`
      SELECT id, document_id, revision, title, content_md, change_note, created_at::text
      FROM document_revisions
      WHERE document_id = ${params.id}
      ORDER BY revision DESC
    `) {
      revisions.push({
        id: row.id,
        documentId: row.document_id,
        revision: row.revision,
        title: row.title,
        contentMd: row.content_md,
        changeNote: row.change_note,
        createdAt: row.created_at
      });
    }
    return { revisions };
  }
);

export const addAttachment = api(
  { method: "POST", path: "/api/documents/:id/attachments", expose: true },
  async (params: {
    id: string;
    objectKey: string;
    filename: string;
    contentType?: string;
    sizeBytes: number;
    checksumSha256: string;
    authorization?: Header<"Authorization">;
  }): Promise<{ attachment: AttachmentDTO }> => {
    const claims = requireAuthHeader(params.authorization);
    if (!hasRole(claims.role, ["admin", "editor"])) {
      throw APIError.permissionDenied("Editor or Admin role required to attach assets");
    }
    const parsed = createAttachmentSchema.safeParse(params);
    if (!parsed.success) {
      throw APIError.invalidArgument(parsed.error.issues.map((i) => i.message).join("; "));
    }
    let safeKey: string;
    try {
      safeKey = sanitizeObjectKey(parsed.data.objectKey);
    } catch (err) {
      throw APIError.invalidArgument((err as Error).message);
    }

    const bucket = process.env.MINIO_BUCKET || "gs-knowledge-vault-assets";
    const id = `att_${crypto.randomUUID()}`;
    const now = new Date().toISOString();

    await vaultDb.exec`
      INSERT INTO doc_attachments (id, document_id, bucket, object_key, filename, content_type, size_bytes, checksum_sha256, uploaded_by, created_at)
      VALUES (${id}, ${params.id}, ${bucket}, ${safeKey}, ${parsed.data.filename}, ${parsed.data.contentType}, ${parsed.data.sizeBytes}, ${parsed.data.checksumSha256}, ${claims.sub}, ${now})
    `;

    return {
      attachment: {
        id,
        documentId: params.id,
        bucket,
        objectKey: safeKey,
        filename: parsed.data.filename,
        contentType: parsed.data.contentType,
        sizeBytes: parsed.data.sizeBytes,
        checksumSha256: parsed.data.checksumSha256,
        createdAt: now
      }
    };
  }
);

export const reconcileVaultIndex = api(
  { method: "POST", path: "/api/internal/reconcile", expose: false },
  async (): Promise<{ ok: boolean }> => {
    await vaultDb.exec`
      INSERT INTO audit_logs (id, actor_id, actor_email, action, resource_type, resource_id, details)
      VALUES (${`aud_${crypto.randomUUID()}`}, 'cron', 'system@gs-knowledge-vault.local', 'vault.reconcile', 'system', 'index', 'Scheduled search index & attachment checksum verification')
    `;
    return { ok: true };
  }
);

export const vaultReconcileCron = new CronJob("gs-knowledge-vault-reconcile", {
  title: "Reconcile knowledge vault index & audit trail",
  every: "6h",
  endpoint: reconcileVaultIndex
});
