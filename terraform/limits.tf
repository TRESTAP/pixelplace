# The tenant's emit rate, only while an override is set (load tests).
# Without it the resource is destroyed, which returns every limit to the
# tenant's tier or the site default.
resource "trestap_limits" "tenant" {
  count = var.emit_rate_per_sec == null ? 0 : 1

  tenant            = var.tenant_id
  emit_rate_per_sec = var.emit_rate_per_sec
  emit_burst        = var.emit_rate_per_sec
}
