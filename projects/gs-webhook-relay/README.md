# GS Event Bus & Webhook Gateway

Event Bus & Webhook Gateway with subscriptions, HMAC signing, delivery ledger, dead-letter retries, and RBAC.

## Stack
- Encore.ts + TypeScript + PostgreSQL + React 19 + Vite + Tailwind CSS

## Local Verification & Run
```bash
npm install
npx tsc --noEmit
npx vitest run
npm run build
PORT=4107 npm run dev
```
