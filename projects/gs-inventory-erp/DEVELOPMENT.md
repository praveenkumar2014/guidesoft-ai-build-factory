# Development Guide — gs-inventory-erp

## Detected Stack
React, Tailwind CSS, Vite

## Scripts
- `dev`: `node --experimental-strip-types backend/server.ts`
- `dev:frontend`: `vite`
- `build`: `vite build`
- `preview`: `vite preview --port 4110`
- `start`: `node --experimental-strip-types backend/server.ts`
- `typecheck`: `tsc --noEmit`
- `test`: `vitest run`
- `test:watch`: `vitest`

## Development Workflow
1. Install dependencies: `npm ci || npm install`
2. Configure local environment variables (see `ENVIRONMENT_VARIABLES.md`).
3. Start dev server: `npm run dev`
4. Run quality checks before committing (`lint`, `typecheck`, `test`, `build` where configured).
