# Containers only. Values are added by hand so they never reach the Terraform state.
locals {
  secrets = {
    api-staging     = "run-api-staging"
    api-prod        = "run-api-prod"
    cleanup-staging = "run-cleanup-staging"
    cleanup-prod    = "run-cleanup-prod"
  }
}

resource "google_secret_manager_secret" "runtime" {
  for_each = local.secrets

  secret_id = each.key

  replication {
    user_managed {
      replicas {
        location = var.region
      }
    }
  }

  lifecycle {
    prevent_destroy = true
  }
}

# Authoritative for this role on each secret: only its own runtime account can read it.
resource "google_secret_manager_secret_iam_binding" "accessor" {
  for_each = local.secrets

  secret_id = google_secret_manager_secret.runtime[each.key].id
  role      = "roles/secretmanager.secretAccessor"
  members   = [google_service_account.runtime[each.value].member]
}
