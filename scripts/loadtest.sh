#!/usr/bin/env bash
# Load test on the live canvas: raises the tenant emit rate and the websocket
# limits, runs scripts/loadgen.mjs, then ALWAYS puts the normal limits back
# (also on failure or Ctrl-C).
#
#   STAGES=1000:20,10000:20,100000:30 CONNS=125 ./scripts/loadtest.sh
#
# Same environment as scripts/deploy.sh (TRESTAP_TOKEN / PIXEL_PLACE_TERAFORM_KEY,
# TENANT_ID / PIXEL_PLACE_TENANT_ID). Bot pixels are stored like any other
# pixel and replayed by every visitor.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TOOLS="$ROOT/.tools"
[ -d "$TOOLS" ] && export PATH="$TOOLS:$PATH"
[ -f "$TOOLS/tf/dev.tfrc" ] && export TF_CLI_CONFIG_FILE="${TF_CLI_CONFIG_FILE:-$TOOLS/tf/dev.tfrc}"
export TRESTAP_TOKEN="${TRESTAP_TOKEN:-${PIXEL_PLACE_TERAFORM_KEY:-}}"
export TF_VAR_tenant_id="${TENANT_ID:-${PIXEL_PLACE_TENANT_ID:-}}"
export TF_VAR_signing_key="$ROOT/keys/pixel_auth.key"
export TF_VAR_trestap_cli="$(command -v trestap)"
export TF_CLI_ARGS="-no-color"

STAGES="${STAGES:-1000:20,10000:20,100000:30}"
CONNS="${CONNS:-125}"
PEAK="$(tr ',' '\n' <<<"$STAGES" | cut -d: -f1 | sort -n | tail -1)"
PER_CONN=$(( (PEAK + CONNS - 1) / CONNS ))
[ "$PER_CONN" -gt 1000 ] && { echo "peak $PEAK/s needs more than 1000/s per connection: raise CONNS" >&2; exit 2; }
HEAD=$(( PEAK * 12 / 10 ))
# The websocket's installation-wide send rate is at most 100000/s (server rule).
INST=$(( HEAD > 100000 ? 100000 : HEAD ))

TF=(terraform -chdir="$ROOT/terraform")

restore() {
  echo "== restoring normal limits" >&2
  unset TF_VAR_emit_rate_per_sec TF_VAR_ws_limits
  "${TF[@]}" apply -input=false -auto-approve \
    -target=trestap_extension.websocket -target=trestap_limits.tenant >&2
}
trap restore EXIT

echo "== raising limits: tenant emit ${HEAD}/s, ${PER_CONN}/s per connection, ${CONNS} connections" >&2
export TF_VAR_emit_rate_per_sec="$HEAD"
export TF_VAR_ws_limits="{send_rate_per_sec=$(( PER_CONN * 12 / 10 + 1 )),send_burst=$(( PER_CONN * 2 + 10 )),installation_send_rate_per_sec=$INST,installation_send_burst=$INST,max_connections_per_address=$(( CONNS + 50 )),max_connections=$(( CONNS + 1000 ))}"
"${TF[@]}" apply -input=false -auto-approve \
  -target=trestap_extension.websocket -target=trestap_limits.tenant >&2

ID="$("${TF[@]}" output -raw websocket_installation_id)"
echo "== load: stages $STAGES over $CONNS connections" >&2
# VISIBLE=1: bot pixels carry tile subjects and partition keys like the
# page's, so they show on the canvas and go into the tiles (for good).
node "$ROOT/scripts/loadgen.mjs" --installation "$ID" --conns "$CONNS" --stages "$STAGES" --visible "${VISIBLE:-0}"
