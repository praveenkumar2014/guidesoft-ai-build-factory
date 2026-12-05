# GUIDESOFT AI BUILD FACTORY — API Contracts

## Health & Telemetry
- `GET /api/health` — Factory health & concurrency limits
- `GET /api/events` — Server-Sent Events (SSE) stream for live updates
- `GET /api/ledger` — Task ledger counts (`completed`, `running`, `blocked`, `pending`, `failed`), concurrency stats, 9-agent utilization

## Registry & Queue
- `GET /api/projects` — List all registered isolated projects + queue + ledger + agent utilization
- `POST /api/projects/sync` — Scan `/Users/mac/Workspace/01-ACTIVE-PROJECTS/*` and sync registry
- `GET /api/queue` — List build request queue
- `POST /api/queue` — Enqueue a new autonomous build request (`slug`, `name`, `description`, `cloudTarget`, `priority`)

## Project Studio Controls (`/api/projects/:slug/...`)
- `GET /api/projects/:slug` — Project metadata, Git isolation info, 9-agent DAG tasks, logs, deployment approvals
- `POST /api/projects/:slug/resume` — Resume paused session or retry failed tasks
- `POST /api/projects/:slug/pause` — Pause project execution (`status=blocked`)
- `GET /api/projects/:slug/files` — Recursive isolated file tree
- `GET /api/projects/:slug/file?path=...` — Read file inside project jail
- `PUT /api/projects/:slug/file` — Save file inside project jail (blocks `.env` / `.env.production`)
- `POST /api/projects/:slug/terminal` — Execute command inside isolated project directory
- `POST /api/projects/:slug/verify` — Run `tsc --noEmit`, `vitest run`, `npm run build`
- `POST /api/projects/:slug/preview/start` — Start isolated project preview server
- `POST /api/projects/:slug/preview/stop` — Stop isolated project preview server
- `POST /api/projects/:slug/deploy` — Run deployment dry-run or gated production preflight (`confirmApproval: "DEPLOY_APPROVED"`)
