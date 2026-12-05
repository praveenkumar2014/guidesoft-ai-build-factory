# Development Guide — gs-devops-pulse

## Detected Stack
React, Tailwind CSS, Vite

## Scripts
- `dev`: `concurrently "npm:dev:server" "npm:dev:client"`
- `dev:server`: `SEED_DEMO=true tsx watch backend/server.ts`
- `dev:client`: `vite`
- `start`: `tsx backend/server.ts`
- `build`: `vite build`
- `preview`: `vite preview --port 4173`
- `typecheck`: `tsc --noEmit`
- `test`: `vitest run`

## Development Workflow
1. Install dependencies: `npm ci || npm install`
2. Configure local environment variables (see `ENVIRONMENT_VARIABLES.md`).
3. Start dev server: `npm run dev`
4. Run quality checks before committing (`lint`, `typecheck`, `test`, `build` where configured).
