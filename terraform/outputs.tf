output "repository_url" {
  description = "Docker repository URL for the portfolio images."
  value       = "${google_artifact_registry_repository.portfolio.location}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.portfolio.repository_id}"
}

output "service_account_emails" {
  description = "Runtime service account emails by account ID."
  value       = { for id, sa in google_service_account.runtime : id => sa.email }
}

output "bucket_names" {
  description = "Image and CV bucket names by purpose and environment."
  value       = { for key, bucket in google_storage_bucket.files : key => bucket.name }
}
