// The canvas: what is shown, who placed it, and which log offset each cell
// shows; applying pixels and the compressed snapshot.
import {
  $, SIZE, BACKGROUND, HEX_COLOR, BOT_NAME, PALETTE_RGB, SNAPSHOT_TYPE, CANVAS_ID,
} from "./config.js";

export const board = $("board");
export const ctx = board.getContext("2d", { alpha: false, willReadFrequently: true });
ctx.fillStyle = BACKGROUND;
ctx.fillRect(0, 0, SIZE, SIZE);

// Per pixel, the time of the pixel shown, for pixels without a log position
// (live and history subscriptions arrive in any order: the newest wins).
const shownAt = new Float64Array(SIZE * SIZE);
// Per pixel, the name of whoever placed the pixel shown ("" for none).
export const authorOf = new Map();
// Cells whose name came from a live event: the typed name only (guests never
// receive sender identities), so not verified. Snapshot names carry the
// sender's tag ("ada #3f9c", set by tenant:canvas_painter) and are verified.
export const unverified = new Set();
// Per pixel, the log offset + 1 of the pixel shown (0: none), from the
// snapshot and each delivered event's `position`. A cell's pixels are all in
// one partition (partition key = tile), so this orders them exactly.
const cellOffset = new Uint32Array(SIZE * SIZE);

// Listeners for every pixel shown (activity feed and the like).
const listeners = [];
export const onPixel = (fn) => listeners.push(fn);

export function paint(x, y, color) {
  ctx.fillStyle = color;
  ctx.fillRect(x, y, 1, 1);
}

export function colourAt(x, y) {
  const [r, g, b] = ctx.getImageData(x, y, 1, 1).data;
  return [r, g, b];
}

// A placed-pixel event's payload, checked; null if it is not one to show.
export function pixelOf(ev) {
  if (ev === null || typeof ev !== "object") return null;
  const p = ev.payload;
  if (p === null || typeof p !== "object") return null;
  const x = Number(p.x), y = Number(p.y);
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= SIZE || y >= SIZE) return null;
  if (typeof p.color !== "string" || !HEX_COLOR.test(p.color)) return null;
  if (typeof p.author === "string" && BOT_NAME.test(p.author)) return null; // load-test bot
  return { x, y, color: p.color, author: typeof p.author === "string" ? p.author : "", at: ev.occurred_at };
}

export function applyEvent(ev, position) {
  const px = pixelOf(ev);
  if (px === null) return;
  const i = px.y * SIZE + px.x;
  if (typeof position?.offset === "number") {
    const stored = position.offset + 1;
    if (stored <= cellOffset[i]) return;
    cellOffset[i] = stored;
  } else {
    const at = Date.parse(px.at) || 0;
    if (at < shownAt[i]) return;
    shownAt[i] = at;
  }
  authorOf.set(i, px.author);
  unverified.add(i);
  paint(px.x, px.y, px.color);
  for (const fn of listeners) { try { fn(px); } catch { /* a listener never blocks the canvas */ } }
}

async function inflate(b64) {
  const z = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  const stream = new Blob([z]).stream().pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

// Fetch and draw the snapshot; returns its positions, or null when there is none.
export async function loadSnapshot(transport) {
  const r = await transport.request({ type: "get_objects", object_type: SNAPSHOT_TYPE, ids: [CANVAS_ID] });
  const v = r.objects?.[0]?.value;
  if (v === undefined) return null;
  const cells = SIZE * SIZE;
  if (typeof v.pixels === "string") {
    const px = await inflate(v.pixels);
    if (px.length === cells) {
      const img = ctx.getImageData(0, 0, SIZE, SIZE);
      for (let i = 0; i < cells; i++) {
        const c = px[i];
        if (c === 0 || c > PALETTE_RGB.length) continue;
        const [r0, g0, b0] = PALETTE_RGB[c - 1];
        img.data[i * 4] = r0; img.data[i * 4 + 1] = g0; img.data[i * 4 + 2] = b0; img.data[i * 4 + 3] = 255;
      }
      ctx.putImageData(img, 0, 0);
    }
  }
  if (typeof v.offsets === "string") {
    const raw = await inflate(v.offsets);
    if (raw.length === cells * 4) cellOffset.set(new Uint32Array(raw.buffer, raw.byteOffset, cells));
  }
  if (typeof v.authors === "string") {
    const b = await inflate(v.authors);
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const names = [];
    let at = 2;
    const dec = new TextDecoder();
    for (let n = dv.getUint16(0, true); n > 0; n--) {
      const len = b[at];
      names.push(dec.decode(b.subarray(at + 1, at + 1 + len)));
      at += 1 + len;
    }
    if (b.length - at === cells * 2) {
      for (let i = 0; i < cells; i++) {
        const k = dv.getUint16(at + i * 2, true);
        if (k > 0) { authorOf.set(i, names[k - 1] ?? ""); unverified.delete(i); }
      }
    }
  }
  return v.positions ?? {};
}
