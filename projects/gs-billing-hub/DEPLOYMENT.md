# Deployment Guide — GS Dual-Gateway Billing Hub

## Self-Hosted Docker
```bash
docker compose up -d --build
```

## Encore Portable Image
```bash
encore build docker gs-billing-hub:latest --config ./infra.config.json
```

## Optional Cloud Deployment (AWS / GCP)
Use `deploy/aws.tf` or `deploy/gcp.tf` with standard OCI images without proprietary lock-in.
