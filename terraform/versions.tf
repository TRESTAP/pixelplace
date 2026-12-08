terraform {
  required_version = ">= 1.11"

  required_providers {
    trestap = {
      source = "trestap/trestap"
    }
  }
}

# The token comes from TRESTAP_TOKEN: a Terraform token of the tenant
# (`trestap token create --terraform`), so every change is recorded in the
# tenant's audit trail as client `terraform`. scripts/deploy.sh maps
# PIXEL_PLACE_TERAFORM_KEY to it.
#
# The provider is not on a public registry: build it from the Trestap source
# (data-stream/examples/dev-provider.sh) and point TF_CLI_CONFIG_FILE at the
# dev.tfrc it writes (README "Setup").
provider "trestap" {
  server = var.trestap_server
}
