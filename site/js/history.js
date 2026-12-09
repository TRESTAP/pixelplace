// Pixel history: every placement on one cell, newest first. A short
// subscription from the start of the log, filtered on the server to that
// cell; it ends once the replay goes quiet, then unsubscribes.
import { EVENT_TYPE, PALETTE } from "./config.js";
import { pixelOf } from "./canvas.js";

const QUIET_MS = 900; // no delivery for this long: the replay is done
const MAX_MS = 12000;
const MAX_ROWS = 100;

// Resolves with [{ color, author, at }] (oldest first).
export async function cellHistory(transport, x, y) {
  const rows = [];
  let quiet, done;
  const finished = new Promise((resolve) => { done = resolve; });
  const bump = () => { clearTimeout(quiet); quiet = setTimeout(done, QUIET_MS); };
  const filter = {
    all: [
      { field: "subject", op: "exists" },
      { field: "payload.x", op: "eq", value: x },
      { field: "payload.y", op: "eq", value: y },
    ],
  };
  const sub = await transport.subscribe([EVENT_TYPE], "earliest", (ev) => {
    const px = pixelOf(ev);
    if (px !== null && px.x === x && px.y === y) rows.push({ color: px.color, author: px.author, at: px.at });
    bump();
  }, undefined, filter, { fallback: false });
  bump();
  const cap = setTimeout(done, MAX_MS);
  await finished;
  clearTimeout(cap);
  clearTimeout(quiet);
  if (sub !== undefined) transport.unsubscribe(sub).catch(() => {});
  rows.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0));
  return rows;
}

const when = (at) => {
  const t = Date.parse(at);
  return Number.isNaN(t) ? "" : new Date(t).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
};

// Fill `list` (an <ol>) with the rows, newest first; text only (names are user input).
export function renderHistory(list, rows) {
  list.replaceChildren();
  if (rows.length === 0) {
    const li = document.createElement("li");
    li.className = "history-empty";
    li.textContent = "No placements here yet";
    list.append(li);
    return;
  }
  for (const r of rows.slice(-MAX_ROWS).reverse()) {
    const li = document.createElement("li");
    const sw = document.createElement("span");
    sw.className = "history-swatch";
    sw.style.setProperty("background", PALETTE.includes(r.color) ? r.color : r.color.toLowerCase());
    const who = document.createElement("span");
    who.className = "history-who";
    who.textContent = r.author === "" ? "no name" : r.author;
    if (r.author === "") who.dataset.empty = "";
    const t = document.createElement("time");
    t.className = "history-when";
    t.dateTime = r.at ?? "";
    t.textContent = when(r.at);
    li.append(sw, who, t);
    list.append(li);
  }
  if (rows.length > MAX_ROWS) {
    const li = document.createElement("li");
    li.className = "history-empty";
    li.textContent = `… and ${rows.length - MAX_ROWS} earlier`;
    list.append(li);
  }
}
