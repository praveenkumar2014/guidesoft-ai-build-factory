import crypto from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { RunningServer, startServer } from "../backend/server.ts";
import { signWebhookPayload } from "../backend/shared/security.ts";

const TEST_JWT_SECRET = "test-jwt-secret-0123456789abcdef0123456789abcdef";
const TEST_WEBHOOK_SECRET = "test-webhook-secret-fedcba9876543210fedcba9876543210";

let srv: RunningServer;
let baseUrl: string;

let adminToken = "";
let viewerToken = "";
let editorToken = "";
let editorUserId = "";

let createdCollectionId = "";
let createdDocumentId = "";

async function request(
  path: string,
  options: {
    method?: string;
    token?: string;
    body?: unknown;
    rawBody?: string;
    headers?: Record<string, string>;
  } = {}
) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers || {})
  };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  const body =
    options.rawBody !== undefined
      ? options.rawBody
      : options.body !== undefined
        ? JSON.stringify(options.body)
        : undefined;

  const res = await fetch(`${baseUrl}${path}`, {
    method: options.method || "GET",
    headers,
    body
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, data: json as Record<string, any> };
}

beforeAll(async () => {
  srv = await startServer({
    port: 0,
    dbPath: ":memory:",
    jwtSecret: TEST_JWT_SECRET,
    webhookSecret: TEST_WEBHOOK_SECRET,
    minioBucket: "gs-knowledge-vault-assets",
    seedSampleData: true
  });
  baseUrl = `http://127.0.0.1:${srv.port}`;
});

afterAll(async () => {
  await srv.close();
});

