# Frontend Deployment Guide — gs-knowledge-vault

## Frontend Stack
- **Frameworks**: React, Tailwind CSS, Vite
- **Package Manager**: `npm`
- **Dev Server**: `npm run dev` (Port `5173`)
- **Production Build**: `npm run build`

## Public Environment Variables
- None detected

## Platform Guides
### Vercel
- Framework preset: Vite
- Build command: `npm run build`
- Output directory: `dist`

### Cloudflare Pages
- Build command: `npm run build`
- Output directory: `dist`

### Netlify
- Build command: `npm run build`
- Publish directory: `dist`

### Docker / Self-Hosted VPS (Coolify / Nginx)
- Build with `Dockerfile` and terminate TLS at reverse proxy (Caddy/Traefik/Nginx) with custom domain DNS A/CNAME records.
