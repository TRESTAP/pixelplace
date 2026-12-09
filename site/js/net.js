// WebSocket transport (protocol trestap.v1, JSON encoding): requests with
// numeric IDs, subscriptions with acks, reconnects with backoff.

export class Transport {
  constructor(url, token) {
    this.url = url;
    this.token = token;
    this.ws = undefined;
    this.ready = false;
    this.nextId = 1;
    this.pending = new Map();
    this.subs = new Map(); // sub id -> handler
    this.fallback = null; // events of a sub not (yet) known
    this.attempts = 0;
    this.onopen = () => {};
    this.onclose = () => {};
  }

  open() {
    const ws = new WebSocket(this.url, ["trestap.v1", `trestap.bearer.${this.token}`]);
    this.ws = ws;
    this.ready = false;
    ws.onmessage = (m) => {
      if (typeof m.data !== "string") return; // JSON encoding only
      let msg;
      try { msg = JSON.parse(m.data); } catch { return; }
      if (!this.ready) {
        if (msg.type !== "hello") { ws.close(); return; }
        this.ready = true;
        this.attempts = 0;
        this.onopen(msg);
        return;
      }
      this.route(msg);
    };
    ws.onclose = (e) => {
      if (this.ws !== ws) return;
      this.ws = undefined;
      this.ready = false;
      this.subs.clear();
      for (const p of this.pending.values()) {
        clearTimeout(p.timer);
        p.reject(Object.assign(new Error("connection closed"), { code: "closed" }));
      }
      this.pending.clear();
      this.onclose(e);
      const delay = Math.min(30000, 1000 * 2 ** this.attempts++) * (0.5 + Math.random() / 2);
      setTimeout(() => this.open(), delay);
    };
  }

  // `onObjects`: objects pages that arrive under the request's ID before
  // its final reply (`done`).
  request(body, onObjects) {
    return new Promise((resolve, reject) => {
      if (!this.ready) { reject(Object.assign(new Error("not connected"), { code: "closed" })); return; }
      const id = this.nextId++;
      const arm = () => setTimeout(() => {
        this.pending.delete(id);
        reject(Object.assign(new Error("no reply in time"), { code: "timeout" }));
      }, 15000);
      const p = { resolve, reject, timer: arm(), onObjects, arm };
      this.pending.set(id, p);
      this.ws.send(JSON.stringify({ ...body, id }));
    });
  }

  route(msg) {
    if (typeof msg.id === "number" && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id);
      if (msg.type === "objects" && p.onObjects) {
        try { p.onObjects(msg.objects ?? []); } catch { /* a bad object never blocks the rest */ }
        clearTimeout(p.timer);
        if (msg.done !== true) { p.timer = p.arm(); return; }
        this.pending.delete(msg.id);
        p.resolve(msg);
        return;
      }
      this.pending.delete(msg.id);
      clearTimeout(p.timer);
      if (msg.type === "error") {
        p.reject(Object.assign(new Error(String(msg.message)), {
          code: String(msg.code),
          retryAfterMs: typeof msg.retry_after_ms === "number" ? msg.retry_after_ms : undefined,
        }));
      } else {
        p.resolve(msg);
      }
      return;
    }
    if (msg.type === "events") {
      const handler = this.subs.get(String(msg.sub)) ?? this.fallback;
      const seqs = [];
      for (const d of msg.events ?? []) {
        try { handler?.(d.event, d.position); } catch { /* a bad event never blocks the stream */ }
        seqs.push(Number(d.seq));
      }
      if (seqs.length > 0 && this.ready) this.ws.send(JSON.stringify({ type: "ack", seqs }));
    }
  }

  // Returns the subscription ID (to unsubscribe).
  // `fallback`: also handle events of a subscription whose ID is not known
  // yet (the canvas stream); false for short side subscriptions (history).
  async subscribe(eventTypes, start, handler, onObjects, filter, { fallback = true } = {}) {
    if (fallback) this.fallback = handler;
    const body = { type: "subscribe", event_types: eventTypes, start };
    if (filter !== undefined) body.filter = filter;
    const r = await this.request(body, onObjects);
    if (r.sub !== undefined) this.subs.set(String(r.sub), handler);
    return r.sub;
  }

  async unsubscribe(sub) {
    this.subs.delete(String(sub));
    if (this.ready) await this.request({ type: "unsubscribe", sub });
  }

  async send(event) {
    const r = await this.request({
      type: "send",
      events: [{ ...event, idempotency_key: crypto.randomUUID() }],
    });
    return r.events;
  }
}
