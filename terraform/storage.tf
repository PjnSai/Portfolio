# Images and CV files: two buckets per environment. They are private: files
# reach visitors only through the API, and only that environment's API account
# may read, add or delete them. Soft delete days are set in variables.tf.
locals {
  soft_delete_days = {
    staging = var.soft_delete_days_staging
    prod    = var.soft_delete_days_prod
  }

  buckets = {
    media-staging = "staging"
    cv-staging    = "staging"
    media-prod    = "prod"
    cv-prod       = "prod"
  }
}

resource "google_storage_bucket" "files" {
  for_each = local.buckets

  name                        = "${var.project_id}-${each.key}"
  location                    = var.region
  storage_class               = "STANDARD"
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = false

  versioning {
    enabled = false
  }

  soft_delete_policy {
    retention_duration_seconds = local.soft_delete_days[each.value] * 86400
  }

  lifecycle {
    prevent_destroy = true
  }
}

# Authoritative for this role on each bucket: only the environment's own API
# account. roles/storage.objectUser covers what the API does (upload, read and
# delete a file); no account is given object rights at project level.
resource "google_storage_bucket_iam_binding" "object_user" {
  for_each = local.buckets

  bucket  = google_storage_bucket.files[each.key].name
  role    = "roles/storage.objectUser"
  members = [google_service_account.runtime["run-api-${each.value}"].member]
}
