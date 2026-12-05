# Security Audit — GS DevOps Uptime & Incident Pulse (`gs-devops-pulse`)

## 1. Authentication & Credential Storage
- **Password Hashing (`backend/shared/security.ts`)**: Uses `crypto.scryptSync` with a per-user 16-byte random salt (`scrypt$<salt>$<hash>`). Password verification uses `crypto.timingSafeEqual` after length verification to prevent timing side-channel leaks.
- **Session Tokens**: HMAC-SHA256 signed JWTs (`HS256`) verified with `crypto.timingSafeEqual`, strict algorithm check (`header.alg === "HS256"`), and expiration enforcement (`exp > now`).
- **Least-Privilege Registration**: In `POST /api/auth/register`, only the initial bootstrap account in an empty `users` table receives `admin`. Every subsequent public signup is forced to `viewer`, preventing self-service privilege escalation.

## 2. Authorization (RBAC)
Fail-closed role checks via `hasRequiredRole(userRole, allowedRoles)`:
- **Public (Unauthenticated)**: `GET /api/health`, `GET /api/status/public`, `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/webhooks/alerts` (HMAC-authenticated).
- **`viewer`**: Read monitors, probe checks, metrics summary, incidents, and webhook delivery audit logs.
- **`editor`**: All `viewer` permissions plus creating/updating monitors, running probe checks, opening/acknowledging/resolving incidents, and dispatching synthetic webhook alerts.
- **`admin`**: All `editor` permissions plus deleting monitors (`DELETE /api/monitors/:id`), listing/creating users, updating RBAC roles (`PATCH /api/auth/users/:id/role`), and seeding demo datasets.

## 3. Webhook Cryptographic Integrity
- **Signature Verification**: `verifyWebhookSignature` computes HMAC-SHA256 over `${X-GS-Timestamp}.${rawBody}` using `WEBHOOK_SIGNING_SECRET` and compares against `X-GS-Signature` with `crypto.timingSafeEqual`.
- **Replay Protection**: Rejects timestamps outside a ±300 second window (`401`).
- **Idempotency**: Enforces unique accepted `X-GS-Delivery-Id` values via database index `idx_webhook_delivery_unique`.

## 4. Input Validation, SQL Safety & Static Serving
- **Schema Validation**: All request payloads are validated with strict `zod` schemas (`backend/shared/validation.ts`) before database operations.
- **Parameterized SQL**: All SQLite and PostgreSQL queries use bound parameters (`?` in `node:sqlite` and tagged template parameters in Encore `SQLDatabase`). Zero string-interpolated user values in SQL.
- **Path Traversal Protection**: Static file serving in `backend/server.ts` uses `resolveSafeStaticPath` (`path.resolve` prefix check against `dist/frontend`).
- **Body Size & HTTP Hardening**: Request bodies are capped at 1 MiB (`413`), and responses emit `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, and `Referrer-Policy: no-referrer`.
- **Secrets Isolation**: `.env` is gitignored and only `.env.example` with placeholder tokens is committed.
