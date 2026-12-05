# Deployment Guide — GS Knowledge Vault & Docs Studio

## Self-Hosted Docker
```bash
docker compose up -d --build
```

## Encore Portable Image
```bash
encore build docker gs-knowledge-vault:latest --config ./infra.config.json
```

## Optional Cloud Deployment (AWS / GCP)
Use `deploy/aws.tf` or `deploy/gcp.tf` with standard OCI images without proprietary lock-in.
