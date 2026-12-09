#!/usr/bin/env bash
# Builds tenant:pixel_auth, applies the Terraform configuration and publishes
# the site. Run from anywhere; needs cargo (target wasm32-wasip2), terraform,
# the trestap CLI and the trestap Terraform provider (see README "Setup").
#
#   TRESTAP_TOKEN  a Terraform token of the tenant (default: PIXEL_PLACE_TERAFORM_KEY)
#   TENANT_ID      the tenant UUID (default: PIXEL_PLACE_TENANT_ID)
#   AUTO_APPROVE=1 apply without asking
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOOLS="$ROOT/.tools"
[ -d "$TOOLS" ] && export PATH="$TOOLS:$PATH"
[ -d "$HOME/.cargo/bin" ] && export PATH="$HOME/.cargo/bin:$PATH"
[ -f "$TOOLS/tf/dev.tfrc" ] && export TF_CLI_CONFIG_FILE="${TF_CLI_CONFIG_FILE:-$TOOLS/tf/dev.tfrc}"

export TRESTAP_TOKEN="${TRESTAP_TOKEN:-${PIXEL_PLACE_TERAFORM_KEY:-}}"
export TF_VAR_tenant_id="${TENANT_ID:-${PIXEL_PLACE_TENANT_ID:-}}"
[ -n "$TRESTAP_TOKEN" ] || { echo "TRESTAP_TOKEN (or PIXEL_PLACE_TERAFORM_KEY) is not set" >&2; exit 2; }
[ -n "$TF_VAR_tenant_id" ] || { echo "TENANT_ID (or PIXEL_PLACE_TENANT_ID) is not set" >&2; exit 2; }

KEY="$ROOT/keys/pixel_auth.key"
if [ ! -f "$KEY" ]; then
  mkdir -p "$ROOT/keys"
  trestap extension keygen --out "$KEY"
  echo "Created the signing key $KEY: back it up, every version of tenant:pixel_auth must be signed with it." >&2
fi
export TF_VAR_signing_key="$KEY"
export TF_VAR_trestap_cli="$(command -v trestap)"

# The extensions' components (the auth crate's library is pixelplace_auth).
ARTS=()
for ext in pixel_auth tile_init tile_painter tile_snapshot; do
  (cd "$ROOT/extensions/$ext" && cargo build --release --target wasm32-wasip2)
  lib="pixelplace_${ext#pixel_}"
  ARTS+=("\"$ext\" = \"$ROOT/extensions/$ext/target/wasm32-wasip2/release/$lib.wasm\"")
done
export TF_VAR_artifacts="{$(IFS=,; echo "${ARTS[*]}")}"

TF=(terraform -chdir="$ROOT/terraform")
APPROVE=()
[ "${AUTO_APPROVE:-0}" = "1" ] && APPROVE=(-auto-approve)

# Step 1: everything the page needs, before the page itself, so the
# websocket installation ID is known.
"${TF[@]}" apply -input=false "${APPROVE[@]}" \
  -target=trestap_grant.websocket_read_pixel_placed \
  -target=trestap_grant.websocket_emit_pixel_placed \
  -target=trestap_function_limits.pixel_auth \
  -target=trestap_retention.pixel_event_placed \
  -target=trestap_flow.paint \
  -target=terraform_data.package \
  -target=terraform_data.auth_package

# Step 2: point the page at the installation.
ID="$("${TF[@]}" output -raw websocket_installation_id)"
CONFIG="$ROOT/site/config.json"
WANT="{\"installation\": \"$ID\"}"
if [ "$(cat "$CONFIG" 2>/dev/null)" != "$WANT" ]; then
  printf '%s\n' "$WANT" > "$CONFIG"
  echo "Wrote $CONFIG (commit it)." >&2
fi

# Step 3: the whole configuration, including the site.
"${TF[@]}" apply -input=false "${APPROVE[@]}"

# Step 4 (processor mode): the snapshot processor's batch size, which the
# provider cannot set yet (card 535c9aff). One batch in flight, so it stays
# single-threaded.
if [ "${TF_VAR_tile_mode:-flow}" = "processor" ]; then
  trestap --server "${TRESTAP_SERVER:-https://trestap.com}" --tenant "$TF_VAR_tenant_id" \
    subscription update tile-snapshot --max-batch "${TILE_MAX_BATCH:-200}" --concurrency 1 --yes
fi
"${TF[@]}" output
