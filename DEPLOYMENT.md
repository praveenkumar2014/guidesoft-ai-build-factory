# Deployment Guide — GUIDESOFT AI BUILD FACTORY

## 1. Local Control Plane
```bash
npm install
npm run typecheck
npm test
npm run build
npm run dev
```
Open `http://127.0.0.1:4040`.

## 2. Vercel Deployment (Studio Frontend + Serverless API)
```bash
vercel deploy --prod
```

## 3. Self-Hosted Docker & Open-Source Infra
```bash
docker compose -f infrastructure/docker-compose.infra.yml up -d
docker compose up -d --build
```
