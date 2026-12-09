# The whole canvas in one compressed snapshot object (tenant:canvas_snapshot,
# ID = UUIDv5 of "canvas" in the Pixel Place namespace), kept current by the
# transformer tenant:canvas_painter. Pages fetch it with `get_objects`, draw it,
# then subscribe to pixels from its per-partition `positions` (card d7d1673f).
#
# Rollout (scripts/deploy.sh sets nothing here; the defaults are the steady state):
# 1. var.canvas_init = true, var.canvas_paint = false: the schema, the read
#    grant, canvas_init (creates the object: a transformer only patches
#    existing objects) and the painter with its grants, without a subscription.
# 2. Once the object exists: var.canvas_paint = true: the painter subscribes
#    from the start of the log, single-threaded, and rebuilds the snapshot.
# 3. var.canvas_init = false: canvas_init is removed (the object stays).

resource "trestap_schema" "canvas_snapshot" {
  tenant = var.tenant_id
  source = file("${local.schema_dir}/canvas_snapshot.trestap")
}

# Guests read the snapshot (get_objects); nothing else of it.
resource "trestap_grant" "websocket_read_snapshot" {
  extension = trestap_extension.websocket.id
  access    = "read"
  schema    = trestap_schema.canvas_snapshot.name
}

# --- canvas_init (creates the object once) ------------------------------------

resource "trestap_extension" "canvas_init" {
  count      = var.canvas_init ? 1 : 0
  tenant     = var.tenant_id
  listing    = local.manifests.canvas_init.name
  version    = local.manifests.canvas_init.version
  depends_on = [terraform_data.package["canvas_init"]]

  dynamic "subscription" {
    for_each = var.canvas_init_subscribe ? [1] : []
    content {
      name        = "canvas-init"
      kind        = "processor"
      event_types = [trestap_schema.pixel_event_placed.name]
      start       = "earliest"
    }
  }
}

resource "trestap_grant" "canvas_init_reads_pixel" {
  count     = var.canvas_init ? 1 : 0
  extension = trestap_extension.canvas_init[0].id
  access    = "read"
  schema    = trestap_schema.pixel_event_placed.name
  fields    = ["x"]
}

resource "trestap_grant" "canvas_init_writes_canvas" {
  count     = var.canvas_init ? 1 : 0
  extension = trestap_extension.canvas_init[0].id
  access    = "write"
  schema    = trestap_schema.canvas_snapshot.name
  fields    = ["canvas"]
}

# --- canvas_painter (single-threaded) -----------------------------------------
#
# One call at a time in the whole installation (concurrency 1) and one batch
# in flight (policy concurrency 1): pixels apply strictly one after another,
# in log order. Transformers take no batches.

resource "trestap_extension" "canvas_painter" {
  tenant      = var.tenant_id
  listing     = local.manifests.canvas_painter.name
  version     = local.manifests.canvas_painter.version
  concurrency = 1
  depends_on  = [terraform_data.package["canvas_painter"]]

  # Added only once its grants exist (and the object): a delivery without
  # the read grant is skipped without a call.
  dynamic "subscription" {
    for_each = var.canvas_paint ? [1] : []
    content {
      name        = "canvas-painter"
      kind        = "transformer"
      event_types = [trestap_schema.pixel_event_placed.name]
      object_type = trestap_schema.canvas_snapshot.name
      start       = "earliest"
      policy {
        concurrency = 1
      }
    }
  }
}

resource "trestap_grant" "canvas_painter_reads_pixel" {
  extension = trestap_extension.canvas_painter.id
  access    = "read"
  schema    = trestap_schema.pixel_event_placed.name
  fields    = ["x", "y", "color", "author"]
}

resource "trestap_grant" "canvas_painter_reads_snapshot" {
  extension = trestap_extension.canvas_painter.id
  access    = "read"
  schema    = trestap_schema.canvas_snapshot.name
  fields    = ["canvas", "pixels", "offsets", "authors", "positions"]
}

resource "trestap_grant" "canvas_painter_writes_snapshot" {
  extension = trestap_extension.canvas_painter.id
  access    = "write"
  schema    = trestap_schema.canvas_snapshot.name
  fields    = ["pixels", "offsets", "authors", "positions"]
}

# Who sent each pixel: the name shown carries the sender's tag.
resource "trestap_grant" "canvas_painter_sources" {
  extension = trestap_extension.canvas_painter.id
  access    = "sources"
}
