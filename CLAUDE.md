# CLAUDE.md — GUIDESOFT AI BUILD FACTORY

## Repository Layout
- `backend/` — Encore.ts services (`registry`, `orchestrator`, `agents`, `workspace`), core engine (`backend/core/`), and Node 26 HTTP+SSE runtime (`backend/runtime/server.ts`)
- `frontend/` — Leap.new-style Studio React 19 + TypeScript + Vite + Tailwind CSS app
- `api/` — Vercel serverless API endpoints for cloud dashboard preview
- `projects/` — 10 complete isolated full-stack applications (each with `backend/`, `frontend/`, `AGENTS.md`, `SKILLS.md`, `CLAUDE.md`, `tests/`, Docker & Terraform)
- `shared/` — Reusable design systems, engineering standards, agent specs, skills, and MCP config
- `infrastructure/` — Self-hosted PostgreSQL 16, Redis 7, MinIO Docker Compose & AWS/GCP Terraform

## Commands
```bash
npm run typecheck
npm test
npm run build
npm run dev
```
