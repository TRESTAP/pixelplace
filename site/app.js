// Pixel Place: a shared 512x512 canvas on Trestap.
//
// Each placed pixel is a `tenant:pixel_event.placed` event, sent over the
// tenant's WebSocket transport and stored in the event log forever. The page
// loads the canvas (snapshot first when SNAPSHOT_START, else live + history)
// and then watches it change live.
//
// Auth: like the trestap.com live chat, the browser makes a random guest token
// (`guest.<64 hex>`, kept in localStorage) and the WebSocket installation's
// authenticator extension (tenant:pixel_auth) accepts it. No API secret is in
// this site. The Content-Security-Policy allows no inline script: modules in js/.
import {
  SIZE, COOLDOWN_MS, EVENT_TYPE, PIXEL_TOPIC, CANVAS_ID, SNAPSHOT_START, REAL_PIXELS, UUID,
  tileName, hex, load, save,
} from "./js/config.js";
import { Transport } from "./js/net.js";
import { ctx, paint, authorOf, unverified, applyEvent, loadSnapshot, colourAt, onPixel } from "./js/canvas.js";
import { stage, fit, handlers } from "./js/view.js";
import {
  setStatus, currentName, startCooldown, clearCooldown, coolingDown, hideInspect, showInspect,
  color, onHistory, historyList,
} from "./js/ui.js";
import { initLinks } from "./js/links.js";
import { initTools, maybePick } from "./js/tools.js";
import { cellHistory, renderHistory } from "./js/history.js";
import { initTimelapse } from "./js/timelapse.js";
import { startPresence, noteActivity, initActivity } from "./js/presence.js";

// ---------- identity ----------
const TOKEN_KEY = "pixelplace.token";
function guestToken() {
  const t = load(TOKEN_KEY);
  if (t !== null && /^guest\.[0-9a-f]{64}$/.test(t)) return t;
  const fresh = `guest.${hex(crypto.getRandomValues(new Uint8Array(32)))}`;
  save(TOKEN_KEY, fresh);
  return fresh;
}

// ---------- placing ----------
let transport = null;
let live = false;

async function place(x, y) {
  if (transport === null || !live) {
    setStatus("Not connected yet.", "error");
    return;
  }
  if (coolingDown()) return;
  const author = currentName();
  const colour = color;
  const previous = ctx.getImageData(x, y, 1, 1).data;
  const i = y * SIZE + x;
  const previousAuthor = authorOf.get(i);
  paint(x, y, colour); // optimistic; the stored event repaints it
  authorOf.set(i, author ?? "");
  unverified.add(i);
  startCooldown(COOLDOWN_MS);
  try {
    await transport.send({
      type: EVENT_TYPE,
      partition_key: tileName(x, y),
      subject: CANVAS_ID,
      payload: author === undefined ? { x, y, color: colour } : { x, y, color: colour, author },
    });
  } catch (err) {
    ctx.putImageData(new ImageData(previous, 1, 1), x, y);
    if (previousAuthor === undefined) authorOf.delete(i); else authorOf.set(i, previousAuthor);
    const code = err?.code ?? "";
    if (code === "rate_limited" || code === "limit_exceeded" || code === "too_many_requests") {
      startCooldown(Math.min(300000, Math.max(1000, err.retryAfterMs ?? 10000)));
      setStatus("Slow down: too many pixels.", "error");
    } else {
      clearCooldown();
      setStatus(`Pixel not placed (${code || "error"}).`, "error");
    }
  }
}

handlers.place = (cell) => place(cell.x, cell.y);
handlers.inspect = (cell, clientX, clientY) =>
  showInspect(stage, cell, colourAt(cell.x, cell.y), authorOf.get(cell.y * SIZE + cell.x), clientX, clientY,
    !unverified.has(cell.y * SIZE + cell.x));
handlers.dismiss = hideInspect;
handlers.pick = maybePick;
onHistory(async (cell) => {
  if (transport === null || !live) throw Object.assign(new Error("offline"), { code: "offline" });
  renderHistory(historyList, await cellHistory(transport, cell.x, cell.y));
});

// ---------- loading the canvas ----------
async function subscribeCanvas() {
  if (SNAPSHOT_START) {
    setStatus("Loading canvas…");
    const positions = await loadSnapshot(transport);
    if (positions !== null) {
      const partitions = Object.entries(positions)
        .map(([p, offset]) => ({ topic: PIXEL_TOPIC, partition: Number(p), offset: Number(offset) }));
      // A partition the snapshot has not seen yet starts from its beginning.
      await transport.subscribe([EVENT_TYPE], { positions: { default: "earliest", partitions } },
        applyEvent, undefined, REAL_PIXELS);
      return;
    }
  }
  // Live first: a subscription delivers each partition in order, so new
  // pixels on the history subscription would wait behind the whole replay.
  // `latest` shows them at once; `earliest` fills in behind (applyEvent keeps
  // the newest pixel per cell).
  await transport.subscribe([EVENT_TYPE], "latest", applyEvent, undefined, REAL_PIXELS);
  await transport.subscribe([EVENT_TYPE], "earliest", applyEvent, undefined, REAL_PIXELS);
}

// ---------- boot ----------
async function boot() {
  fit();
  initLinks(); // a #x,y,zoom link overrides the fitted view
  initTools();
  initTimelapse(() => (live ? transport : null));
  initActivity();
  onPixel(noteActivity);
  let site, cfg;
  try {
    [site, cfg] = await Promise.all([
      fetch("/_trestap/site.json", { cache: "no-cache" }).then((r) => r.json()),
      fetch("config.json", { cache: "no-cache" }).then((r) => r.json()),
    ]);
  } catch {
    setStatus("Pixel Place is unavailable right now.", "error");
    return;
  }
  if (typeof site?.ws_url !== "string" || !UUID.test(String(cfg?.installation ?? ""))) {
    setStatus("Pixel Place is not configured.", "error");
    return;
  }
  const url = new URL(site.ws_url);
  url.searchParams.set("installation", cfg.installation);
  url.searchParams.set("encoding", "json");

  transport = new Transport(url.toString(), guestToken());
  transport.onopen = async () => {
    setStatus("Loading canvas…");
    try {
      await subscribeCanvas();
      // Presence never blocks the canvas: a failure only hides the count.
      startPresence(transport, currentName).catch(() => {});
      live = true;
      setStatus("Live. Pixels are public.", "ok");
    } catch (err) {
      setStatus(`Could not load the canvas (${err?.code ?? "error"}).`, "error");
    }
  };
  transport.onclose = (e) => {
    live = false;
    setStatus(e.code === 4001 || e.code === 4003
      ? "Access refused. Retrying…"
      : "Connection lost. Reconnecting…", "error");
  };
  transport.open();
}

boot();
