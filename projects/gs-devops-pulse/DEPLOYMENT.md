# Deployment Guide — GS DevOps Uptime & Incident Pulse

## 1. Self-Hosted Docker Compose (Recommended)
1. Copy `.env.example` to `.env` and set strong random values for `JWT_SECRET`, `WEBHOOK_SIGNING_SECRET`, `POSTGRES_PASSWORD`, and `MINIO_SECRET_KEY`.
2. Start the isolated stack (PostgreSQL 16 `gs_gs_devops_pulse`, Redis 7, MinIO, and the Node application on port `4104`):
   ```bash
   docker compose up -d --build
   ```
3. Verify health:
   ```bash
   curl -s http://localhost:4104/api/health
   ```

## 2. Encore.ts Native Runtime
```bash
encore run --port=4104
```
Encore automatically provisions `gs_gs_devops_pulse` from `backend/core/migrations/001_init.up.sql`, the `monitor-alerts` Pub/Sub topic, and the `uptime-sweep` cron job.

## 3. Cloud Infrastructure (Optional Terraform)
- **AWS**: `cd deploy && terraform init && terraform plan -var="db_password=..."` (provisions RDS Postgres 16, ECR, S3 bucket `gs-devops-pulse-assets`).
- **GCP**: `cd deploy && terraform init && terraform plan -var="project_id=..."` (provisions Cloud SQL Postgres 16 & GCS bucket).
