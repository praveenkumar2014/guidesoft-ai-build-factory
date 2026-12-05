# GS Talent ATS & Interview Hub — Architecture

- **Slug:** `gs-talent-ats`
- **Git Branch:** `feat/gs-talent-ats`
- **Database:** `gs_gs_talent_ats`
- **Redis Prefix:** `gs-talent-ats:`
- **MinIO Bucket:** `gs-talent-ats-assets`
- **Port:** `4108`

## Summary
Applicant Tracking & Interview Platform with requisitions, candidate pipeline, rubric scorecards, and job-board webhooks.

## Services (Encore.ts)
- `backend/auth` — Authentication, scrypt password hashing, HMAC-SHA256 JWT tokens, RBAC (`admin`, `editor`, `viewer`).
- `backend/core` — Domain entities, PostgreSQL migrations, Zod validation, Pub/Sub topics.
- `backend/webhooks` — Inbound & outbound HMAC-SHA256 signed webhook delivery & verification.
- `backend/server.ts` — Standalone Node 26 + node:sqlite HTTP runtime serving APIs and Vite SPA.
