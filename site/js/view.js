// Pan and zoom of the canvas, the hover cursor, and pointer input. Callers
// hook in with handlers: place a pixel, inspect one, view changed.
import { $, SIZE, PLACE_SCALE, CLICK_ZOOM, MIN_ZOOM, MAX_ZOOM } from "./config.js";
import { board } from "./canvas.js";

export const stage = $("stage");
const cursor = $("cursor");
const coordsEl = $("coords");

export const view = { scale: 4, x: 0, y: 0 };
export const handlers = {
  place: (_cell) => {},
  inspect: (_cell, _clientX, _clientY) => {},
  // Eyedropper: true when the click picked a colour instead (alt: Alt held).
  pick: (_cell, _alt) => false,
  dismiss: () => {},
  changed: () => {},
};

export function fit() {
  const r = stage.getBoundingClientRect();
  const s = Math.min(r.width, r.height) * 0.95 / SIZE;
  view.scale = s >= 1 ? Math.floor(s) : s;
  view.x = Math.round((r.width - SIZE * view.scale) / 2);
  view.y = Math.round((r.height - SIZE * view.scale) / 2);
  render();
}

// The cell at the view's centre as of the last render (kept across resizes).
let lastCentre = null;

export function render() {
  board.style.setProperty("transform", `translate(${view.x}px, ${view.y}px) scale(${view.scale})`);
  lastCentre = centreCell();
  handlers.changed();
}

// Centre the view on canvas cell (x, y) at `scale`.
export function centreOn(x, y, scale) {
  const r = stage.getBoundingClientRect();
  view.scale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, scale));
  view.x = Math.round(r.width / 2 - (x + 0.5) * view.scale);
  view.y = Math.round(r.height / 2 - (y + 0.5) * view.scale);
  render();
}

// The canvas cell at the view's centre.
export function centreCell() {
  const r = stage.getBoundingClientRect();
  return {
    x: Math.min(SIZE - 1, Math.max(0, Math.floor((r.width / 2 - view.x) / view.scale))),
    y: Math.min(SIZE - 1, Math.max(0, Math.floor((r.height / 2 - view.y) / view.scale))),
  };
}

export function cellAt(clientX, clientY) {
  const r = stage.getBoundingClientRect();
  const x = Math.floor((clientX - r.left - view.x) / view.scale);
  const y = Math.floor((clientY - r.top - view.y) / view.scale);
  return x >= 0 && y >= 0 && x < SIZE && y < SIZE ? { x, y } : null;
}

export function showCursor(cell) {
  if (cell === null) {
    cursor.hidden = true;
    coordsEl.textContent = "–, –";
    return;
  }
  cursor.hidden = view.scale < PLACE_SCALE;
  cursor.style.setProperty("width", `${view.scale}px`);
  cursor.style.setProperty("height", `${view.scale}px`);
  cursor.style.setProperty("transform",
    `translate(${view.x + cell.x * view.scale}px, ${view.y + cell.y * view.scale}px)`);
  coordsEl.textContent = `${cell.x}, ${cell.y}`;
}

export function zoomAt(clientX, clientY, next) {
  const r = stage.getBoundingClientRect();
  const mx = clientX - r.left, my = clientY - r.top;
  next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
  const k = next / view.scale;
  view.x = mx - (mx - view.x) * k;
  view.y = my - (my - view.y) * k;
  view.scale = next;
  render();
  showCursor(cellAt(clientX, clientY));
}

// A click: below PLACE_SCALE it zooms in, else it places.
export function clickAt(clientX, clientY, alt = false) {
  const picked = cellAt(clientX, clientY);
  if (picked !== null && handlers.pick(picked, alt)) return;
  if (view.scale < PLACE_SCALE) {
    zoomAt(clientX, clientY, CLICK_ZOOM);
    return;
  }
  const cell = cellAt(clientX, clientY);
  if (cell !== null) handlers.place(cell);
}

stage.addEventListener("wheel", (e) => {
  e.preventDefault();
  handlers.dismiss();
  zoomAt(e.clientX, e.clientY, view.scale * (e.deltaY < 0 ? 1.25 : 0.8));
}, { passive: false });

