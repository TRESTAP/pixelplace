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

let drag = null;
stage.addEventListener("pointerdown", (e) => {
  if (e.button !== 2) handlers.dismiss();
  if (e.button !== 0) return;
  stage.setPointerCapture(e.pointerId);
  drag = { sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, moved: false, alt: e.altKey };
});
stage.addEventListener("pointermove", (e) => {
  if (drag !== null) {
    const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
    if (!drag.moved && Math.hypot(dx, dy) > 4) {
      drag.moved = true;
      stage.classList.add("dragging");
    }
    if (drag.moved) {
      view.x = drag.vx + dx;
      view.y = drag.vy + dy;
      render();
    }
  }
  showCursor(cellAt(e.clientX, e.clientY));
});
stage.addEventListener("pointerup", () => {
  const d = drag;
  drag = null;
  stage.classList.remove("dragging");
  if (d !== null && !d.moved) clickAt(d.sx, d.sy, d.alt);
});
stage.addEventListener("pointerleave", () => { if (drag === null) showCursor(null); });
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
