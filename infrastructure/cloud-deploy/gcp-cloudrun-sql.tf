# Optional GCP Deployment Blueprint (Non-Locked / Cloud Run + Cloud SQL + GCS)
# Deploy standard OCI images built via `encore build docker` or project Dockerfile.

terraform {
  required_version = ">= 1.6.0"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 5.0"
    }
  }
}

variable "project_id" {
  type = string
}

variable "project_slug" {
  type = string
}

variable "region" {
  type    = string
  default = "us-central1"
}

variable "container_image" {
  type = string
}

provider "google" {
  project = var.project_id
  region  = var.region
}

resource "google_storage_bucket" "project_storage" {
  name     = "${var.project_id}-${var.project_slug}-assets"
  location = var.region
}

resource "google_cloud_run_v2_service" "app" {
  name     = var.project_slug
  location = var.region

  template {
    containers {
      image = var.container_image
      ports {
        container_port = 4000
      }
    }
  }
}

output "service_url" {
  value = google_cloud_run_v2_service.app.uri
}
