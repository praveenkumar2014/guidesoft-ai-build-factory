# GS Dual-Gateway Billing Hub — Architecture

- **Slug:** `gs-billing-hub`
- **Git Branch:** `feat/gs-billing-hub`
- **Database:** `gs_gs_billing_hub`
- **Redis Prefix:** `gs-billing-hub:`
- **MinIO Bucket:** `gs-billing-hub-assets`
- **Port:** `4103`

## Summary
Dual-Gateway Invoicing & Subscription Hub with GST/tax routing (Razorpay/PayPal), HMAC settlement webhooks, and RBAC.

## Services (Encore.ts)
- `backend/auth` — Authentication, scrypt password hashing, HMAC-SHA256 JWT tokens, RBAC (`admin`, `editor`, `viewer`).
- `backend/core` — Domain entities, PostgreSQL migrations, Zod validation, Pub/Sub topics.
- `backend/webhooks` — Inbound & outbound HMAC-SHA256 signed webhook delivery & verification.
- `backend/server.ts` — Standalone Node 26 + node:sqlite HTTP runtime serving APIs and Vite SPA.
