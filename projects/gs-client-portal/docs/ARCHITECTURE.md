# GS IT Solutions Client Portal — Architecture

- **Slug:** `gs-client-portal`
- **Git Branch:** `feat/gs-client-portal`
- **Database:** `gs_gs_client_portal`
- **Redis Prefix:** `gs-client-portal:`
- **MinIO Bucket:** `gs-client-portal-assets`
- **Port:** `4106`

## Summary
IT Agency Client & Milestone Portal with engagements, milestone sign-off, deliverables, budgets, and webhooks.

## Services (Encore.ts)
- `backend/auth` — Authentication, scrypt password hashing, HMAC-SHA256 JWT tokens, RBAC (`admin`, `editor`, `viewer`).
- `backend/core` — Domain entities, PostgreSQL migrations, Zod validation, Pub/Sub topics.
- `backend/webhooks` — Inbound & outbound HMAC-SHA256 signed webhook delivery & verification.
- `backend/server.ts` — Standalone Node 26 + node:sqlite HTTP runtime serving APIs and Vite SPA.
