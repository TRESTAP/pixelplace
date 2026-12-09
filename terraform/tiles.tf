# The canvas state as 100 tile objects (`tenant:pixel_tile`). Pixel events
# carry their tile's object ID as subject and the tile name as partition key,
# so one tile's pixels apply one at a time and in order.
#
# var.tile_mode picks what keeps the tiles current:
#
# - "processor" (platform card 535c9aff): one processor, tenant:tile_snapshot,
#   per key; its patch sets `tile` and one key of `pixels` (map keys merge,
#   the first `set` creates the tile). The WebSocket transport may read the
#   tiles, so the page starts from them (`start: {objects}`).
# - "flow" (interim, before the card): flow `paint`, websocket -> tile_init
#   (processor, creates the tile) -> tile_painter (transformer, writes the
#   whole `pixels` map, since patches then replaced map fields).

locals {
  processor_mode = var.tile_mode == "processor"
  flow_mode      = var.tile_mode == "flow"
}

# --- processor mode ---------------------------------------------------------

# Single-threaded: one call at a time in the whole installation
# (concurrency 1) and one batch in flight (policy concurrency 1), so the
# snapshot is built strictly one pixel after another, in log order, across
# all tiles. Ordering per_key (the manifest) is what allows batches: a
# batch's calls still run one per event in order, and its patches commit
# in one transaction.
resource "trestap_extension" "tile_snapshot" {
  count       = local.processor_mode ? 1 : 0
  tenant      = var.tenant_id
  listing     = local.manifests.tile_snapshot.name
  version     = local.manifests.tile_snapshot.version
  concurrency = 1
  depends_on  = [terraform_data.package["tile_snapshot"]]

  # Left out while var.tile_subscribe is false: the first switch to
  # processor mode creates the installation and its grants first, then the
  # subscription, so no event is delivered before the read grant exists
  # (a delivery without one is skipped without a call).
  dynamic "subscription" {
    for_each = var.tile_subscribe ? [1] : []
    content {
      name        = "tile-snapshot"
      kind        = "processor"
      event_types = [trestap_schema.pixel_event_placed.name]
      # From the start: on fresh (wiped) tiles this rebuilds them from every
      # real pixel in the log.
      start = "earliest"
      policy {
        concurrency = 1
      }
      # max_batch (card 535c9aff) is not in the provider's subscription
      # policy yet: scripts/deploy.sh sets it with the CLI (TILE_MAX_BATCH).
    }
  }
}

resource "trestap_grant" "tile_snapshot_reads_pixel" {
  count     = local.processor_mode ? 1 : 0
  extension = trestap_extension.tile_snapshot[0].id
  access    = "read"
  schema    = trestap_schema.pixel_event_placed.name
  fields    = ["x", "y", "color", "author"]
}

resource "trestap_grant" "tile_snapshot_writes_tile" {
  count     = local.processor_mode ? 1 : 0
  extension = trestap_extension.tile_snapshot[0].id
  access    = "write"
  schema    = trestap_schema.pixel_tile.name
  fields    = ["tile", "pixels", "authors"]
}

# The page's guests read the tiles: `start: {objects}` hands them out first
# (card 535c9aff). Independent of tile_mode.
resource "trestap_grant" "websocket_read_tile" {
  extension = trestap_extension.websocket.id
  access    = "read"
  schema    = trestap_schema.pixel_tile.name
}

# --- flow mode (interim) ----------------------------------------------------

resource "trestap_extension" "tile_init" {
  count      = local.flow_mode ? 1 : 0
  tenant     = var.tenant_id
  listing    = local.manifests.tile_init.name
  version    = local.manifests.tile_init.version
  depends_on = [terraform_data.package["tile_init"]]
}

resource "trestap_extension" "tile_painter" {
  count      = local.flow_mode ? 1 : 0
  tenant     = var.tenant_id
  listing    = local.manifests.tile_painter.name
  version    = local.manifests.tile_painter.version
  depends_on = [terraform_data.package["tile_painter"]]
}

resource "trestap_grant" "tile_init_reads_pixel" {
  count     = local.flow_mode ? 1 : 0
  extension = trestap_extension.tile_init[0].id
  access    = "read"
  schema    = trestap_schema.pixel_event_placed.name
  fields    = ["x", "y"]
}

resource "trestap_grant" "tile_init_writes_tile" {
  count     = local.flow_mode ? 1 : 0
  extension = trestap_extension.tile_init[0].id
  access    = "write"
  schema    = trestap_schema.pixel_tile.name
  fields    = ["tile"]
}

resource "trestap_grant" "tile_painter_reads_pixel" {
  count     = local.flow_mode ? 1 : 0
  extension = trestap_extension.tile_painter[0].id
  access    = "read"
  schema    = trestap_schema.pixel_event_placed.name
  fields    = ["x", "y", "color"]
}

resource "trestap_grant" "tile_painter_reads_tile" {
  count     = local.flow_mode ? 1 : 0
  extension = trestap_extension.tile_painter[0].id
  access    = "read"
  schema    = trestap_schema.pixel_tile.name
  fields    = ["tile", "pixels"]
}

resource "trestap_grant" "tile_painter_writes_pixels" {
  count     = local.flow_mode ? 1 : 0
  extension = trestap_extension.tile_painter[0].id
  access    = "write"
  schema    = trestap_schema.pixel_tile.name
  fields    = ["pixels"]
}

resource "trestap_flow" "paint" {
  count       = local.flow_mode ? 1 : 0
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
    installation = trestap_extension.tile_init[0].installation_id
  }

  node {
    id           = "painter"
    role         = "transformer"
    installation = trestap_extension.tile_painter[0].installation_id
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

moved {
  from = trestap_extension.tile_init
  to   = trestap_extension.tile_init[0]
}
moved {
  from = trestap_extension.tile_painter
  to   = trestap_extension.tile_painter[0]
}
moved {
  from = trestap_grant.tile_init_reads_pixel
  to   = trestap_grant.tile_init_reads_pixel[0]
}
moved {
  from = trestap_grant.tile_init_writes_tile
  to   = trestap_grant.tile_init_writes_tile[0]
}
moved {
  from = trestap_grant.tile_painter_reads_pixel
  to   = trestap_grant.tile_painter_reads_pixel[0]
}
moved {
  from = trestap_grant.tile_painter_reads_tile
  to   = trestap_grant.tile_painter_reads_tile[0]
}
moved {
  from = trestap_grant.tile_painter_writes_pixels
  to   = trestap_grant.tile_painter_writes_pixels[0]
}
moved {
  from = trestap_flow.paint
  to   = trestap_flow.paint[0]
}
