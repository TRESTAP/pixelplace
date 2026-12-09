// Timelapse: the canvas's whole history replayed as an animation on its own
// canvas (the live canvas keeps updating underneath). Every real pixel is
// fetched with a short subscription from the start of the log, ordered by
// time, then played with play/pause, a scrubber and a speed.
import { $, SIZE, EVENT_TYPE, REAL_PIXELS, BACKGROUND } from "./config.js";
import { pixelOf } from "./canvas.js";

const QUIET_MS = 1200; // no delivery for this long: the replay is done
const MAX_MS = 60000;

const overlay = $("timelapse");
const canvas = $("tl-canvas");
const ctx = canvas.getContext("2d", { alpha: false });
const playButton = $("tl-play");
const scrub = $("tl-scrub");
const speedSelect = $("tl-speed");
const info = $("tl-info");

let pixels = []; // [{ x, y, color, at }] in time order
let shown = 0; // how many are drawn
let playing = false;
let last = 0; // previous animation frame's time
let carry = 0; // fractional pixels owed to the next frame
let loading = null;

async function fetchAll(transport) {
  const rows = [];
  let quiet, done;
  const finished = new Promise((resolve) => { done = resolve; });
  const bump = () => { clearTimeout(quiet); quiet = setTimeout(done, QUIET_MS); };
  const sub = await transport.subscribe([EVENT_TYPE], "earliest", (ev) => {
    const px = pixelOf(ev);
    if (px !== null) rows.push(px);
    bump();
  }, undefined, REAL_PIXELS, { fallback: false });
  bump();
  const cap = setTimeout(done, MAX_MS);
  await finished;
  clearTimeout(cap);
  clearTimeout(quiet);
  if (sub !== undefined) transport.unsubscribe(sub).catch(() => {});
  rows.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));
  return rows;
}

function clear() {
  ctx.fillStyle = BACKGROUND;
  ctx.fillRect(0, 0, SIZE, SIZE);
  shown = 0;
}

function drawUpTo(n) {
  if (n < shown) clear(); // going back: redraw from the start
  for (; shown < n; shown++) {
    const p = pixels[shown];
    ctx.fillStyle = p.color;
    ctx.fillRect(p.x, p.y, 1, 1);
  }
  scrub.value = String(shown);
  const at = shown > 0 ? new Date(Date.parse(pixels[shown - 1].at)) : null;
  info.textContent = `${shown} / ${pixels.length}` +
    (at !== null && !Number.isNaN(at.getTime()) ? ` · ${at.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}` : "");
}

function setPlaying(on) {
  playing = on && pixels.length > 0;
  playButton.textContent = playing ? "Pause" : (shown >= pixels.length ? "Replay" : "Play");
  if (playing) {
    if (shown >= pixels.length) clear();
    last = performance.now();
    carry = 0;
    requestAnimationFrame(frame);
  }
}

function frame(now) {
  if (!playing || overlay.hidden) return;
  const perSecond = Number(speedSelect.value);
  carry += (now - last) / 1000 * perSecond;
  last = now;
  const step = Math.floor(carry);
  carry -= step;
  if (step > 0) drawUpTo(Math.min(pixels.length, shown + step));
  if (shown >= pixels.length) { setPlaying(false); return; }
  requestAnimationFrame(frame);
}

export function closeTimelapse() {
  overlay.hidden = true;
  setPlaying(false);
}

export async function openTimelapse(transport) {
  overlay.hidden = false;
  clear();
  pixels = [];
  scrub.max = "0";
  info.textContent = "Loading the history…";
  playButton.disabled = true;
  try {
    loading ??= fetchAll(transport);
    pixels = await loading;
  } catch (err) {
    info.textContent = `Could not load the history (${err?.code ?? "error"}).`;
    return;
  } finally {
    loading = null;
    playButton.disabled = false;
  }
  if (overlay.hidden) return; // closed while loading
  scrub.max = String(pixels.length);
  drawUpTo(0);
  if (pixels.length === 0) { info.textContent = "Nothing has been painted yet."; return; }
  setPlaying(true);
}

export function initTimelapse(getTransport) {
  $("timelapse-open").addEventListener("click", () => {
    const t = getTransport();
    if (t !== null) openTimelapse(t);
  });
  $("tl-close").addEventListener("click", closeTimelapse);
  playButton.addEventListener("click", () => setPlaying(!playing));
  scrub.addEventListener("input", () => { setPlaying(false); drawUpTo(Number(scrub.value)); });
  window.addEventListener("keydown", (e) => {
    if (overlay.hidden) return;
    if (e.key === "Escape") closeTimelapse();
    if (e.key === " ") { e.preventDefault(); setPlaying(!playing); }
  });
}
