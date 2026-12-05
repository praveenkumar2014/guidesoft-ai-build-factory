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

variable "region" {
  type    = string
  default = "us-central1"
}

provider "google" {
  project = var.project_id
  region  = var.region
}

resource "google_storage_bucket" "assets" {
  name          = "${var.project_id}-gs-devops-pulse-assets"
  location      = var.region
  force_destroy = false
  uniform_bucket_level_access = true
}

resource "google_sql_database_instance" "postgres" {
  name             = "gs-devops-pulse-pg"
  database_version = "POSTGRES_16"
  region           = var.region
  settings {
    tier = "db-f1-micro"
  }
  deletion_protection = false
}

resource "google_sql_database" "app_db" {
  name     = "gs_gs_devops_pulse"
  instance = google_sql_database_instance.postgres.name
}

output "gcs_bucket_url" {
  value = google_storage_bucket.assets.url
}