describe("GS Knowledge Vault & Docs Studio Integration Tests", () => {
  it("returns 200 OK on /api/health", async () => {
    const res = await request("/api/health");
    expect(res.status).toBe(200);
    expect(res.data.status).toBe("ok");
    expect(res.data.service).toBe("gs-knowledge-vault");
    expect(res.data.minioBucket).toBe("gs-knowledge-vault-assets");
  });

  it("rejects unauthenticated requests with 401", async () => {
    const colRes = await request("/api/collections");
    expect(colRes.status).toBe(401);

    const docRes = await request("/api/documents");
    expect(docRes.status).toBe(401);

    const meRes = await request("/api/auth/me");
    expect(meRes.status).toBe(401);
  });

  it("bootstraps first user as admin, subsequent users as viewer, and allows admin role promotion", async () => {
    const adminReg = await request("/api/auth/register", {
      method: "POST",
      body: {
        email: "admin@guidesoft.local",
        name: "Vault Admin",
        password: "StrongPassword123!"
      }
    });
    expect(adminReg.status).toBe(201);
    expect(adminReg.data.user.role).toBe("admin");
    adminToken = adminReg.data.token;

    const viewerReg = await request("/api/auth/register", {
      method: "POST",
      body: {
        email: "viewer@guidesoft.local",
        name: "Vault Viewer",
        password: "ViewerPassword123!"
      }
    });
    expect(viewerReg.status).toBe(201);
    expect(viewerReg.data.user.role).toBe("viewer");
    viewerToken = viewerReg.data.token;

    const editorReg = await request("/api/auth/register", {
      method: "POST",
      body: {
        email: "editor@guidesoft.local",
        name: "Vault Editor",
        password: "EditorPassword123!"
      }
    });
    expect(editorReg.status).toBe(201);
    expect(editorReg.data.user.role).toBe("viewer");
    editorUserId = editorReg.data.user.id;

    // Admin promotes user to editor
    const promoteRes = await request(`/api/users/${editorUserId}/role`, {
      method: "PATCH",
      token: adminToken,
      body: { role: "editor" }
    });
    expect(promoteRes.status).toBe(200);
    expect(promoteRes.data.user.role).toBe("editor");

    // Editor logs in to get token with editor claim
    const loginRes = await request("/api/auth/login", {
      method: "POST",
      body: {
        email: "editor@guidesoft.local",
        password: "EditorPassword123!"
      }
    });
    expect(loginRes.status).toBe(200);
    expect(loginRes.data.user.role).toBe("editor");
    editorToken = loginRes.data.token;

    // Invalid password rejected with 401
    const badLogin = await request("/api/auth/login", {
      method: "POST",
      body: {
        email: "editor@guidesoft.local",
        password: "WrongPassword!"
      }
    });
    expect(badLogin.status).toBe(401);
  });

  it("enforces RBAC across viewer, editor, and admin roles", async () => {
    // Viewer cannot create collections or documents or inspect users
    const viewerCol = await request("/api/collections", {
      method: "POST",
      token: viewerToken,
      body: { title: "Unauthorized Collection" }
    });
    expect(viewerCol.status).toBe(403);

    const viewerUsers = await request("/api/users", { token: viewerToken });
    expect(viewerUsers.status).toBe(403);

    const viewerWebhooks = await request("/api/webhooks/deliveries", { token: viewerToken });
    expect(viewerWebhooks.status).toBe(403);

    // Editor CAN create collection, but CANNOT delete collection or list users
    const editorCol = await request("/api/collections", {
      method: "POST",
      token: editorToken,
      body: {
        title: "Cloud Runbooks",
        description: "Operational guides for Kubernetes and Postgres",
        visibility: "internal",
        color: "#0ea5e9"
      }
    });
    expect(editorCol.status).toBe(201);
    createdCollectionId = editorCol.data.collection.id;

    const editorDelCol = await request(`/api/collections/${createdCollectionId}`, {
      method: "DELETE",
      token: editorToken
    });
    expect(editorDelCol.status).toBe(403);

    const editorUsers = await request("/api/users", { token: editorToken });
    expect(editorUsers.status).toBe(403);
  });

  it("supports markdown document CRUD, revision counter increments, tag filtering, and full-text search", async () => {
    // Create document (revision 1)
    const createDoc = await request("/api/documents", {
      method: "POST",
      token: editorToken,
      body: {
        collectionId: createdCollectionId,
        title: "PostgreSQL Read Replica Guide",
        summary: "Configuring streaming WAL replication and pg_stat_statements",
        contentMd: "# Read Replicas\n\nUse `wal_level = replica` for zero-downtime read scaling.",
        tags: ["postgres", "replication", "sre"],
        status: "draft",
        changeNote: "Initial replica draft"
      }
    });
    expect(createDoc.status).toBe(201);
    expect(createDoc.data.document.revision).toBe(1);
    createdDocumentId = createDoc.data.document.id;

    // Update document -> revision 2
    const update1 = await request(`/api/documents/${createdDocumentId}`, {
      method: "PATCH",
      token: editorToken,
      body: {
        status: "review",
        contentMd: "# Read Replicas\n\nUse `wal_level = replica` and monitor replication lag.",
        changeNote: "Added replication lag monitoring"
      }
    });
    expect(update1.status).toBe(200);
    expect(update1.data.document.revision).toBe(2);

    // Update document -> revision 3
    const update2 = await request(`/api/documents/${createdDocumentId}`, {
      method: "PATCH",
      token: editorToken,
      body: {
        status: "published",
        changeNote: "Approved and published"
      }
    });
    expect(update2.status).toBe(200);
    expect(update2.data.document.revision).toBe(3);

    // Verify revision history count = 3
    const revRes = await request(`/api/documents/${createdDocumentId}/revisions`, {
      token: viewerToken
    });
    expect(revRes.status).toBe(200);
    expect(revRes.data.revisions.length).toBe(3);
    expect(revRes.data.revisions[0].revision).toBe(3);

    // Tag filter
    const tagSearch = await request("/api/documents?tag=replication", { token: viewerToken });
    expect(tagSearch.status).toBe(200);
    expect(tagSearch.data.documents.some((d: any) => d.id === createdDocumentId)).toBe(true);

    // Full-text search
    const ftsSearch = await request("/api/documents?q=wal_level", { token: viewerToken });
    expect(ftsSearch.status).toBe(200);
    expect(ftsSearch.data.documents.length).toBe(1);
    expect(ftsSearch.data.documents[0].id).toBe(createdDocumentId);
  });

  it("validates MinIO object attachment metadata and blocks path traversal", async () => {
    const validSha = crypto.createHash("sha256").update("diagram-bytes").digest("hex");

    // Path traversal blocked with 400
    const badKey = await request(`/api/documents/${createdDocumentId}/attachments`, {
      method: "POST",
      token: editorToken,
      body: {
        objectKey: "../../etc/passwd",
        filename: "passwd",
        contentType: "text/plain",
        sizeBytes: 120,
        checksumSha256: validSha
      }
    });
    expect(badKey.status).toBe(400);

    // Invalid checksum blocked with 400
    const badSha = await request(`/api/documents/${createdDocumentId}/attachments`, {
      method: "POST",
      token: editorToken,
      body: {
        objectKey: "diagrams/replica-topology.png",
        filename: "replica-topology.png",
        contentType: "image/png",
        sizeBytes: 4096,
        checksumSha256: "not-a-valid-sha"
      }
    });
    expect(badSha.status).toBe(400);

    // Valid MinIO object attachment metadata succeeds
    const okAtt = await request(`/api/documents/${createdDocumentId}/attachments`, {
      method: "POST",
      token: editorToken,
      body: {
        objectKey: "diagrams/replica-topology.png",
        filename: "replica-topology.png",
        contentType: "image/png",
        sizeBytes: 4096,
        checksumSha256: validSha
      }
    });
    expect(okAtt.status).toBe(201);
    expect(okAtt.data.attachment.bucket).toBe("gs-knowledge-vault-assets");
    expect(okAtt.data.attachment.objectKey).toBe("diagrams/replica-topology.png");
  });

  it("returns 400 on Zod schema validation errors", async () => {
    const badReg = await request("/api/auth/register", {
      method: "POST",
      body: { email: "invalid-email", name: "A", password: "123" }
    });
    expect(badReg.status).toBe(400);

    const badCol = await request("/api/collections", {
      method: "POST",
      token: adminToken,
      body: { title: "X", color: "blue" }
    });
    expect(badCol.status).toBe(400);
  });

  it("verifies HMAC-SHA256 doc-sync webhooks (401 on invalid/expired, 202 on valid + idempotent)", async () => {
    const payloadObj = {
      event: "doc.upsert",
      collectionSlug: "cloud-runbooks",
      docSlug: "ci-synced-release-notes",
      title: "CI Synced Release Notes v2.4",
      summary: "Automated release summary from GitHub Actions",
      contentMd: "# Release v2.4\n\n- Improved full-text search ranking.",
      tags: ["release", "ci"],
      status: "published",
      sourceSystem: "github-actions"
    };
    const rawBody = JSON.stringify(payloadObj);
    const nowTs = String(Math.floor(Date.now() / 1000));

    // Missing signature -> 401
    const noSig = await request("/api/webhooks/doc-sync", {
      method: "POST",
      rawBody
    });
    expect(noSig.status).toBe(401);

    // Invalid signature -> 401
    const badSig = await request("/api/webhooks/doc-sync", {
      method: "POST",
      rawBody,
      headers: {
        "X-GS-Timestamp": nowTs,
        "X-GS-Signature": "sha256=0000000000000000000000000000000000000000000000000000000000000000"
      }
    });
    expect(badSig.status).toBe(401);

    // Expired timestamp -> 401
    const expiredTs = String(Math.floor(Date.now() / 1000) - 900);
    const expiredSig = signWebhookPayload(TEST_WEBHOOK_SECRET, expiredTs, rawBody);
    const expiredRes = await request("/api/webhooks/doc-sync", {
      method: "POST",
      rawBody,
      headers: {
        "X-GS-Timestamp": expiredTs,
        "X-GS-Signature": expiredSig
      }
    });
    expect(expiredRes.status).toBe(401);

    // Valid HMAC-SHA256 signature -> 202 Accepted
    const validSig = signWebhookPayload(TEST_WEBHOOK_SECRET, nowTs, rawBody);
    const okWebhook = await request("/api/webhooks/doc-sync", {
      method: "POST",
      rawBody,
      headers: {
        "X-GS-Timestamp": nowTs,
        "X-GS-Signature": validSig,
        "X-GS-Idempotency-Key": "sync-run-2026-001"
      }
    });
    expect(okWebhook.status).toBe(202);
    expect(okWebhook.data.accepted).toBe(true);
    expect(okWebhook.data.deduplicated).toBe(false);
    expect(okWebhook.data.revision).toBe(1);

    // Replay with same idempotency key -> 202 deduplicated
    const replayWebhook = await request("/api/webhooks/doc-sync", {
      method: "POST",
      rawBody,
      headers: {
        "X-GS-Timestamp": nowTs,
        "X-GS-Signature": validSig,
        "X-GS-Idempotency-Key": "sync-run-2026-001"
      }
    });
    expect(replayWebhook.status).toBe(202);
    expect(replayWebhook.data.deduplicated).toBe(true);

    // Admin deletes created collection -> 200
    const adminDelCol = await request(`/api/collections/${createdCollectionId}`, {
      method: "DELETE",
      token: adminToken
    });
    expect(adminDelCol.status).toBe(200);
    expect(adminDelCol.data.deleted).toBe(true);
  });
});
