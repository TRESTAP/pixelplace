resource "trestap_schema" "pixel_event" {
  tenant = var.tenant_id

  source = <<-TRESTAP
    /// Something happened on the Pixel Place canvas.
    event tenant:pixel_event {
    }
  TRESTAP
}

resource "trestap_schema" "pixel_event_placed" {
  tenant = var.tenant_id

  source = <<-TRESTAP
    /// A guest placed one pixel on the 1280x1280 Pixel Place canvas.
    /// Partition key: `canvas` (one partition keeps placements in order).
    event tenant:pixel_event.placed extends tenant:pixel_event {
      1: x       u16     required max(1279)
      2: y       u16     required max(1279)
      3: color   string  required pattern("^#[0-9a-fA-F]{6}$")
      4: author  string? max(32)   /// Display name the guest chose (not verified).
    }
  TRESTAP

  depends_on = [trestap_schema.pixel_event]
}

resource "trestap_retention" "pixel_event_placed" {
  tenant     = var.tenant_id
  event_type = trestap_schema.pixel_event_placed.name
  days       = var.retention_days
  forever    = var.retention_days == null ? true : null
}
