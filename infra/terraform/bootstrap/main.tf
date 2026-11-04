# Creates the GCS bucket that every other Terraform configuration keeps its
# state in. Applied once, by hand, and then essentially never again.
#
# This one config keeps **local state**, committed nowhere, because it cannot
# store its state in the bucket it is creating. That is the whole reason it is
# separate. If the local state file is lost, `terraform import` the bucket back
# rather than re-creating it.
#
#   terraform init && terraform apply

terraform {
  required_version = ">= 1.9"
  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 8.10"
    }
  }
}

variable "project_id" {
  type    = string
  default = "xtraschool-513706"
}

variable "region" {
  type    = string
  default = "asia-south1"
}

provider "google" {
  project = var.project_id
  region  = var.region
}

resource "google_storage_bucket" "tfstate" {
  name     = "${var.project_id}-tfstate"
  location = var.region

  # Terraform state contains generated secrets — the database password among
  # them. Nothing about this bucket may be publicly reachable, and object ACLs
  # are disabled so that access is decided by IAM alone.
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"

  # State corruption is recoverable only if the previous version survived.
  versioning {
    enabled = true
  }

  # Keep enough history to recover from a bad apply without paying to store
  # every version forever. At a few hundred KB each, 20 versions is pennies.
  lifecycle_rule {
    condition {
      num_newer_versions = 20
    }
    action {
      type = "Delete"
    }
  }

  # Abandoned multipart uploads otherwise accumulate silently.
  lifecycle_rule {
    condition {
      days_since_noncurrent_time = 90
    }
    action {
      type = "Delete"
    }
  }

  lifecycle {
    prevent_destroy = true
  }
}

output "state_bucket" {
  value       = google_storage_bucket.tfstate.name
  description = "Pass to the other configurations as -backend-config=bucket=..."
}
