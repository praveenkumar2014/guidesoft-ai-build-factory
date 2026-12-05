# AGENTS.md — GS Knowledge Vault & Docs Studio

## Specialized 9-Agent Pipeline (DAG Orchestration)
| Order | Agent Role | Depends On | Primary Deliverables |
|---:|---|---|---|
| 1 | **Product Architect** | — | `docs/ARCHITECTURE.md`, `encore.app`, bounded contexts |
| 2 | **UX/UI Designer** | Product Architect | `frontend/src/styles/tokens.css`, responsive component library |
| 3 | **Database Architect** | Product Architect | `backend/core/migrations/001_init.up.sql`, indexes, DB isolation (`gs_gs_knowledge_vault`) |
| 4 | **API Engineer** | Product Architect, Database Architect | `API_CONTRACTS.md`, `openapi.json`, Zod schemas |
| 5 | **Backend Engineer** | Database Architect, API Engineer | `backend/auth/`, `backend/core/`, `backend/webhooks/`, `backend/server.ts` |
| 6 | **Frontend Engineer** | UX/UI Designer, API Engineer | `frontend/src/App.tsx`, typed API client, Dark/Light UI |
| 7 | **QA Engineer** | Backend Engineer, Frontend Engineer | `tests/app.test.ts`, `tsc --noEmit`, `vitest run`, `vite build` |
| 8 | **Security Auditor** | Backend Engineer, Frontend Engineer | `docs/SECURITY_AUDIT.md`, RBAC, HMAC, SQLi & secret checks |
| 9 | **DevOps Engineer** | QA Engineer, Security Auditor | `Dockerfile`, `docker-compose.yml`, `infra.config.json`, `deploy/*.tf`, `DEPLOYMENT.md` |

## Isolation Boundaries
- **Git Branch:** `feat/gs-knowledge-vault`
- **Database:** `gs_gs_knowledge_vault`
- **Redis Prefix:** `gs-knowledge-vault:`
- **MinIO Bucket:** `gs-knowledge-vault-assets`
- **Port:** `4105`
