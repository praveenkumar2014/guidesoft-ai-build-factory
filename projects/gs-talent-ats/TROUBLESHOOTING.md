# Troubleshooting — gs-talent-ats

## Common Issues
1. **Missing dependencies (`node_modules` not found)**: Run `npm ci || npm install`.
2. **Missing environment variables**: Compare `.env` against `.env.example` and `ENVIRONMENT_VARIABLES.md`.
   - Missing in `.env.example` per static scan: DEMO_EDITOR_PASSWORD, DEMO_VIEWER_PASSWORD
3. **Port `5173` already in use**: Check with `lsof -i :5173` and stop conflicting processes or override `PORT`.
4. **Build status from last audit**: `READY_TO_VERIFY` (build script present: vite build).
