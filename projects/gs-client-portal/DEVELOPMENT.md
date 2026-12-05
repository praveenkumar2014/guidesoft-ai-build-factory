# Development Guide — gs-client-portal

## Detected Stack
React, Tailwind CSS, Vite

## Scripts
- `dev`: `node --experimental-strip-types backend/server.ts`
- `dev:frontend`: `vite`
- `build`: `vite build`
- `preview`: `vite preview --port 4106`
- `start`: `NODE_ENV=production node --experimental-strip-types backend/server.ts`
- `typecheck`: `tsc --noEmit`
- `test`: `vitest run`
- `encore:run`: `encore run --port 4106`

## Development Workflow
1. Install dependencies: `npm ci || npm install`
2. Configure local environment variables (see `ENVIRONMENT_VARIABLES.md`).
3. Start dev server: `npm run dev`
4. Run quality checks before committing (`lint`, `typecheck`, `test`, `build` where configured).
