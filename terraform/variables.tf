variable "project_id" {
  description = "Google Cloud project ID."
  type        = string
}

variable "region" {
  description = "Region for all regional resources."
  type        = string
  default     = "us-east1"
}
