# Pixel Place

A shared 512×512 pixel canvas on [Trestap](https://trestap.com): https://pixelplace.tenant-events.com/ (4×4 tiles of 128; it was 1280×1280 until 2026-12-09, and pixels stored outside 512×512 are kept but not shown).

Every placed pixel is a `tenant:pixel_event.placed` event. The page sends it over the tenant's WebSocket transport. On connect it subscribes from the earliest stored event, so replaying the log rebuilds the canvas, then keeps receiving new pixels live.

| Path | What it is |
|---|---|
| `site/` | The static page (no build step): `index.html`, `style.css`, `app.js`, `config.json` (the websocket installation ID, written by `scripts/deploy.sh`). CSP-clean: no inline script or style. |
| `extensions/pixel_auth/` | `tenant:pixel_auth`, the WebSocket connect hook (kind `authenticator`, Rust → WASM). The browser makes up `guest.<64 hex>` (kept in localStorage); the hook lets it in as `guest-<16 hex of SHA-256>` for an hour. No API secret is ever in the site. |
| `terraform/` | Schemas and retention (forever by default), the authenticator (published with `trestap extension publish`, then installed), the `websocket` transport (`authenticator`, `echo = "all"`, send and connection limits), read/emit grants on `tenant:pixel_event.placed` only, and the tenant site plus its deployment. |
| `scripts/deploy.sh` | Build, apply in two steps (the backend first, then `site/config.json`, then the site), print outputs. |

## Setup

- `terraform` ≥ 1.11, the `trestap` CLI (https://trestap.com/#download), `cargo` with the `wasm32-wasip2` target.
- The Trestap source checked out next to this repo (`../data-stream`): the extension builds against its SDK (`crates/trestap`), and the Terraform provider isn't on a public registry yet. Build it with `../data-stream/examples/dev-provider.sh .tools/tf`. `deploy.sh` picks up `.tools/tf/dev.tfrc` by itself.
- A Terraform token of the tenant with `schemas:manage extensions:install extensions:publish grants:manage retention:manage events:read site:manage site:read`.

## Deploy

```sh
export TRESTAP_TOKEN=<terraform token> TENANT_ID=<tenant uuid>
./scripts/deploy.sh            # AUTO_APPROVE=1 to skip the prompts
```

The first run creates `keys/pixel_auth.key` (gitignored). Back it up: every later version of `tenant:pixel_auth` must be signed with the same key. Terraform state is local (`terraform/terraform.tfstate`, gitignored).

A new authenticator version: bump `version` in `extensions/pixel_auth/trestap-extension.toml` and `Cargo.toml`, then deploy.

## Limits and abuse

- A guest sends at most 1 pixel/s (burst 3), and all guests together 50/s (burst 100). At most 4 connections per address and 1000 in all. The connect hook is capped at 100 calls/s. The page also waits 3 s between pixels.
- `author` is a display name the guest picks and is not verified. Guests can make up new tokens, so the platform's per-address limits are the real bound.
- Kill switch: set `paused = true` on `trestap_extension.websocket` and apply, or run `trestap extension pause websocket`.
