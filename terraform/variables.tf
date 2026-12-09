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

# Rollout of the canvas snapshot (canvas.tf). The defaults are the steady state.
variable "canvas_init" {
  type        = bool
  description = "Install tenant:canvas_init, which creates the snapshot object. Only while rolling out (canvas.tf)."
  default     = false
}

variable "canvas_init_subscribe" {
  type        = bool
  description = "canvas_init's subscription (from the start of the log); false for the apply that installs it, so its grants exist first."
  default     = true
}

variable "canvas_paint" {
  type        = bool
  description = "canvas_painter's subscription; false until the snapshot object exists and the painter's grants are in place."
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
    # Effectively a cap for the whole installation while trestapd sees every
    # visitor as the load balancer's address (no trusted proxies; 2026-12-09:
    # 4 here locked out all new visitors). max_connections is the real cap.
    max_connections_per_address = 10000
    max_connections             = 1000
  }
}

variable "emit_rate_per_sec" {
  type        = number
  description = "Tenant emit rate override (trestap_limits). null: no override, the tier's or site default (1000/s) applies."
  default     = null
}
