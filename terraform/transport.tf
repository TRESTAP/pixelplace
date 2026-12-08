# Visitors connect to the tenant API host's WebSocket
# (`/v1/ws?installation=<websocket installation>`) with a token their browser
# makes up (`guest.<hex>`); the `authenticator` setting hands each connect to
# `tenant:pixel_auth`, which lets them in as `guest-<16 hex>` for an hour.
# No API secret is ever in the site.

locals {
  auth_dir = abspath("${path.module}/../extensions/pixel_auth")
  # name and version of the manifest: the installation follows a new version.
  auth_manifest = {
    name    = regex("(?m)^name = \"([^\"]+)\"", file("${local.auth_dir}/trestap-extension.toml"))[0]
    version = regex("(?m)^version = \"([^\"]+)\"", file("${local.auth_dir}/trestap-extension.toml"))[0]
  }
}

# --- the authenticator (tenant-private extension) ---------------------------
#
# Registered (signed, no review) with the CLI: signing stays outside the
# provider, so `trestap extension publish` runs as a local command (token from
# TRESTAP_TOKEN). It runs again only when the manifest changes (a new
# `version`); registered versions never change.
resource "terraform_data" "auth_package" {
  triggers_replace = [
    var.tenant_id,
    filesha256("${local.auth_dir}/trestap-extension.toml"),
  ]

  provisioner "local-exec" {
    command = join(" ", concat(
      [
        var.trestap_cli, "--server", "'${var.trestap_server}'", "--tenant", var.tenant_id,
        "extension", "publish", "--yes",
        "--path", "'${local.auth_dir}'",
        "--key", "'${var.signing_key}'",
      ],
      var.auth_artifact != "" ? ["--artifact", "'${var.auth_artifact}'"] : [],
    ))
  }
}

# The connect hook: no settings, no data, no hosts, so no grants.
resource "trestap_extension" "pixel_auth" {
  tenant     = var.tenant_id
  listing    = local.auth_manifest.name
  version    = local.auth_manifest.version
  depends_on = [terraform_data.auth_package]
}

# It runs on every guest connect, before the guest is known; its cap matches
# the platform's per-installation connect limit (100/s, burst 200).
resource "trestap_function_limits" "pixel_auth" {
  extension = trestap_extension.pixel_auth.id
  limits = {
    authenticator = { per_sec = 100, burst = 200 }
  }
}

# --- the WebSocket transport ------------------------------------------------
#
# `echo = "all"`: a pixel one guest sends reaches every other guest (and the
# replay from `earliest` includes pixels sent over this transport).
# Limits: one guest sends at most 1 pixel/s (burst 3); all guests together
# 50/s (burst 100); at most 4 open connections per client address, 1000 in all.
resource "trestap_extension" "websocket" {
  tenant  = var.tenant_id
  listing = "websocket"
  settings = jsonencode({
    authenticator                  = trestap_extension.pixel_auth.installation_id
    echo                           = "all"
    send_rate_per_sec              = 1
    send_burst                     = 3
    installation_send_rate_per_sec = 50
    installation_send_burst        = 100
    max_connections_per_address    = 4
    max_connections                = 1000
  })

  depends_on = [trestap_schema.pixel_event_placed]
}

# Guests read and send placed pixels, nothing else.
resource "trestap_grant" "websocket_read_pixel_placed" {
  extension = trestap_extension.websocket.id
  access    = "read"
  schema    = trestap_schema.pixel_event_placed.name
}

resource "trestap_grant" "websocket_emit_pixel_placed" {
  extension = trestap_extension.websocket.id
  access    = "emit"
  schema    = trestap_schema.pixel_event_placed.name
}
