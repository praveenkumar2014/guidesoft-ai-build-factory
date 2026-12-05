# SKILLS.md — GUIDESOFT AI BUILD FACTORY

## Platform & Project Skills
- **`project-isolation`** — Enforces separate workspace folders, Git branches (`feat/<slug>`), `.env.example`, PostgreSQL DBs (`gs_<slug>`), Redis prefixes, MinIO buckets, and ports.
- **`encore-oss-infra`** — Uses Encore.ts SDK & CLI (`encore.dev/service`, `encore.dev/api`, `encore.dev/storage/sqldb`, `encore.dev/pubsub`) with self-hosted PostgreSQL 16, Redis 7, and MinIO, plus optional non-locked AWS/GCP Terraform.
- **`dag-orchestration`** — Parallelizable 9-agent DAG execution, request queueing (10+ concurrent builds), resumable sessions, and failure recovery.
- **`release-gate`** — Requires `tsc --noEmit`, `vitest run`, `vite build`, and explicit human approval (`DEPLOY_APPROVED`) before production deploys.
- **`brand-ui`** — Leap.new-inspired Studio UI with Dark/Light dual themes, File Explorer, Terminal, Live Preview, SSE Build Logs, and Deployment Controls.
