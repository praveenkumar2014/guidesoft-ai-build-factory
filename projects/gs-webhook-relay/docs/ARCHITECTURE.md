# GS Event Bus & Webhook Gateway — Architecture

- **Slug:** `gs-webhook-relay`
- **Git Branch:** `feat/gs-webhook-relay`
- **Database:** `gs_gs_webhook_relay`
- **Redis Prefix:** `gs-webhook-relay:`
- **MinIO Bucket:** `gs-webhook-relay-assets`
- **Port:** `4107`

## Summary
Event Bus & Webhook Gateway with subscriptions, HMAC signing, delivery ledger, dead-letter retries, and RBAC.

## Services (Encore.ts)
- `backend/auth` — Authentication, scrypt password hashing, HMAC-SHA256 JWT tokens, RBAC (`admin`, `editor`, `viewer`).
- `backend/core` — Domain entities, PostgreSQL migrations, Zod validation, Pub/Sub topics.
- `backend/webhooks` — Inbound & outbound HMAC-SHA256 signed webhook delivery & verification.
- `backend/server.ts` — Standalone Node 26 + node:sqlite HTTP runtime serving APIs and Vite SPA.
