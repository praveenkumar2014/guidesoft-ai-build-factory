# AGENTS.md — GUIDESOFT AI BUILD FACTORY

## 9-Agent Autonomous Pipeline
Every build request in the Factory executes a dependency-resolved DAG across 9 specialized agents:
1. **Product Architect** (`product-architect`) — Bounded contexts, domain specs, `encore.app`, `docs/ARCHITECTURE.md`
2. **UX/UI Designer** (`ux-ui-designer`) — Dual-theme CSS tokens, Tailwind preset, responsive UI primitives
3. **Database Architect** (`database-architect`) — PostgreSQL schemas, SQL migrations, indexes, isolated DB config
4. **API Engineer** (`api-engineer`) — REST contracts, `API_CONTRACTS.md`, `openapi.json`, Zod validation
5. **Backend Engineer** (`backend-engineer`) — Encore.ts services, scrypt/JWT auth, RBAC, Pub/Sub, HMAC webhooks
6. **Frontend Engineer** (`frontend-engineer`) — React 19 + TypeScript + Vite + Tailwind SPA
7. **QA Engineer** (`qa-engineer`) — Vitest integration tests, `tsc --noEmit`, `vite build` verification
8. **Security Auditor** (`security-auditor`) — Fail-closed RBAC audit, secret scan, SQLi & path-jail audit
9. **DevOps Engineer** (`devops-engineer`) — `Dockerfile`, `docker-compose.yml`, `infra.config.json`, AWS/GCP Terraform, `DEPLOYMENT.md`
