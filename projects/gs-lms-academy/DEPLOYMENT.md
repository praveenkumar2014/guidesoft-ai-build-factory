# Deployment Guide — GS LMS & Certification Portal

## Self-Hosted Docker
```bash
docker compose up -d --build
```

## Encore Portable Image
```bash
encore build docker gs-lms-academy:latest --config ./infra.config.json
```

## Optional Cloud Deployment (AWS / GCP)
Use `deploy/aws.tf` or `deploy/gcp.tf` with standard OCI images without proprietary lock-in.
