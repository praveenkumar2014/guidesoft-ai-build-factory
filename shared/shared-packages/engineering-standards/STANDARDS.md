# GUIDESOFT AI BUILD FACTORY — Engineering Standards

1. **Strict Project Isolation**
   - Every project lives exclusively under `/Users/mac/Workspace/01-ACTIVE-PROJECTS/<slug>/`.
   - Each project has its own independent Git repository (`git init`), unique branch (`feat/<slug>`), isolated `.env.example`, isolated PostgreSQL database (`gs_<slug_snake>`), isolated Redis key namespace (`<slug>:*`), and isolated MinIO bucket (`<slug>-assets`).
   - Zero shared mutable state, zero cross-project imports, zero hardcoded secrets.

2. **Full-Stack Encore.ts + React Architecture**
   - **Backend:** Encore.ts (`encore.app`, `encore.dev/service`, `encore.dev/api`, `encore.dev/storage/sqldb`, `encore.dev/pubsub`, `encore.dev/cron`).
   - **Frontend:** React 19, TypeScript (strict mode), Vite, Tailwind CSS, Lucide icons, dual-theme Light/Dark design system, responsive mobile/tablet/desktop layout.
   - **Auth & RBAC:** Password hashing (`scrypt` / `crypto.timingSafeEqual`), HMAC-SHA256 signed JWT/session tokens, role-based access control (`admin`, `editor`, `viewer`), fail-closed authorization middleware.
   - **Webhooks:** HMAC-SHA256 signature verification (`X-GS-Signature`), timestamp replay protection, idempotency keys.
   - **Validation:** Explicit schema validation (`zod` or strict TypeScript runtime validators) on every API boundary.

3. **Required Deliverables Per Project**
   - `encore.app` + Encore services (`auth`, domain services, `webhooks`)
   - SQL migrations (`migrations/001_init.up.sql`, etc.)
   - `frontend/` complete React + Vite + Tailwind app (no mockups or stubs)
   - `API_CONTRACTS.md` & `openapi.json`
   - `.env.example` (never `.env` with real secrets committed)
   - `Dockerfile`, `docker-compose.yml`, `infra.config.json`
   - `tests/` (Vitest suite covering API, auth/RBAC, webhooks, DB queries, isolation)
   - `README.md` & `DEPLOYMENT.md`

4. **Verification Gate (Mandatory Before `completed`)**
   - `npx tsc --noEmit` exits `0`
   - `npx vitest run` exits `0` with all tests passing
   - `npm run build` (frontend Vite build) exits `0`
   - Security audit check confirms zero hardcoded secrets, path traversal protection, and parameterized SQL.
