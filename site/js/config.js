// Pixel Place: constants and small helpers shared by the page's modules.

// 512 x 512 (4 x 4 partitions of 128). Pixels stored outside it (from when the
// canvas was 1280 x 1280) are not shown.
export const SIZE = 512;
// Partition key of a pixel: its 128 x 128 tile, so one cell's pixels are in
// one log partition and stay in order.
export const TILE = 128;
// Below this zoom one click cannot hit one pixel: a click zooms in instead.
export const PLACE_SCALE = 4;
export const CLICK_ZOOM = 8;
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 64;
export const COOLDOWN_MS = 3000;

export const EVENT_TYPE = "tenant:pixel_event.placed";
export const PIXEL_TOPIC = "tenant:pixel_event";
export const SNAPSHOT_TYPE = "tenant:canvas_snapshot";
// The whole-canvas snapshot object, UUIDv5 of "canvas" in the Pixel Place
// namespace (extensions/pixel_common canvas_id). Every pixel names it as
// subject, so tenant:canvas_painter applies it there.
export const CANVAS_ID = "faa42cd3-0631-5dc9-8c2c-56700a459553";
// Snapshot first (get_objects + start from its positions). Off until the
// platform serves get_objects (DataStream card); without it the page plays
// live first and the whole history behind it.
export const SNAPSHOT_START = false;
// Pixels with a subject: real players' (the first load test's bots had none).
export const REAL_PIXELS = { all: [{ field: "subject", op: "exists" }] };

// Indices are stored in the snapshot (extensions/pixel_common): only append.
export const PALETTE = [
  "#ffffff", "#e4e4e4", "#888888", "#222222",
  "#ffa7d1", "#e50000", "#e59500", "#a06a42",
  "#e5d900", "#94e044", "#02be01", "#00d3dd",
  "#0083c7", "#0000ea", "#cf6ee4", "#820080",
  // 16..31: black, darker shades, skin tones and pastels.
  "#000000", "#515252", "#6d001a", "#be0039",
  "#ff4500", "#ffd635", "#fff8b8", "#6d482f",
  "#ffb470", "#00756f", "#00a368", "#7eed56",
  "#2450a4", "#51e9f4", "#6a5cff", "#ff99aa",
];
export const PALETTE_RGB = PALETTE.map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));
// The swatches' order on screen: ramps by hue, dark to light.
export const SWATCH_ORDER = [
  16, 3, 17, 2, 1, 0, // greys
  18, 19, 5, 20, // reds
  6, 21, 8, 22, // oranges and yellows
  23, 7, 24, // browns and skin
  25, 26, 10, 9, 27, // greens
  28, 13, 30, 12, 11, 29, // blues
  15, 14, 4, 31, // purples and pinks
];
export const BACKGROUND = "#ffffff";
export const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// `bot-` names are the load test's (hidden): a player may not take one.
export const BOT_NAME = /^bot-/i;

export const $ = (id) => document.getElementById(id);
export const tileName = (x, y) => `t-${Math.floor(x / TILE)}-${Math.floor(y / TILE)}`;
export const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

const store = (() => { try { return window.localStorage; } catch { return null; } })();
export const load = (k) => { try { return store?.getItem(k) ?? null; } catch { return null; } };
export const save = (k, v) => { try { store?.setItem(k, v); } catch { /* private mode */ } };

// The palette colour nearest to an RGB value.
export function nearestColour(r, g, b) {
  let best = 0, bestD = Infinity;
  PALETTE_RGB.forEach(([pr, pg, pb], i) => {
    const d = (pr - r) ** 2 + (pg - g) ** 2 + (pb - b) ** 2;
    if (d < bestD) { bestD = d; best = i; }
  });
  return PALETTE[best];
}
