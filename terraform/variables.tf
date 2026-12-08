variable "trestap_server" {
  type        = string
  description = "Trestap API server URL (HTTPS only)."
  default     = "https://trestap.com"
}

variable "tenant_id" {
  type        = string
  description = "Target Trestap tenant UUID (TF_VAR_tenant_id; scripts/deploy.sh takes it from PIXEL_PLACE_TENANT_ID)."
}

variable "site_name" {
  type        = string
  description = "Tenant static site name: https://<site_name>.tenant-events.com/."
  default     = "pixelplace"
}

variable "retention_days" {
  type        = number
  description = "Days to keep placed pixels. null keeps them forever, so the whole canvas replays."
  default     = null
}

variable "signing_key" {
  type        = string
  description = "Path of the Ed25519 key tenant:pixel_auth is signed with (`trestap extension keygen`). Every version must be signed with the same key."
  default     = ""
}

variable "auth_artifact" {
  type        = string
  description = "Prebuilt WASM component of tenant:pixel_auth (cargo build --release --target wasm32-wasip2); empty: `trestap extension publish` builds it."
  default     = ""
}

variable "trestap_cli" {
  type        = string
  description = "The trestap CLI used to publish the extension."
  default     = "trestap"
}
