output "site_url" {
  description = "Public URL of Pixel Place."
  value       = trestap_site.pixelplace.url
}

output "site_api_url" {
  description = "The tenant API host the page talks to."
  value       = trestap_site.pixelplace.api_url
}

output "site_version" {
  description = "Published version of the site."
  value       = trestap_site_deployment.pixelplace.version
}

output "websocket_installation_id" {
  description = "The page connects to /v1/ws?installation=<this> (site/config.json)."
  value       = trestap_extension.websocket.installation_id
}

output "pixel_auth_installation_id" {
  description = "Installation of the tenant:pixel_auth connect hook."
  value       = trestap_extension.pixel_auth.installation_id
}

output "event_type" {
  description = "The event type the page sends and subscribes to."
  value       = trestap_schema.pixel_event_placed.name
}
