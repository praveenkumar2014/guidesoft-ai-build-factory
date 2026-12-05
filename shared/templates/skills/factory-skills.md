# GUIDESOFT AI BUILD FACTORY — Reusable Skills & Playbooks

1. **Project Isolation Skill (`project-isolation`)**: Ensure every project receives an isolated directory, independent Git repo & branch, unique database name (`gs_<slug>`), unique `.env.example`, and unique port range.
2. **Encore + Open-Source Infra Skill (`encore-oss-infra`)**: Wire `encore.dev/service`, `encore.dev/api`, `encore.dev/storage/sqldb`, and `encore.dev/pubsub` with self-hosted PostgreSQL 16, Redis 7, and MinIO via `infra.config.json`, plus standalone Node 26 local fallback.
3. **Release & Security Gate Skill (`release-gate`)**: Block completion until `tsc --noEmit`, `vitest run`, `vite build`, and security audit pass cleanly; require explicit human approval for production deployment or destructive database actions.
