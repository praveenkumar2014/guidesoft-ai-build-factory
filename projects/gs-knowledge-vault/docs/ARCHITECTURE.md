# GS Knowledge Vault & Docs Studio — Architecture

- **Slug:** `gs-knowledge-vault`
- **Git Branch:** `feat/gs-knowledge-vault`
- **Database:** `gs_gs_knowledge_vault`
- **Redis Prefix:** `gs-knowledge-vault:`
- **MinIO Bucket:** `gs-knowledge-vault-assets`
- **Port:** `4105`

## Summary
Knowledge Base & Document Studio with collections, markdown docs, full-text search, revisions, and sync webhooks.

## Services (Encore.ts)
- `backend/auth` — Authentication, scrypt password hashing, HMAC-SHA256 JWT tokens, RBAC (`admin`, `editor`, `viewer`).
- `backend/core` — Domain entities, PostgreSQL migrations, Zod validation, Pub/Sub topics.
- `backend/webhooks` — Inbound & outbound HMAC-SHA256 signed webhook delivery & verification.
- `backend/server.ts` — Standalone Node 26 + node:sqlite HTTP runtime serving APIs and Vite SPA.
