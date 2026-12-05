import { z } from "zod";

export const roleEnum = z.enum(["admin", "editor", "viewer"]);
export const visibilityEnum = z.enum(["private", "internal", "public"]);
export const docStatusEnum = z.enum(["draft", "review", "published", "archived"]);

export const registerSchema = z.object({
  email: z.string().trim().email("Valid email is required").max(200),
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(120),
  password: z.string().min(8, "Password must be at least 8 characters").max(128)
});

export const loginSchema = z.object({
  email: z.string().trim().email("Valid email is required"),
  password: z.string().min(1, "Password is required")
});

export const updateUserRoleSchema = z.object({
  role: roleEnum
});

export const createCollectionSchema = z.object({
  title: z.string().trim().min(2, "Collection title is required").max(120),
  slug: z.string().trim().min(2).max(100).regex(/^[a-z0-9-]+$/).optional(),
  description: z.string().trim().max(600).default(""),
  visibility: visibilityEnum.default("internal"),
  color: z.string().trim().regex(/^#[0-9a-fA-F]{6}$/).default("#0284c7"),
  icon: z.string().trim().min(1).max(40).default("folder")
});

export const updateCollectionSchema = createCollectionSchema.partial();

export const createDocumentSchema = z.object({
  collectionId: z.string().trim().min(1, "collectionId is required"),
  title: z.string().trim().min(2, "Document title is required").max(200),
  slug: z.string().trim().min(2).max(120).regex(/^[a-z0-9-]+$/).optional(),
  summary: z.string().trim().max(500).default(""),
  contentMd: z.string().min(1, "Markdown content is required").max(200_000),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  status: docStatusEnum.default("draft"),
  changeNote: z.string().trim().max(300).default("Initial document creation")
});

export const updateDocumentSchema = z.object({
  collectionId: z.string().trim().min(1).optional(),
  title: z.string().trim().min(2).max(200).optional(),
  summary: z.string().trim().max(500).optional(),
  contentMd: z.string().min(1).max(200_000).optional(),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  status: docStatusEnum.optional(),
  changeNote: z.string().trim().max(300).default("Updated markdown document")
});

export const createAttachmentSchema = z.object({
  objectKey: z.string().trim().min(3).max(300),
  filename: z.string().trim().min(1).max(200),
  contentType: z.string().trim().min(3).max(120).default("application/octet-stream"),
  sizeBytes: z.number().int().min(1).max(500 * 1024 * 1024),
  checksumSha256: z.string().trim().regex(/^[a-fA-F0-9]{64}$/, "checksumSha256 must be a 64-char hex digest")
});

export const docSyncWebhookSchema = z.object({
  event: z.enum(["doc.sync", "doc.upsert", "doc.archive"]),
  collectionSlug: z.string().trim().min(2).max(100),
  docSlug: z.string().trim().min(2).max(120),
  title: z.string().trim().min(2).max(200),
  summary: z.string().trim().max(500).default(""),
  contentMd: z.string().min(1).max(200_000),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  status: docStatusEnum.default("published"),
  sourceSystem: z.string().trim().min(1).max(80).default("external-sync")
});

export const triggerOutboundWebhookSchema = z.object({
  targetUrl: z.string().trim().url("Valid targetUrl is required"),
  eventType: z.enum(["doc.published", "doc.updated", "collection.synced"]).default("doc.published"),
  documentId: z.string().trim().min(1)
});
