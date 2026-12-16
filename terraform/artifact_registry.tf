# The free tier is 0.5 GB and one API image is about 90 MB, so only recent versions are kept.
resource "google_artifact_registry_repository" "portfolio" {
  repository_id          = "portfolio"
  location               = var.region
  format                 = "DOCKER"
  description            = "Container images for the portfolio site."
  cleanup_policy_dry_run = false

  cleanup_policies {
    id     = "keep-prod"
    action = "KEEP"
    condition {
      tag_state    = "TAGGED"
      tag_prefixes = ["prod"]
    }
  }

  cleanup_policies {
    id     = "keep-recent"
    action = "KEEP"
    most_recent_versions {
      keep_count = 3
    }
  }

  cleanup_policies {
    id     = "delete-rest"
    action = "DELETE"
    condition {
      tag_state = "ANY"
    }
  }

  lifecycle {
    prevent_destroy = true
  }
}

# Created by Cloud Functions for the kill-switch function. Only the cleanup policy is managed
# here; the other arguments match the existing repository so the import never replaces it.
import {
  to = google_artifact_registry_repository.gcf_artifacts
  id = "projects/${var.project_id}/locations/${var.region}/repositories/gcf-artifacts"
}

resource "google_artifact_registry_repository" "gcf_artifacts" {
  repository_id          = "gcf-artifacts"
  location               = var.region
  format                 = "DOCKER"
  description            = "This repository is created and used by Cloud Functions for storing function docker images."
  cleanup_policy_dry_run = false

  cleanup_policies {
    id     = "keep-recent"
    action = "KEEP"
    most_recent_versions {
      keep_count = 2
    }
  }

  cleanup_policies {
    id     = "delete-rest"
    action = "DELETE"
    condition {
      tag_state = "ANY"
    }
  }

  lifecycle {
    prevent_destroy = true
  }
}
