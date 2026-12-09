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
const historyButton = $("inspect-history");
const inspectNote = $("inspect-note");
export const historyList = $("history");
let anchor = null; // { stage, cell, clientX, clientY } of the open inspector
export const inspectedCell = () => anchor?.cell ?? null;
export const hideInspect = () => { inspect.hidden = true; anchor = null; };
window.addEventListener("keydown", (e) => { if (e.key === "Escape") hideInspect(); });
// The inspector is clickable: its pointer input never reaches the canvas.
for (const type of ["pointerdown", "pointerup", "contextmenu", "wheel"]) {
  inspect.addEventListener(type, (e) => e.stopPropagation());
}

// Next to the pointer, kept inside the stage.
function placeInspect() {
  if (anchor === null) return;
  const r0 = anchor.stage.getBoundingClientRect();
  const w = inspect.offsetWidth, h = inspect.offsetHeight;
  const left = Math.min(anchor.clientX - r0.left + 14, r0.width - w - 8);
  const top = Math.min(anchor.clientY - r0.top + 14, r0.height - h - 8);
  inspect.style.setProperty("transform", `translate(${Math.max(8, left)}px, ${Math.max(8, top)}px)`);
}

// The name to show and a note on how far to trust it. Snapshot names carry the
// sender's tag ("ada #3f9c"); #0000 marks pixels from before verification;
// live names (`verified` false) are only what was typed.
export function describeName(who, verified) {
  if (who === undefined) return { text: "Nobody has painted here", note: "", empty: true };
  const legacy = / ?#0000$/.exec(who);
  if (legacy !== null) {
    const name = who.slice(0, legacy.index);
    return { text: name === "" ? "Placed without a name" : name, note: "from before verification", empty: name === "" };
  }
  if (who === "") return { text: "Placed without a name", note: verified ? "" : "unverified", empty: true };
  return { text: who, note: verified ? "" : "unverified", empty: false };
}

// Show who placed the pixel at `cell` (rgb: its colour) next to the pointer.
export function showInspect(stage, cell, rgb, who, clientX, clientY, verified = true) {
  anchor = { stage, cell, clientX, clientY };
  inspectSwatch.style.setProperty("background", `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`);
  const d = describeName(who, verified);
  inspectWho.textContent = d.text; // text only: names are user input
  if (d.empty) inspectWho.dataset.empty = ""; else delete inspectWho.dataset.empty;
  inspectNote.textContent = d.note;
  inspectNote.hidden = d.note === "";
  inspectNote.title = d.note === "unverified"
    ? "Placed after this page loaded: the name is only what was typed. Reload to see its verified tag."
    : d.note === "" ? "" : "Placed before names were verified: the name is only what was typed.";
  inspectWhere.textContent = `${cell.x}, ${cell.y}`;
  historyList.hidden = true;
  historyList.replaceChildren();
  historyButton.disabled = false;
  historyButton.textContent = "History";
  inspect.hidden = false;
  placeInspect();
}

// The History button: `load(cell)` fetches and renders the rows into historyList.
export function onHistory(load) {
  historyButton.addEventListener("click", async () => {
    const cell = inspectedCell();
    if (cell === null) return;
    historyButton.disabled = true;
    historyButton.textContent = "Loading…";
    try {
      await load(cell);
      if (inspectedCell() !== cell) return; // closed or moved on meanwhile
      historyList.hidden = false;
      historyButton.textContent = "History";
      placeInspect();
    } catch (err) {
      historyButton.disabled = false;
      historyButton.textContent = `Retry (${err?.code ?? "error"})`;
    }
  });
}
