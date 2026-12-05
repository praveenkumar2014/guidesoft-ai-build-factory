# CI/CD Guide — gs-support-desk

## Existing Workflows
- Detected `.github/workflows` config: `No`

## Recommended Pipeline Stages
1. **Install**: `npm ci || npm install`
2. **Lint & Typecheck**: `npm run lint`
3. **Test**: `npm run test`
4. **Build**: `npm run build`
5. **Deploy**: Trigger Coolify webhook, Vercel/Cloudflare deploy, or SSH Docker Compose rollout after checks pass.
