// Online count and activity feed.
// - Presence: this tab sends `tenant:presence_event.seen` (a random session ID
//   and its name) when it connects and once a minute, and counts the distinct
//   sessions heard in the last WINDOW_MS: "N drawing now".
// - Activity: the last placements seen live (not the history replay).
import { $, PALETTE } from "./config.js";

const PRESENCE_TYPE = "tenant:presence_event.seen";
const HEARTBEAT_MS = 60000;
const WINDOW_MS = 150000;
const ACTIVITY_MAX = 20;
const FRESH_MS = 5 * 60000; // older placements are history, not activity

const session = crypto.randomUUID();
const seen = new Map(); // session -> last heard (ms)
const onlineEl = $("online");
const feedButton = $("activity-toggle");
const feed = $("activity");
const feedList = $("activity-list");

function renderOnline() {
  const now = Date.now();
  for (const [s, t] of seen) if (now - t > WINDOW_MS) seen.delete(s);
  const n = Math.max(1, seen.size); // at least this tab
  onlineEl.textContent = `● ${n} drawing now`;
  onlineEl.hidden = false;
}

function heard(ev) {
  const s = ev?.payload?.session;
  if (typeof s !== "string" || s.length === 0) return;
  const t = Date.parse(ev.occurred_at);
  seen.set(s, Number.isNaN(t) ? Date.now() : Math.min(Date.now(), t));
  renderOnline();
}

let heartbeat;
// After each (re)connect: hear the last minutes, then announce this tab.
export async function startPresence(transport, name) {
  seen.set(session, Date.now());
  renderOnline();
  await transport.subscribe([PRESENCE_TYPE], { since_secs: Math.ceil(WINDOW_MS / 1000) }, heard,
    undefined, undefined, { fallback: false });
  const beat = () => {
    const n = name();
    transport.send({
      type: PRESENCE_TYPE,
      partition_key: session,
      payload: n === undefined ? { session } : { session, name: n },
    }).catch(() => { /* a missed heartbeat only lowers the count a little */ });
  };
  beat();
  clearInterval(heartbeat);
  heartbeat = setInterval(beat, HEARTBEAT_MS);
}
setInterval(renderOnline, 10000);

// ---------- activity ----------
const ago = (t) => {
  const s = Math.max(0, Math.round((Date.now() - t) / 1000));
  return s < 60 ? `${s}s ago` : `${Math.round(s / 60)}m ago`;
};
const entries = [];

function renderFeed() {
  feedList.replaceChildren();
  if (entries.length === 0) {
    const li = document.createElement("li");
    li.className = "history-empty";
    li.textContent = "No placements yet";
    feedList.append(li);
    return;
  }
  for (const e of entries) {
    const li = document.createElement("li");
    const sw = document.createElement("span");
    sw.className = "history-swatch";
    sw.style.setProperty("background", PALETTE.includes(e.color) ? e.color : e.color.toLowerCase());
    const who = document.createElement("span");
    who.className = "history-who";
    who.textContent = e.author === "" ? "no name" : e.author; // text only: names are user input
    if (e.author === "") who.dataset.empty = "";
    const where = document.createElement("a");
    where.className = "activity-where";
    where.href = `#${e.x},${e.y},12`;
    where.textContent = `${e.x}, ${e.y}`;
    const when = document.createElement("span");
    when.className = "history-when";
    when.textContent = ago(e.t);
    li.append(sw, who, where, when);
    feedList.append(li);
  }
}

// A pixel shown on the canvas (from canvas.onPixel).
export function noteActivity(px) {
  const t = Date.parse(px.at);
  if (Number.isNaN(t) || Date.now() - t > FRESH_MS) return;
  entries.unshift({ ...px, t });
  entries.length = Math.min(entries.length, ACTIVITY_MAX);
  if (!feed.hidden) renderFeed();
}

export function initActivity() {
  feedButton.addEventListener("click", () => {
    feed.hidden = !feed.hidden;
    feedButton.setAttribute("aria-pressed", String(!feed.hidden));
    if (!feed.hidden) renderFeed();
  });
  setInterval(() => { if (!feed.hidden) renderFeed(); }, 10000);
}
