# GS Inventory & Purchase Order ERP — Architecture

- **Slug:** `gs-inventory-erp`
- **Git Branch:** `feat/gs-inventory-erp`
- **Database:** `gs_gs_inventory_erp`
- **Redis Prefix:** `gs-inventory-erp:`
- **MinIO Bucket:** `gs-inventory-erp-assets`
- **Port:** `4110`

## Summary
Warehouse Inventory & Purchase Order ERP with SKUs, stock movements, purchase orders, and scanner webhooks.

## Services (Encore.ts)
- `backend/auth` — Authentication, scrypt password hashing, HMAC-SHA256 JWT tokens, RBAC (`admin`, `editor`, `viewer`).
- `backend/core` — Domain entities, PostgreSQL migrations, Zod validation, Pub/Sub topics.
- `backend/webhooks` — Inbound & outbound HMAC-SHA256 signed webhook delivery & verification.
- `backend/server.ts` — Standalone Node 26 + node:sqlite HTTP runtime serving APIs and Vite SPA.
