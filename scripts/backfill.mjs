// One-off: fold real visitors' pixels from before the tiles into the tile
// objects. Reads the whole pixel log over the WebSocket, keeps the newest
// non-bot pixel per cell (authors `bot-*` are the load test), and re-sends,
// with its tile's subject and partition key, every cell whose newest real
// pixel has no tile subject yet. Cells whose newest pixel already went
// through the tiles are left alone, so nothing newer is overwritten.
//
//   node scripts/backfill.mjs --installation <uuid> [--dry-run] [--conns 4] [--rate 3.5]
//
// --rate is pixels/s in all; the websocket's default limits are 1/s per
// connection (burst 3), 50/s for the installation and 4 connections per
// address, so the default stays under them.
import { createHash, randomBytes, randomUUID } from "node:crypto";

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1]?.startsWith("--") || all[i + 1] === undefined ? "1" : all[i + 1]]);
  return acc;
}, []));
const WS = args.ws ?? "wss://pixelplace.api.tenant-events.com/v1/ws";
const INSTALLATION = args.installation;
const DRY = args["dry-run"] === "1";
const CONNS = Number(args.conns ?? 4);
const RATE = Number(args.rate ?? 3.5);
const TYPE = "tenant:pixel_event.placed";
const NAMESPACE = "2f0c6f6e-3c1b-4f4e-9d7a-6b5e2a1c8d90";
if (!INSTALLATION) { console.error("--installation is required"); process.exit(2); }

const url = new URL(WS);
url.searchParams.set("installation", INSTALLATION);
url.searchParams.set("encoding", "json");

function tileId(name) {
  const ns = Buffer.from(NAMESPACE.replace(/-/g, ""), "hex");
  const b = createHash("sha1").update(Buffer.concat([ns, Buffer.from(name)])).digest().subarray(0, 16);
  b[6] = (b[6] & 0x0f) | 0x50;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}
const tileName = (x, y) => `t-${Math.floor(x / 128)}-${Math.floor(y / 128)}`;

function connectOnce() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, ["trestap.v1", `trestap.bearer.guest.${randomBytes(32).toString("hex")}`]);
    ws.onmessage = (m) => { if (JSON.parse(m.data).type === "hello") resolve(ws); };
    ws.onclose = (e) => reject(new Error(`closed ${e.code}`));
  });
}

// Connects are limited per address (and a just-closed connection may still
// count): retry a refused one a few times.
async function connect() {
  for (let attempt = 1; ; attempt++) {
    try { return await connectOnce(); } catch (e) {
      if (attempt >= 8) throw e;
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
}

// ---------- 1. read the log ----------
async function readLog() {
  const ws = await connect();
  const events = [];
  return new Promise((resolve) => {
    let idle;
    const done = () => { ws.close(); resolve(events); };
    ws.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (d.type !== "events") return;
      for (const e of d.events) events.push(e.event);
      ws.send(JSON.stringify({ type: "ack", seqs: d.events.map((e) => e.seq) }));
      clearTimeout(idle);
      idle = setTimeout(done, 8000);
      if (events.length % 100000 < d.events.length) console.error(`read ${events.length}`);
    };
    ws.send(JSON.stringify({ type: "subscribe", id: 1, event_types: [TYPE], start: "earliest" }));
    idle = setTimeout(done, 15000);
  });
}

const events = await readLog();
const at = (e) => Date.parse(e.occurred_at) || 0;
events.sort((a, b) => at(a) - at(b));
const newest = new Map(); // cell -> event (non-bot)
let bots = 0;
for (const e of events) {
  const p = e.payload ?? {};
  if (typeof p.author === "string" && p.author.startsWith("bot-")) { bots++; continue; }
  if (!Number.isInteger(p.x) || !Number.isInteger(p.y)) continue;
  newest.set(`${p.x},${p.y}`, e);
}
const todo = [...newest.values()].filter((e) => !e.subject);
console.log(JSON.stringify({ events: events.length, bot_pixels: bots, real_cells: newest.size,
  already_in_tiles: newest.size - todo.length, to_backfill: todo.length }));
if (DRY || todo.length === 0) process.exit(0);

// ---------- 2. re-send with tile subjects ----------
const conns = [];
for (let i = 0; i < CONNS; i++) { conns.push(await connect()); await new Promise((r) => setTimeout(r, 300)); }
let ok = 0, failed = 0, inflight = 0, next = 1;
for (const c of conns) {
  c.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.type === "stored") { ok += d.events.length; inflight--; }
    else if (d.type === "error") { failed++; inflight--; console.error("error", d.code, d.message); }
  };
}
const gap = 1000 / RATE;
for (const [i, e] of todo.entries()) {
  const p = e.payload;
  const tile = tileName(p.x, p.y);
  const payload = { x: p.x, y: p.y, color: p.color };
  if (typeof p.author === "string") payload.author = p.author;
  inflight++;
  conns[i % conns.length].send(JSON.stringify({ type: "send", id: next++, events: [{
    type: TYPE, partition_key: tile, subject: tileId(tile),
    idempotency_key: `backfill-${e.id}`, payload,
  }] }));
  await new Promise((r) => setTimeout(r, gap));
  if ((i + 1) % 50 === 0) console.error(`sent ${i + 1}/${todo.length} stored ${ok} failed ${failed}`);
}
const t0 = Date.now();
while (inflight > 0 && Date.now() - t0 < 15000) await new Promise((r) => setTimeout(r, 200));
for (const c of conns) c.close();
console.log(JSON.stringify({ backfilled: ok, failed }));
process.exit(failed > 0 ? 1 : 0);