// Pointer gestures, mouse and touch alike:
// - one pointer: drag pans; a tap/click zooms in (below PLACE_SCALE) or places;
//   on touch, holding still for LONG_PRESS_MS inspects (the right-click);
// - two pointers (touch): pinch zooms and the midpoint pans.
const LONG_PRESS_MS = 500;
const pointers = new Map(); // pointerId -> { x, y }
let drag = null;
let pinch = null;
let longPress;

function startDrag(x, y, e, done = false) {
  drag = {
    sx: x, sy: y, vx: view.x, vy: view.y, moved: done, done,
    alt: e.altKey, touch: e.pointerType === "touch",
  };
}

function startPinch() {
  const [a, b] = [...pointers.values()];
  pinch = {
    d0: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
    mid0: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
    s0: view.scale, vx: view.x, vy: view.y,
  };
}

stage.addEventListener("pointerdown", (e) => {
  if (e.button !== 2) handlers.dismiss();
  if (e.button !== 0) return;
  stage.setPointerCapture(e.pointerId);
  pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  clearTimeout(longPress);
  if (pointers.size === 1) {
    startDrag(e.clientX, e.clientY, e);
    if (drag.touch) {
      longPress = setTimeout(() => {
        if (drag === null || drag.moved || drag.done) return;
        drag.done = true; // the press inspects; lifting the finger does not place
        const cell = cellAt(drag.sx, drag.sy);
        if (cell !== null) handlers.inspect(cell, drag.sx, drag.sy);
      }, LONG_PRESS_MS);
    }
  } else if (pointers.size === 2) {
    if (drag !== null) drag.done = true; // a second finger: no tap
    startPinch();
  }
});
stage.addEventListener("pointermove", (e) => {
  const p = pointers.get(e.pointerId);
  if (p !== undefined) { p.x = e.clientX; p.y = e.clientY; }
  if (pinch !== null && pointers.size >= 2) {
    const [a, b] = [...pointers.values()];
    const r = stage.getBoundingClientRect();
    const d = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const scale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, pinch.s0 * d / pinch.d0));
    // Keep the canvas point that was under the first midpoint under the new one.
    const cx = (pinch.mid0.x - r.left - pinch.vx) / pinch.s0;
    const cy = (pinch.mid0.y - r.top - pinch.vy) / pinch.s0;
    view.scale = scale;
    view.x = mid.x - r.left - cx * scale;
    view.y = mid.y - r.top - cy * scale;
    render();
    return;
  }
  if (drag !== null && p !== undefined) {
    const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) > (drag.touch ? 10 : 4)) {
      drag.moved = true;
      clearTimeout(longPress);
      stage.classList.add("dragging");
    }
    if (drag.moved) {
      view.x = drag.vx + dx;
      view.y = drag.vy + dy;
      render();
    }
  }
  if (e.pointerType !== "touch") showCursor(cellAt(e.clientX, e.clientY));
});
function pointerEnd(e) {
  if (!pointers.delete(e.pointerId)) return;
  if (pinch !== null) {
    if (pointers.size < 2) pinch = null;
    if (pointers.size === 1) {
      // One finger left: it keeps panning from where it is, no tap.
      const [rest] = [...pointers.values()];
      startDrag(rest.x, rest.y, e, true);
    }
    if (pointers.size > 0) return;
  }
  if (pointers.size > 0) return;
  clearTimeout(longPress);
  const d = drag;
  drag = null;
  stage.classList.remove("dragging");
  if (e.type === "pointerup" && d !== null && !d.moved && !d.done) clickAt(d.sx, d.sy, d.alt);
}
stage.addEventListener("pointerup", pointerEnd);
stage.addEventListener("pointercancel", pointerEnd);
stage.addEventListener("pointerleave", (e) => { if (drag === null && e.pointerType !== "touch") showCursor(null); });
stage.addEventListener("contextmenu", (e) => {
  e.preventDefault();
  const cell = cellAt(e.clientX, e.clientY);
  if (cell === null) handlers.dismiss();
  else handlers.inspect(cell, e.clientX, e.clientY);
});
// A resize (a phone's address bar, rotating, a window drag) keeps the cell at
// the centre and the zoom, instead of fitting the canvas again.
window.addEventListener("resize", () => {
  handlers.dismiss();
  if (lastCentre === null) fit();
  else centreOn(lastCentre.x, lastCentre.y, view.scale);
});
