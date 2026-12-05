# GS Support Desk & SLA Ticketing — Architecture

- **Slug:** `gs-support-desk`
- **Git Branch:** `feat/gs-support-desk`
- **Database:** `gs_gs_support_desk`
- **Redis Prefix:** `gs-support-desk:`
- **MinIO Bucket:** `gs-support-desk-assets`
- **Port:** `4109`

## Summary
Omnichannel Helpdesk & SLA Ticketing with priority SLAs, public/internal comments, escalation webhooks, and RBAC.

## Services (Encore.ts)
- `backend/auth` — Authentication, scrypt password hashing, HMAC-SHA256 JWT tokens, RBAC (`admin`, `editor`, `viewer`).
- `backend/core` — Domain entities, PostgreSQL migrations, Zod validation, Pub/Sub topics.
- `backend/webhooks` — Inbound & outbound HMAC-SHA256 signed webhook delivery & verification.
- `backend/server.ts` — Standalone Node 26 + node:sqlite HTTP runtime serving APIs and Vite SPA.
