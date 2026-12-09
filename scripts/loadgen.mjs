// Pixel Place load generator: many bot identities placing pixels over the
// WebSocket transport, the same way the page does (guest tokens, `send`).
//
//   node scripts/loadgen.mjs --installation <uuid> [--ws wss://pixelplace.api.tenant-events.com/v1/ws]
//     [--conns 125] [--stages 1000:20,10000:20,100000:30] [--batch 200]
//     [--bots 100000] [--max-inflight 20] [--abort-ratio 0.5]
//
// Rates are events/s per stage (rate:seconds). Bot identities are spread
// over `--conns` connections (the platform limits connects per address, so
// one machine cannot open one connection per bot). Prints one JSON line per
// second and a summary per stage; aborts when errors exceed --abort-ratio of
// what was attempted over 5 s.
import { createHash, randomBytes, randomUUID } from "node:crypto";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1]]);
    return acc;
  }, []),
);
const WS = args.ws ?? "wss://pixelplace.api.tenant-events.com/v1/ws";
const INSTALLATION = args.installation;
const CONNS = Number(args.conns ?? 125);
const BATCH = Number(args.batch ?? 200);
const BOTS = Number(args.bots ?? 100000);
const MAX_INFLIGHT = Number(args["max-inflight"] ?? 20);
const ABORT_RATIO = Number(args["abort-ratio"] ?? 0.5);
const STAGES = (args.stages ?? "1000:20,10000:20,100000:30")
  .split(",").map((s) => s.split(":").map(Number)).map(([rate, secs]) => ({ rate, secs }));
