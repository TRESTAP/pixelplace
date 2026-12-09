// Shareable links: the URL hash holds the view (#x,y,zoom: the canvas cell
// at the centre and the zoom), kept current as you pan and zoom, and read on
// load and on hash changes. "Copy link" copies it.
import { $, SIZE, MIN_ZOOM, MAX_ZOOM } from "./config.js";
import { view, centreOn, centreCell, handlers } from "./view.js";
import { setStatus } from "./ui.js";

const HASH = /^#(\d{1,4}),(\d{1,4})(?:,(\d{1,3}(?:\.\d{1,2})?))?$/;

// The view a hash asks for, or null.
export function parseHash(hash) {
  const m = HASH.exec(hash);
  if (m === null) return null;
  const x = Number(m[1]), y = Number(m[2]);
  if (x >= SIZE || y >= SIZE) return null;
  const zoom = m[3] === undefined ? 8 : Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number(m[3])));
  return { x, y, zoom };
}

const hashOfView = () => {
  const c = centreCell();
  return `#${c.x},${c.y},${Math.round(view.scale * 100) / 100}`;
};

let writing = false;
let timer;
function writeSoon() {
  clearTimeout(timer);
  timer = setTimeout(() => {
    const h = hashOfView();
    if (h === location.hash) return;
    writing = true;
    history.replaceState(null, "", h); // no history entry per pan step
    writing = false;
  }, 300);
}

// Apply the URL's view, if it has one; true when it did.
export function applyHash() {
  const v = parseHash(location.hash);
  if (v === null) return false;
  centreOn(v.x, v.y, v.zoom);
  return true;
}

export function initLinks() {
  applyHash();
  handlers.changed = writeSoon;
  window.addEventListener("hashchange", () => { if (!writing) applyHash(); });
  const button = $("copy-link");
  button.addEventListener("click", async () => {
    clearTimeout(timer);
    history.replaceState(null, "", hashOfView());
    try {
      await navigator.clipboard.writeText(location.href);
      button.textContent = "Copied";
    } catch {
      setStatus(location.href); // no clipboard access: show it to copy by hand
      button.textContent = "Link shown above";
    }
    setTimeout(() => { button.textContent = "Copy link"; }, 1600);
  });
}
