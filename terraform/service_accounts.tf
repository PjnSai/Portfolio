# Runtime identities only. Project roles are added later, one by one, with the services that use them.
locals {
  service_accounts = {
    run-api-staging        = "Cloud Run API (staging)"
    run-api-prod           = "Cloud Run API (production)"
    run-cleanup-staging    = "Cloud Run cleanup job (staging)"
    run-cleanup-prod       = "Cloud Run cleanup job (production)"
    worker-invoker-staging = "Worker invoker (staging)"
    worker-invoker-prod    = "Worker invoker (production)"
  }
}

resource "google_service_account" "runtime" {
  for_each = local.service_accounts

  account_id   = each.key
  display_name = each.value
}
