# GS DevOps Uptime & Incident Pulse (`gs-devops-pulse`)

Production-grade, isolated full-stack uptime monitoring, latency telemetry, incident command, and HMAC-SHA256 alert webhook platform.

## Key Capabilities
- **Endpoint Monitors CRUD**: Multi-region (`us-east`, `us-west`, `eu-west`, `ap-south`) HTTP/S monitor management with status/region/search filtering and public status visibility toggles.
- **Uptime Check Simulation & Latency Metrics**: Execute simulated `up`, `degraded`, and `down` probes, track check history, compute rolling uptime percentages and `avg` / `p50` / `p95` latency percentiles, and automatically open critical incidents on outages.
- **Incident Command Lifecycle**: `open` -> `acknowledged` -> `resolved` workflow with responder notes, audit timeline events, and automatic monitor recovery on resolution.
- **Public Status Summary**: Unauthenticated `GET /api/status/public` feed and UI view reporting `operational`, `degraded`, or `major_outage`.
- **HMAC-SHA256 Alert Webhook Ingestion**: `POST /api/webhooks/alerts` verifies `X-GS-Signature` and `X-GS-Timestamp` (±300s replay protection) with `crypto.timingSafeEqual` and `X-GS-Delivery-Id` idempotency.
- **Auth & RBAC**: Scrypt password hashing, HMAC-SHA256 JWTs, and fail-closed `admin`, `editor`, and `viewer` role enforcement.

## Quick Start (Zero-Docker Standalone Preview)
```bash
cp .env.example .env
npm install
npm run build
npm run dev
```
- Backend API & Built UI: `http://localhost:4104`
- Vite Dev Server (with `/api` proxy): `http://localhost:5173`

## Verification Commands
```bash
npx tsc --noEmit
npx vitest run
npm run build
```

## Project Structure
- `encore.app`, `infra.config.json`: Encore application & self-hosted infrastructure metadata
- `backend/core/`, `backend/auth/`, `backend/webhooks/`: Genuine Encore.ts services, SQL migrations (`001_init.up.sql`), Pub/Sub topics, and Cron sweeps
- `backend/shared/`: Cryptographic auth, RBAC, HMAC webhook verification, and Zod validation schemas
- `backend/server.ts`: Standalone Node 26 HTTP + `node:sqlite` server (port `4104`)
- `frontend/`: React 19 + TypeScript + Tailwind CSS + Lucide dual-theme UI
- `tests/app.test.ts`: Vitest integration suite on ephemeral ports
- `deploy/`: Terraform configurations for AWS (`aws.tf`) and GCP (`gcp.tf`)
