# CI/CD Guide — gs-knowledge-vault

## Existing Workflows
- Detected `.github/workflows` config: `No`

## Recommended Pipeline Stages
1. **Install**: `npm ci || npm install`
2. **Lint & Typecheck**: `Add lint script`
3. **Test**: `npm run test`
4. **Build**: `npm run build`
5. **Deploy**: Trigger Coolify webhook, Vercel/Cloudflare deploy, or SSH Docker Compose rollout after checks pass.
