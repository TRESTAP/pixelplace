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
  description = "Days to keep placed pixels. null (the default) keeps them forever: pixels never expire."
  default     = null
}

variable "signing_key" {
  type        = string
  description = "Path of the Ed25519 key the tenant-private extensions are signed with (`trestap extension keygen`). Every version must be signed with the same key."
  default     = ""
}

variable "artifacts" {
  type        = map(string)
  description = "Prebuilt WASM components by extension directory (pixel_auth, tile_init, tile_painter, tile_snapshot; cargo build --release --target wasm32-wasip2). One left out is built by `trestap extension publish`."
  default     = {}
}

variable "trestap_cli" {
  type        = string
  description = "The trestap CLI used to publish the extensions."
  default     = "trestap"
}

variable "tile_mode" {
  type        = string
  description = "What keeps the tile objects current: \"processor\" (tenant:tile_snapshot; needs platform card 535c9aff) or \"flow\" (the interim paint flow). See tiles.tf."
  default     = "flow"

  validation {
    condition     = contains(["processor", "flow"], var.tile_mode)
    error_message = "tile_mode is \"processor\" or \"flow\"."
  }
}

variable "tile_subscribe" {
  type        = bool
  description = "Processor mode: whether tile_snapshot's subscription exists. false only for the first apply of processor mode (installation and grants before any delivery). Its max_batch is set by scripts/deploy.sh (TILE_MAX_BATCH, default 200)."
  default     = true
}
variable "ws_limits" {
  type        = map(number)
  description = "Send and connection limits of the websocket installation (docs/websocket-protocol.md). The defaults are for real visitors; scripts/loadtest.sh overrides them for a test."
  default = {
    send_rate_per_sec              = 1
    send_burst                     = 3
    installation_send_rate_per_sec = 100 # pixels + one presence heartbeat per open page a minute
    installation_send_burst        = 200
    max_connections_per_address    = 4
    max_connections                = 1000
  }
}

variable "emit_rate_per_sec" {
  type        = number
  description = "Tenant emit rate override (trestap_limits). null: no override, the tier's or site default (1000/s) applies."
  default     = null
}
