# SKILLS.md — GS Knowledge Vault & Docs Studio

## Applied Engineering & GuideSoft Skills
1. **`project-isolation`** — Independent repository, isolated Git branch (`feat/gs-knowledge-vault`), isolated database (`gs_gs_knowledge_vault`), isolated `.env.example`, and dedicated port (`4105`).
2. **`encore-oss-infra`** — Encore.ts services (`encore.dev/service`, `encore.dev/api`, `encore.dev/storage/sqldb`, `encore.dev/pubsub`) wired to self-hosted PostgreSQL 16, Redis 7, and MinIO via `infra.config.json`, with standalone Node 26 + `node:sqlite` runtime fallback.
3. **`role-based-auth`** — scrypt password hashing with constant-time verification, HMAC-SHA256 bearer tokens, and fail-closed RBAC (`admin`, `editor`, `viewer`).
4. **`hmac-webhooks`** — HMAC-SHA256 signature verification (`X-GS-Signature`), replay protection, and delivery logging.
5. **`brand-ui`** — Responsive React 19 + TypeScript + Tailwind CSS UI with Light/Dark theme support.
6. **`release-gate`** — Mandatory pass of `npx tsc --noEmit`, `npx vitest run`, and `npm run build`.
