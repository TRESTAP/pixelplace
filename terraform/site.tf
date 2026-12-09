# The page lives on the tenant's own static site; its script connects to the
# tenant API host (wss://<site_name>.api.tenant-events.com/v1/ws), which the
# site CSP allows by itself, so no allowed_hosts; nobody may frame it.

resource "trestap_site" "pixelplace" {
  tenant          = var.tenant_id
  name            = var.site_name
  allowed_hosts   = []
  frame_ancestors = []
  offline         = false
}

# Syncs ../site into the draft (files not in it are deleted) and publishes
# it. The backend comes first, so the page never points at an installation
# that is not there yet. site/config.json holds the websocket installation ID
# (scripts/deploy.sh writes it).
resource "trestap_site_deployment" "pixelplace" {
  tenant     = trestap_site.pixelplace.tenant
  source_dir = abspath("${path.module}/../site")
  publish    = true

  depends_on = [
    trestap_grant.websocket_read_pixel_placed,
    trestap_grant.websocket_emit_pixel_placed,
    trestap_function_limits.pixel_auth,
    trestap_retention.pixel_event_placed,
    trestap_grant.websocket_read_presence,
    trestap_grant.websocket_emit_presence,
    trestap_retention.presence_seen,
  ]
}
