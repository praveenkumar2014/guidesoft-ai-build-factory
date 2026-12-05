# API Contracts — GS DevOps Uptime & Incident Pulse

Base URL (local preview): `http://localhost:4104`
Authentication: `Authorization: Bearer <jwt_token>` (except public/auth/HMAC-webhook endpoints).

## Health & Public Status
| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/health` | None | Service & database health check |
| `GET` | `/api/status/public` | None | Unauthenticated aggregate status, public monitors, and active incidents |

## Authentication & RBAC
| Method | Path | Role | Description |
| --- | --- | --- | --- |
| `POST` | `/api/auth/register` | None | Register account (1st user = `admin`, subsequent = `viewer`) |
| `POST` | `/api/auth/login` | None | Authenticate with email + password, returns JWT |
| `GET` | `/api/auth/me` | Any | Return authenticated operator claims |
| `GET` | `/api/auth/users` | `admin` | List all operator accounts |
| `POST` | `/api/auth/users` | `admin` | Provision operator with explicit role |
| `PATCH` | `/api/auth/users/:id/role` | `admin` | Update operator role (`admin`/`editor`/`viewer`) |

## Endpoint Monitors & Uptime Telemetry
| Method | Path | Role | Description |
| --- | --- | --- | --- |
| `GET` | `/api/monitors` | Any | List monitors (`?status=`, `?region=`, `?search=`) |
| `POST` | `/api/monitors` | `editor`, `admin` | Create endpoint monitor + baseline check |
| `PATCH` | `/api/monitors/:id` | `editor`, `admin` | Update monitor configuration |
| `DELETE` | `/api/monitors/:id` | `admin` | Delete monitor and cascaded checks |
| `POST` | `/api/monitors/:id/check` | `editor`, `admin` | Simulate uptime check (`up`/`degraded`/`down`); auto-opens incident on `down` |
| `GET` | `/api/monitors/:id/checks` | Any | Probe check history + `avg`/`p50`/`p95` latency metrics |
| `GET` | `/api/metrics/summary` | Any | Fleet KPIs, uptime %, latency percentiles, recent check bars |

## Incident Command
| Method | Path | Role | Description |
| --- | --- | --- | --- |
| `GET` | `/api/incidents` | Any | List incidents with audit timeline (`?status=`, `?severity=`) |
| `POST` | `/api/incidents` | `editor`, `admin` | Open manual incident |
| `GET` | `/api/incidents/:id` | Any | Fetch single incident + timeline events |
| `POST` | `/api/incidents/:id/acknowledge` | `editor`, `admin` | Transition `open` -> `acknowledged` with responder note |
| `POST` | `/api/incidents/:id/resolve` | `editor`, `admin` | Transition to `resolved` and restore linked monitor to `up` |

## HMAC-SHA256 Webhooks
| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `POST` | `/api/webhooks/alerts` | `X-GS-Signature` + `X-GS-Timestamp` | Ingest verified alert webhook (`202` accepted, `200` deduplicated, `401` invalid signature) |
| `GET` | `/api/webhooks/deliveries` | Any (JWT) | Inspect inbound/outbound webhook audit log |
| `POST` | `/api/webhooks/test-dispatch` | `editor`, `admin` | Sign and dispatch a synthetic alert webhook for testing |
