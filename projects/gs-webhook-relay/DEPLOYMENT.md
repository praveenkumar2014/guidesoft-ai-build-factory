# Deployment Guide — GS Event Bus & Webhook Gateway

## Self-Hosted Docker
```bash
docker compose up -d --build
```

## Encore Portable Image
```bash
encore build docker gs-webhook-relay:latest --config ./infra.config.json
```

## Optional Cloud Deployment (AWS / GCP)
Use `deploy/aws.tf` or `deploy/gcp.tf` with standard OCI images without proprietary lock-in.
