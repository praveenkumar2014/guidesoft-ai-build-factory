# GS LMS & Certification Portal — Architecture

- **Slug:** `gs-lms-academy`
- **Git Branch:** `feat/gs-lms-academy`
- **Database:** `gs_gs_lms_academy`
- **Redis Prefix:** `gs-lms-academy:`
- **MinIO Bucket:** `gs-lms-academy-assets`
- **Port:** `4102`

## Summary
LMS & Certification Portal with courses, modules, auto-graded quizzes, QR-verifiable certificates, and RBAC.

## Services (Encore.ts)
- `backend/auth` — Authentication, scrypt password hashing, HMAC-SHA256 JWT tokens, RBAC (`admin`, `editor`, `viewer`).
- `backend/core` — Domain entities, PostgreSQL migrations, Zod validation, Pub/Sub topics.
- `backend/webhooks` — Inbound & outbound HMAC-SHA256 signed webhook delivery & verification.
- `backend/server.ts` — Standalone Node 26 + node:sqlite HTTP runtime serving APIs and Vite SPA.
