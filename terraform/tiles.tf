# The canvas state as 100 tile objects (`tenant:pixel_tile`), kept current
# by the flow `paint`:
#
#   websocket -> tile_init (processor) -> tile_painter (transformer)
#
# Pixel events carry their tile's object ID as subject and the tile name as
# partition key, so one tile's pixels are painted one at a time and in order.
# tile_init sets `tile`, which creates the object on the tile's first pixel
# (only a flow processor's `set` creates objects); tile_painter gets the tile
# as stored plus the pixel and writes the whole `pixels` map with the pixel
# set (a patch replaces a map field, it does not merge keys).
#
# Interim: platform card 535c9aff (a stand-alone processor that creates its
# object, per-key map merges, `start: {objects}` on the WebSocket) replaces
# this with one processor and lets the page load the tiles on connect.

resource "trestap_extension" "tile_init" {
  tenant     = var.tenant_id
  listing    = local.manifests.tile_init.name
  version    = local.manifests.tile_init.version
  depends_on = [terraform_data.package["tile_init"]]
}

resource "trestap_extension" "tile_painter" {
  tenant     = var.tenant_id
  listing    = local.manifests.tile_painter.name
  version    = local.manifests.tile_painter.version
  depends_on = [terraform_data.package["tile_painter"]]
}

# tile_init: where the pixel is, and the tile's name.
resource "trestap_grant" "tile_init_reads_pixel" {
  extension = trestap_extension.tile_init.id
  access    = "read"
  schema    = trestap_schema.pixel_event_placed.name
  fields    = ["x", "y"]
}

resource "trestap_grant" "tile_init_writes_tile" {
  extension = trestap_extension.tile_init.id
  access    = "write"
  schema    = trestap_schema.pixel_tile.name
  fields    = ["tile"]
}

# tile_painter: the pixel, the tile in hand, and its pixels.
resource "trestap_grant" "tile_painter_reads_pixel" {
  extension = trestap_extension.tile_painter.id
  access    = "read"
  schema    = trestap_schema.pixel_event_placed.name
  fields    = ["x", "y", "color"]
}

resource "trestap_grant" "tile_painter_reads_tile" {
  extension = trestap_extension.tile_painter.id
  access    = "read"
  schema    = trestap_schema.pixel_tile.name
  fields    = ["tile", "pixels"]
}

resource "trestap_grant" "tile_painter_writes_pixels" {
  extension = trestap_extension.tile_painter.id
  access    = "write"
  schema    = trestap_schema.pixel_tile.name
  fields    = ["pixels"]
}

resource "trestap_flow" "paint" {
  tenant      = var.tenant_id
  name        = "paint"
  description = "Pixel Place: keeps the tile objects current"

  node {
    id           = "websocket"
    role         = "input"
    installation = trestap_extension.websocket.installation_id
  }

  node {
    id           = "init"
    role         = "processor"
    installation = trestap_extension.tile_init.installation_id
  }

  node {
    id           = "painter"
    role         = "transformer"
    installation = trestap_extension.tile_painter.installation_id
    object_type  = trestap_schema.pixel_tile.name
  }

  edge {
    from = "websocket"
    to   = "init"
    type = trestap_schema.pixel_event_placed.name
  }

  edge {
    from = "init"
    to   = "painter"
    type = trestap_schema.pixel_event_placed.name
  }

  depends_on = [
    trestap_grant.websocket_emit_pixel_placed,
    trestap_grant.tile_init_reads_pixel,
    trestap_grant.tile_init_writes_tile,
    trestap_grant.tile_painter_reads_pixel,
    trestap_grant.tile_painter_reads_tile,
    trestap_grant.tile_painter_writes_pixels,
  ]
}
