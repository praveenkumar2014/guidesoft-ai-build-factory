# CLAUDE.md — GS Inventory & Purchase Order ERP

## Project Structure
- `backend/` — Encore.ts services (`auth`, `core`, `webhooks`), PostgreSQL migrations, shared security/validation, and standalone Node 26 runtime (`backend/server.ts`).
- `frontend/` — React 19 + TypeScript + Vite + Tailwind CSS SPA.
- `tests/` — Vitest integration tests.
- `deploy/` — Optional AWS & GCP Terraform configs.

## Verification Commands
```bash
npx tsc --noEmit
npx vitest run
npm run build
```
