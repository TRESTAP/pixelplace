// One-off: fold real players' pixels from before the whole-canvas snapshot
// into it. Reads the pixel log, keeps the newest non-bot pixel per cell on the
// 512 x 512 canvas, and re-sends (subject = the canvas, partition key = the
// tile) every cell whose newest pixel does not already name the canvas.
//
// The re-sent pixels come from a guest token whose identity tag is #0000, so
// the page can show them as "from before verification" instead of a tag that
// would wrongly look like the original sender's.
//
//   node scripts/canvas_backfill.mjs --installation <uuid> [--dry-run] [--conns 3] [--rate 2.5]
import { createHash, randomBytes, randomUUID } from "node:crypto";

const args = Object.fromEntries(process.argv.slice(2).reduce((acc, a, i, all) => {
  if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1]?.startsWith("--") || all[i + 1] === undefined ? "1" : all[i + 1]]);
  return acc;
}, []));
const INSTALLATION = args.installation;
const DRY = args["dry-run"] === "1";
const CONNS = Number(args.conns ?? 3);
const RATE = Number(args.rate ?? 2.5);
const TYPE = "tenant:pixel_event.placed";
const CANVAS_ID = "faa42cd3-0631-5dc9-8c2c-56700a459553";
const SIZE = 512;
if (!INSTALLATION) { console.error("--installation is required"); process.exit(2); }
const url = new URL("wss://pixelplace.api.tenant-events.com/v1/ws");
url.searchParams.set("installation", INSTALLATION);
url.searchParams.set("encoding", "json");

// A guest token whose identity (guest-<first 16 hex of SHA-256(token)>) starts with 0000.
function migrationToken() {
  for (;;) {
    const t = `guest.${randomBytes(32).toString("hex")}`;
    if (createHash("sha256").update(t).digest("hex").startsWith("0000")) return t;
  }
}

function connectOnce(token) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, ["trestap.v1", `trestap.bearer.${token}`]);
    ws.onmessage = (m) => {
      const d = JSON.parse(m.data);
      if (d.type === "hello") { ws.identity = d.identity; resolve(ws); }
    };
    ws.onclose = (e) => reject(new Error(`closed ${e.code}`));
  });
}
async function connect(token) {
  for (let attempt = 1; ; attempt++) {
    try { return await connectOnce(token); } catch (e) {
      if (attempt >= 8) throw e;
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
}

async function readLog() {
  const ws = await connect(`guest.${randomBytes(32).toString("hex")}`);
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
      idle = setTimeout(done, 5000);
    };
    ws.send(JSON.stringify({ type: "subscribe", id: 1, event_types: [TYPE], start: "earliest" }));
    idle = setTimeout(done, 10000);
  });
}

const events = await readLog();
events.sort((a, b) => (Date.parse(a.occurred_at) || 0) - (Date.parse(b.occurred_at) || 0));
const newest = new Map();
for (const e of events) {
  const p = e.payload ?? {};
  if (typeof p.author === "string" && p.author.startsWith("bot-")) continue;
  if (!Number.isInteger(p.x) || !Number.isInteger(p.y) || p.x >= SIZE || p.y >= SIZE) continue;
  newest.set(`${p.x},${p.y}`, e);
}
const todo = [...newest.values()].filter((e) => e.subject !== CANVAS_ID);
console.log(JSON.stringify({ events: events.length, cells: newest.size, already_in_snapshot: newest.size - todo.length, to_backfill: todo.length }));
if (DRY || todo.length === 0) process.exit(0);

const token = migrationToken();
const conns = [];
for (let i = 0; i < CONNS; i++) { conns.push(await connect(token)); await new Promise((r) => setTimeout(r, 300)); }
console.log("sending as", conns[0].identity);
let ok = 0, failed = 0, inflight = 0;
for (const c of conns) {
  c.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.type === "stored") { ok += d.events.length; inflight--; }
    else if (d.type === "error") { failed++; inflight--; console.error("error", d.code, d.message); }
  };
}
for (const [i, e] of todo.entries()) {
  const p = e.payload;
  const tile = `t-${Math.floor(p.x / 128)}-${Math.floor(p.y / 128)}`;
  const payload = { x: p.x, y: p.y, color: p.color };
  if (typeof p.author === "string" && p.author !== "") payload.author = p.author;
  inflight++;
  conns[i % conns.length].send(JSON.stringify({ type: "send", id: i + 1, events: [{
    type: TYPE, partition_key: tile, subject: CANVAS_ID, idempotency_key: `canvas-backfill-${e.id}`, payload,
  }] }));
  await new Promise((r) => setTimeout(r, 1000 / RATE));
}
const t0 = Date.now();
while (inflight > 0 && Date.now() - t0 < 15000) await new Promise((r) => setTimeout(r, 200));
for (const c of conns) c.close();
console.log(JSON.stringify({ backfilled: ok, failed }));
process.exit(failed > 0 ? 1 : 0);
