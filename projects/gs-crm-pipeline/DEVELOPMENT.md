# Development Guide — gs-crm-pipeline

## Detected Stack
React, Tailwind CSS, Vite

## Scripts
- `dev`: `vite`
- `dev:server`: `tsx watch backend/server.ts`
- `build`: `vite build`
- `start`: `node backend/server.ts`
- `typecheck`: `tsc --noEmit`
- `test`: `vitest run`
- `preview`: `vite preview --port 4101`

## Development Workflow
1. Install dependencies: `npm ci || npm install`
2. Configure local environment variables (see `ENVIRONMENT_VARIABLES.md`).
3. Start dev server: `npm run dev`
4. Run quality checks before committing (`lint`, `typecheck`, `test`, `build` where configured).
