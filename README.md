# GUIDESOFT AI BUILD FACTORY

Production-grade Leap.new-style autonomous software development platform.

## Capabilities
- **Central Project Registry & Request Queue** supporting 10+ concurrent isolated projects (`FACTORY_MAX_CONCURRENT_PROJECTS=12`).
- **9-Agent DAG Orchestrator**: Product Architect, UX/UI Designer, Database Architect, API Engineer, Backend Engineer, Frontend Engineer, QA Engineer, Security Auditor, DevOps Engineer.
- **Strict Isolation**: Each project has its own directory, Git repo & branch, `.env.example`, PostgreSQL database name, Redis namespace, MinIO bucket, and port.
- **Leap.new-Inspired Studio**: Project dashboard, live task ledger, SSE build logs, isolated file explorer, code editor, interactive terminal, live preview, and approval-gated deployment controls.

## Running Locally
```bash
npm install
npm run typecheck
npm test
npm run build
npm run dev
```
Open `http://127.0.0.1:4040`.
