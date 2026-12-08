locals {
  schema_dir = abspath("${path.module}/../schemas")
}

resource "trestap_schema" "pixel_event" {
  tenant = var.tenant_id
  source = file("${local.schema_dir}/pixel_event.trestap")
}

resource "trestap_schema" "pixel_event_placed" {
  tenant     = var.tenant_id
  source     = file("${local.schema_dir}/pixel_event.placed.trestap")
  depends_on = [trestap_schema.pixel_event]
}

# The canvas state, one object per 128x128 tile (the `paint` flow).
resource "trestap_schema" "pixel_tile" {
  tenant = var.tenant_id
  source = file("${local.schema_dir}/pixel_tile.trestap")
}

# Kept forever for now: until the WebSocket can start a subscription from
# the tile objects (platform card 535c9aff), the page still rebuilds the
# canvas from the log. Afterwards this can drop to a day.
resource "trestap_retention" "pixel_event_placed" {
  tenant     = var.tenant_id
  event_type = trestap_schema.pixel_event_placed.name
  days       = var.retention_days
  forever    = var.retention_days == null ? true : null
}
