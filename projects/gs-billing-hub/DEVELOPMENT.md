# Development Guide — gs-billing-hub

## Detected Stack
React, Tailwind CSS, Vite

## Scripts
- `dev:server`: `node --experimental-strip-types backend/server.ts`
- `dev:client`: `vite`
- `dev`: `vite`
- `build`: `vite build`
- `preview`: `vite preview --port 4103`
- `start`: `node --experimental-strip-types backend/server.ts`
- `typecheck`: `tsc --noEmit`
- `test`: `vitest run`
- `test:watch`: `vitest`

## Development Workflow
1. Install dependencies: `npm ci || npm install`
2. Configure local environment variables (see `ENVIRONMENT_VARIABLES.md`).
3. Start dev server: `npm run dev`
4. Run quality checks before committing (`lint`, `typecheck`, `test`, `build` where configured).
