# Visitors connect to the tenant API host's WebSocket
# (`/v1/ws?installation=<websocket installation>`) with a token their browser
# makes up (`guest.<hex>`); the `authenticator` setting hands each connect to
# `tenant:pixel_auth`, which lets them in as `guest-<16 hex>` for an hour.
# No API secret is ever in the site.

locals {
  extension_root = abspath("${path.module}/../extensions")
  # The tenant-private extensions, by directory under extensions/.
  extensions = toset(["pixel_auth", "tile_init", "tile_painter", "tile_snapshot", "canvas_init", "canvas_painter"])
  # name and version of each manifest: an installation follows a new version.
  manifests = {
    for k in local.extensions : k => {
      name    = regex("(?m)^name = \"([^\"]+)\"", file("${local.extension_root}/${k}/trestap-extension.toml"))[0]
      version = regex("(?m)^version = \"([^\"]+)\"", file("${local.extension_root}/${k}/trestap-extension.toml"))[0]
    }
  }
}

# --- tenant-private extensions ----------------------------------------------
#
# Registered (signed, no review) with the CLI: signing stays outside the
# provider, so `trestap extension publish` runs as a local command (token from
# TRESTAP_TOKEN). It runs again only when a manifest changes (a new
# `version`); registered versions never change.
resource "terraform_data" "package" {
  for_each = local.extensions

  triggers_replace = [
    var.tenant_id,
    filesha256("${local.extension_root}/${each.key}/trestap-extension.toml"),
  ]

  provisioner "local-exec" {
    command = join(" ", concat(
      [
        var.trestap_cli, "--server", "'${var.trestap_server}'", "--tenant", var.tenant_id,
        "extension", "publish", "--yes",
        "--path", "'${local.extension_root}/${each.key}'",
        "--key", "'${var.signing_key}'",
      ],
      lookup(var.artifacts, each.key, "") != "" ? ["--artifact", "'${var.artifacts[each.key]}'"] : [],
    ))
  }

  # Every schema a manifest names must exist before its package registers.
  depends_on = [trestap_schema.pixel_event_placed, trestap_schema.pixel_tile, trestap_schema.canvas_snapshot]
}

moved {
  from = terraform_data.auth_package
  to   = terraform_data.package["pixel_auth"]
}

# The connect hook: no settings, no data, no hosts, so no grants.
resource "trestap_extension" "pixel_auth" {
  tenant     = var.tenant_id
  listing    = local.manifests.pixel_auth.name
  version    = local.manifests.pixel_auth.version
  depends_on = [terraform_data.package["pixel_auth"]]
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
# Limits (var.ws_limits): by default one guest sends at most 1 pixel/s
# (burst 3); all guests together 50/s (burst 100); at most 4 open
# connections per client address, 1000 in all. scripts/loadtest.sh raises
# them for a test and a normal deploy puts them back.
resource "trestap_extension" "websocket" {
  tenant  = var.tenant_id
  listing = "websocket"
  settings = jsonencode(merge(
    {
      authenticator = trestap_extension.pixel_auth.installation_id
      echo          = "all"
    },
    var.ws_limits,
  ))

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
