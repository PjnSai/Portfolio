variable "project_id" {
  description = "Google Cloud project ID."
  type        = string
}

variable "region" {
  description = "Region for all regional resources."
  type        = string
  default     = "us-east1"
}

# Soft delete for the image and CV buckets (storage.tf): how many days a deleted
# file can still be restored. 0 turns it off; otherwise Google accepts 3 to 90.
# Change the value here, in a pull request, never in the console: the next
# apply would put this value back. A new value applies only to files deleted
# after it, and a soft-deleted file cannot be removed before its days are up.
variable "soft_delete_days_staging" {
  description = "Days a deleted file in the staging buckets stays restorable (0 = off, else 3 to 90)."
  type        = number
  default     = 3

  validation {
    condition = (
      floor(var.soft_delete_days_staging) == var.soft_delete_days_staging &&
      (var.soft_delete_days_staging == 0 || (var.soft_delete_days_staging >= 3 && var.soft_delete_days_staging <= 90))
    )
    error_message = "soft_delete_days_staging must be 0 or a whole number from 3 to 90."
  }
}

variable "soft_delete_days_prod" {
  description = "Days a deleted file in the production buckets stays restorable (0 = off, else 3 to 90)."
  type        = number
  default     = 7

  validation {
    condition = (
      floor(var.soft_delete_days_prod) == var.soft_delete_days_prod &&
      (var.soft_delete_days_prod == 0 || (var.soft_delete_days_prod >= 3 && var.soft_delete_days_prod <= 90))
    )
    error_message = "soft_delete_days_prod must be 0 or a whole number from 3 to 90."
  }
}
