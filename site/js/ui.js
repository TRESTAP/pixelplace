// Status line, name, palette, cooldown and the pixel inspector.
import { $, PALETTE, SWATCH_ORDER, BOT_NAME, load, save } from "./config.js";

// ---------- status ----------
const statusEl = $("status");
export function setStatus(text, tone = "info") {
  statusEl.textContent = text;
  statusEl.dataset.tone = tone;
}

// ---------- name ----------
const NAME_KEY = "pixelplace.name";
const nameInput = $("name");
export function cleanName(s) {
  const t = String(s).replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim().replace(BOT_NAME, "");
  return Array.from(t).slice(0, 32).join("");
}
nameInput.value = cleanName(load(NAME_KEY) ?? "") ||
  `guest-${String(crypto.getRandomValues(new Uint16Array(1))[0] % 10000).padStart(4, "0")}`;
nameInput.addEventListener("change", () => {
  nameInput.value = cleanName(nameInput.value) || nameInput.value;
  save(NAME_KEY, nameInput.value);
});
export const currentName = () => cleanName(nameInput.value) || undefined;

// ---------- palette ----------
const COLOR_KEY = "pixelplace.color";
const paletteEl = $("palette");
export let color = PALETTE.includes(load(COLOR_KEY)) ? load(COLOR_KEY) : PALETTE[5];
const swatches = new Map();
for (const idx of SWATCH_ORDER) {
  const c = PALETTE[idx];
  const b = document.createElement("button");
  b.type = "button";
  b.className = "swatch";
  b.setAttribute("role", "radio");
  b.setAttribute("aria-label", c);
  b.title = c;
  b.style.setProperty("background", c); // CSSOM, allowed by the CSP (unlike style= attributes)
  b.addEventListener("click", () => selectColor(c));
  paletteEl.append(b);
  swatches.set(c, b);
}
export function selectColor(c) {
  color = c;
  save(COLOR_KEY, c);
  for (const [sc, b] of swatches) b.setAttribute("aria-checked", String(sc === c));
}
selectColor(color);

// ---------- cooldown ----------
const cooldownEl = $("cooldown");
let readyAt = 0;
let cooldownTimer;
function tickCooldown() {
  const left = readyAt - Date.now();
  if (left <= 0) {
    cooldownEl.textContent = "";
    clearInterval(cooldownTimer);
    cooldownTimer = undefined;
    return;
  }
  cooldownEl.textContent = `wait ${(left / 1000).toFixed(1)} s`;
}
export function startCooldown(ms) {
  readyAt = Date.now() + ms;
  tickCooldown();
  cooldownTimer ??= setInterval(tickCooldown, 100);
}
export function clearCooldown() {
  readyAt = 0;
  tickCooldown();
}
export const coolingDown = () => Date.now() < readyAt;

// ---------- inspector ----------
const inspect = $("inspect");
const inspectSwatch = $("inspect-swatch");
const inspectWho = $("inspect-who");
const inspectWhere = $("inspect-where");
export const hideInspect = () => { inspect.hidden = true; };
window.addEventListener("keydown", (e) => { if (e.key === "Escape") hideInspect(); });

// Show who placed the pixel at `cell` (rgb: its colour) next to the pointer.
export function showInspect(stage, cell, rgb, who, clientX, clientY) {
  inspectSwatch.style.setProperty("background", `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`);
  if (who === undefined) {
    inspectWho.textContent = "Nobody has painted here";
    inspectWho.dataset.empty = "";
  } else if (who === "") {
    inspectWho.textContent = "Placed without a name";
    inspectWho.dataset.empty = "";
  } else {
    inspectWho.textContent = who; // text only: names are user input
    delete inspectWho.dataset.empty;
  }
  inspectWhere.textContent = `${cell.x}, ${cell.y}`;
  inspect.hidden = false;
  // Next to the pointer, kept inside the stage.
  const r0 = stage.getBoundingClientRect();
  const w = inspect.offsetWidth, h = inspect.offsetHeight;
  const left = Math.min(clientX - r0.left + 14, r0.width - w - 8);
  const top = Math.min(clientY - r0.top + 14, r0.height - h - 8);
  inspect.style.setProperty("transform", `translate(${Math.max(8, left)}px, ${Math.max(8, top)}px)`);
}
