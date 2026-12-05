# Architecture — GS DevOps Uptime & Incident Pulse (`gs-devops-pulse`)

## 1. System Overview
**GS DevOps Uptime & Incident Pulse** is an isolated, full-stack endpoint monitoring, latency telemetry, incident response, and HMAC-SHA256 alert webhook ingestion platform. It provides:
- **Encore.ts Microservices (`backend/auth`, `backend/core`, `backend/webhooks`)**: Domain-oriented services backed by PostgreSQL (`gs_gs_devops_pulse`), Pub/Sub (`monitor-alerts` topic + `webhook-alert-relay` subscription), and periodic Cron sweeps (`uptime-sweep` every `5m`).
- **Standalone Node 26 Runtime (`backend/server.ts`)**: Zero-Docker HTTP + `node:sqlite` server implementing the exact REST API surface on port `4104` and serving the static Vite build from `dist/frontend`.
- **React 19 + Tailwind SPA (`frontend/src/`)**: Dual-theme (dark/light) operator console and unauthenticated public status summary view.

## 2. Service Topology
```text
┌───────────────────────────┐
│   React 19 + Vite SPA     │
│  (frontend/src/App.tsx)   │
└─────────────┬─────────────┘
              │ HTTP/JSON + Bearer JWT
┌─────────────▼─────────────┐
│  API Gateway / Port 4104  │
├─────────────┬─────────────┴──────────────┐
│   auth      │            core            │         webhooks
│  service    │          service           │         service
│             │                            │
│ - register  │ - monitors CRUD            │ - /api/webhooks/alerts (HMAC)
│ - login     │ - probe simulation/checks  │ - /api/webhooks/deliveries
│ - /me       │ - metrics & percentiles    │ - /api/webhooks/test-dispatch
│ - RBAC      │ - incidents lifecycle      │ - Pub/Sub alert relay
└──────┬──────┴─────────────┬──────────────┴──────────────┬───────────┘
       │                    │                             │
       ▼                    ▼                             ▼
┌─────────────────────────────────────────────────────────────────────┐
│ Isolated Infrastructure: PostgreSQL (gs_gs_devops_pulse) / SQLite   │
│ Redis (gs-devops-pulse:*) | MinIO (gs-devops-pulse-assets)          │
└─────────────────────────────────────────────────────────────────────┘
```

## 3. Data Model (`backend/core/migrations/001_init.up.sql`)
- `users`: Operator accounts (`id`, `email`, `name`, `password_hash`, `role` in `admin|editor|viewer`, `created_at`).
- `monitors`: Monitored HTTP/S endpoints (`id`, `name`, `url`, `method`, `region`, `interval_seconds`, `timeout_ms`, `expected_status`, `status`, `last_latency_ms`, `uptime_pct`, `is_public`, `created_by`).
- `uptime_checks`: Historical probe executions (`id`, `monitor_id` FK, `status_code`, `latency_ms`, `ok`, `region`, `error_message`, `checked_at`).
- `incidents`: Incident lifecycle records (`id`, `monitor_id` FK, `title`, `description`, `severity`, `status` in `open|acknowledged|resolved`, `source` in `manual|probe|webhook`, timestamps/actors).
- `incident_events`: Immutable audit timeline per incident (`id`, `incident_id` FK, `actor_email`, `event_type`, `message`, `created_at`).
- `webhook_deliveries`: Inbound and outbound HMAC webhook audit ledger with unique `(direction, delivery_id)` partial index for idempotency.

## 4. Key Domain Workflows
1. **Probe Simulation & Auto-Incident Opening**: `POST /api/monitors/:id/check` records a check in `uptime_checks`, recalculates rolling uptime % over the latest 50 checks, updates monitor status (`up`/`degraded`/`down`), and automatically opens an incident + outbound webhook log when a monitor transitions to `down`.
2. **Incident Response Workflow**: Incidents move `open` -> `acknowledged` -> `resolved` with responder notes recorded in `incident_events`; resolving a monitor-linked incident restores the monitor status to `up`.
3. **HMAC-SHA256 Alert Ingestion**: `POST /api/webhooks/alerts` validates `X-GS-Timestamp` (300s replay window) and `X-GS-Signature` (`sha256=<hex>`) over `${timestamp}.${rawBody}` using `crypto.timingSafeEqual`, deduplicates by `X-GS-Delivery-Id`, and creates or resolves incidents.