const SIZE = 1280;
// --visible 1: send like the page (tile subject, tile partition key), so bot
// pixels show on the canvas and are painted into the tiles. Without it they
// carry neither and the page's filter hides them.
const VISIBLE = args.visible === "1";
const NAMESPACE = Buffer.from("2f0c6f6e3c1b4f4e9d7a6b5e2a1c8d90", "hex");
const tileIds = new Map();
function tileId(name) {
  let id = tileIds.get(name);
  if (id !== undefined) return id;
  const b = createHash("sha1").update(Buffer.concat([NAMESPACE, Buffer.from(name)])).digest().subarray(0, 16);
  b[6] = (b[6] & 0x0f) | 0x50;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = b.toString("hex");
  id = `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  tileIds.set(name, id);
  return id;
}
const PALETTE = ["#ffffff", "#e4e4e4", "#888888", "#222222", "#ffa7d1", "#e50000", "#e59500", "#a06a42",
  "#e5d900", "#94e044", "#02be01", "#00d3dd", "#0083c7", "#0000ea", "#cf6ee4", "#820080"];
if (!INSTALLATION) { console.error("--installation is required"); process.exit(2); }

const url = new URL(WS);
url.searchParams.set("installation", INSTALLATION);
url.searchParams.set("encoding", "json");

// ---------- stats ----------
const sec = () => ({ attempted: 0, acked: 0, rejected: 0, skipped: 0, errors: {}, lat: [] });
let cur = sec();
let stageTotals = sec();
const window5 = [];
let botSeq = 0;

function pct(a, p) {
  if (a.length === 0) return null;
  const s = [...a].sort((x, y) => x - y);
  return Math.round(s[Math.min(s.length - 1, Math.floor(p * s.length))]);
}

// ---------- connections ----------
class Conn {
  constructor(i) {
    this.i = i;
    this.ready = false;
    this.nextId = 1;
    this.pending = new Map();
    this.closed = false;
  }
  open() {
    return new Promise((resolve) => {
      const token = `guest.${randomBytes(32).toString("hex")}`;
      const ws = new WebSocket(url, ["trestap.v1", `trestap.bearer.${token}`]);
      this.ws = ws;
      let settled = false;
      const done = (ok) => { if (!settled) { settled = true; resolve(ok); } };
      ws.onmessage = (m) => {
        let msg;
        try { msg = JSON.parse(m.data); } catch { return; }
        if (!this.ready) {
          if (msg.type === "hello") { this.ready = true; done(true); }
          return;
        }
        const p = this.pending.get(msg.id);
        if (p === undefined) return;
        this.pending.delete(msg.id);
        const lat = performance.now() - p.t0;
        if (msg.type === "error") {
          const code = String(msg.code);
          cur.rejected += p.n;
          cur.errors[code] = (cur.errors[code] ?? 0) + p.n;
        } else {
          let bad = 0;
          for (const e of msg.events ?? []) if (e && (e.error || e.code)) bad++;
          cur.acked += p.n - bad;
          cur.rejected += bad;
          if (bad) cur.errors.event_error = (cur.errors.event_error ?? 0) + bad;
          cur.lat.push(lat);
        }
      };
      ws.onerror = () => {};
      ws.onclose = (e) => {
        if (!this.ready && !settled) connectFails[e.code] = (connectFails[e.code] ?? 0) + 1;
        this.ready = false;
        this.closed = true;
        for (const p of this.pending.values()) {
          cur.rejected += p.n;
          cur.errors.closed = (cur.errors.closed ?? 0) + p.n;
        }
        this.pending.clear();
        done(false);
        if (!stopping) setTimeout(() => this.reopen(), 1000 + Math.random() * 2000);
        this.closeCode = e.code;
      };
    });
  }
  async reopen() {
    if (stopping) return;
    this.closed = false;
    await this.open();
  }
  send(n) {
    if (!this.ready) return false;
    if (this.pending.size >= MAX_INFLIGHT) return false;
    const events = [];
    for (let k = 0; k < n; k++) {
      const bot = botSeq++ % BOTS;
      const x = (Math.random() * SIZE) | 0, y = (Math.random() * SIZE) | 0;
      const tile = `t-${(x / 128) | 0}-${(y / 128) | 0}`;
      events.push({
        type: "tenant:pixel_event.placed",
        partition_key: VISIBLE ? tile : "canvas",
        ...(VISIBLE ? { subject: tileId(tile) } : {}),
        idempotency_key: randomUUID(),
        payload: {
          x, y,
          color: PALETTE[(Math.random() * PALETTE.length) | 0],
          author: `bot-${bot}`,
        },
      });
    }
    const id = this.nextId++;
    this.pending.set(id, { t0: performance.now(), n });
    this.ws.send(JSON.stringify({ type: "send", id, events }));
    return true;
  }
}

const connectFails = {};
let stopping = false;
const conns = Array.from({ length: CONNS }, (_, i) => new Conn(i));

async function openAll() {
  // The platform allows 5 connects/s per address (burst 20): stay under it.
  let ok = 0;
  for (const c of conns) {
    for (let attempt = 0; attempt < 5; attempt++) {
      if (await c.open()) { ok++; break; }
      await new Promise((r) => setTimeout(r, 1500));
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  return ok;
}

// ---------- driver ----------
function log(o) { console.log(JSON.stringify(o)); }

async function runStage(stage, idx) {
  stageTotals = sec();
  const perTick = stage.rate / 10; // 100 ms ticks
  let carry = 0;
  let rr = 0;
  const t0 = Date.now();
  let lastSec = t0;
  while (Date.now() - t0 < stage.secs * 1000) {
    const tickStart = Date.now();
    carry += perTick;
    let todo = Math.floor(carry);
    carry -= todo;
    let spins = 0;
    while (todo > 0 && spins < conns.length) {
      const c = conns[rr++ % conns.length];
      const n = Math.min(BATCH, todo);
      if (c.send(n)) { cur.attempted += n; todo -= n; spins = 0; } else spins++;
    }
    if (todo > 0) cur.skipped += todo;

    if (Date.now() - lastSec >= 1000) {
      lastSec = Date.now();
      const ready = conns.filter((c) => c.ready).length;
      const inflight = conns.reduce((s, c) => s + c.pending.size, 0);
      log({ stage: idx + 1, target: stage.rate, t: Math.round((Date.now() - t0) / 1000), conns: ready,
        attempted: cur.attempted, acked: cur.acked, rejected: cur.rejected, skipped: cur.skipped,
        p50_ms: pct(cur.lat, 0.5), p99_ms: pct(cur.lat, 0.99), inflight, errors: cur.errors });
      for (const k of ["attempted", "acked", "rejected", "skipped"]) stageTotals[k] += cur[k];
      for (const [k, v] of Object.entries(cur.errors)) stageTotals.errors[k] = (stageTotals.errors[k] ?? 0) + v;
      stageTotals.lat.push(...cur.lat);
      window5.push({ a: cur.attempted, r: cur.rejected });
      if (window5.length > 5) window5.shift();
      cur = sec();
      const wa = window5.reduce((s, w) => s + w.a, 0), wr = window5.reduce((s, w) => s + w.r, 0);
      if (window5.length === 5 && wa > 0 && wr / wa > ABORT_RATIO) return "abort";
      if (ready === 0) return "abort";
    }
    const wait = 100 - (Date.now() - tickStart);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  }
  return "ok";
}

const opened = await openAll();
log({ phase: "connected", conns: opened, of: CONNS, connect_failures_by_close_code: connectFails });
if (opened === 0) process.exit(1);

const summary = [];
for (const [i, st] of STAGES.entries()) {
  const r = await runStage(st, i);
  const s = stageTotals;
  summary.push({ stage: i + 1, target_per_sec: st.rate, secs: st.secs,
    acked_per_sec: Math.round(s.acked / st.secs), attempted: s.attempted, acked: s.acked,
    rejected: s.rejected, skipped: s.skipped, p50_ms: pct(s.lat, 0.5), p99_ms: pct(s.lat, 0.99),
    errors: s.errors, result: r });
  log({ phase: "stage_done", ...summary.at(-1) });
  if (r === "abort") break;
}
stopping = true;
// Let in-flight replies land, then close.
await new Promise((r) => setTimeout(r, 3000));
for (const c of conns) try { c.ws?.close(1000, "load test done"); } catch {}
log({ phase: "summary", stages: summary, total_acked: summary.reduce((s, x) => s + x.acked, 0) });
process.exit(0);
