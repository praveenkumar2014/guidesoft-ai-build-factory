# Development Guide — gs-support-desk

## Detected Stack
React, Tailwind CSS, Vite

## Scripts
- `dev`: `concurrently "npm:dev:backend" "npm:dev:frontend"`
- `dev:backend`: `tsx watch backend/server.ts`
- `dev:frontend`: `vite`
- `build`: `vite build`
- `start`: `node --experimental-strip-types backend/server.ts`
- `test`: `vitest run`
- `typecheck`: `tsc --noEmit`
- `lint`: `tsc --noEmit`

## Development Workflow
1. Install dependencies: `npm ci || npm install`
2. Configure local environment variables (see `ENVIRONMENT_VARIABLES.md`).
3. Start dev server: `npm run dev`
4. Run quality checks before committing (`lint`, `typecheck`, `test`, `build` where configured).
