# Presence: open pages send `tenant:presence_event.seen` when they connect
# and once a minute; pages count the distinct sessions heard recently ("N
# drawing now"). These are not pixels, so they are kept one day (pixels are
# kept forever).

resource "trestap_schema" "presence_event" {
  tenant = var.tenant_id
  source = file("${local.schema_dir}/presence_event.trestap")
}

resource "trestap_schema" "presence_seen" {
  tenant     = var.tenant_id
  source     = file("${local.schema_dir}/presence_event.seen.trestap")
  depends_on = [trestap_schema.presence_event]
}

resource "trestap_retention" "presence_seen" {
  tenant     = var.tenant_id
  event_type = trestap_schema.presence_seen.name
  days       = 1
}

# Guests send and receive heartbeats, nothing else of this type.
resource "trestap_grant" "websocket_read_presence" {
  extension = trestap_extension.websocket.id
  access    = "read"
  schema    = trestap_schema.presence_seen.name
}

resource "trestap_grant" "websocket_emit_presence" {
  extension = trestap_extension.websocket.id
  access    = "emit"
  schema    = trestap_schema.presence_seen.name
}
