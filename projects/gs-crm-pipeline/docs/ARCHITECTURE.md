# GS CRM & Lead Pipeline Suite — Architecture

- **Slug:** `gs-crm-pipeline`
- **Git Branch:** `feat/gs-crm-pipeline`
- **Database:** `gs_gs_crm_pipeline`
- **Redis Prefix:** `gs-crm-pipeline:`
- **MinIO Bucket:** `gs-crm-pipeline-assets`
- **Port:** `4101`

## Summary
CRM & Lead Pipeline Suite with Kanban deal stages, quote builder, HMAC lead capture webhooks, and RBAC.

## Services (Encore.ts)
- `backend/auth` — Authentication, scrypt password hashing, HMAC-SHA256 JWT tokens, RBAC (`admin`, `editor`, `viewer`).
- `backend/core` — Domain entities, PostgreSQL migrations, Zod validation, Pub/Sub topics.
- `backend/webhooks` — Inbound & outbound HMAC-SHA256 signed webhook delivery & verification.
- `backend/server.ts` — Standalone Node 26 + node:sqlite HTTP runtime serving APIs and Vite SPA.
