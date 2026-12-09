// Pixel Place: a shared 512x512 canvas on Trestap.
//
// Each placed pixel is a `tenant:pixel_event.placed` event, sent over the
// tenant's WebSocket transport and stored in the event log. On connect the page
// subscribes from the earliest stored event, so replaying the log rebuilds the
// canvas, and then keeps receiving new placements live.
//
// Auth: like the trestap.com live chat, the browser makes a random guest token
// (`guest.<64 hex>`, kept in localStorage) and the WebSocket installation's
// authenticator extension (tenant:pixel_auth) accepts it. No API secret is in
// this site. The Content-Security-Policy allows no inline script, so this is a file.
(() => {
  "use strict";

  // 512 x 512 (4 x 4 tiles of 128). Pixels stored outside it (from when the
  // canvas was 1280 x 1280) are not shown.
  const SIZE = 512;
  // Below this zoom one click cannot hit one pixel: a click zooms in instead.
  const PLACE_SCALE = 4;
  const CLICK_ZOOM = 8;
  const MIN_ZOOM = 0.1;
  const MAX_ZOOM = 64;
  const EVENT_TYPE = "tenant:pixel_event.placed";
  // The canvas state: 10 x 10 tile objects of 128 x 128 (flow `paint`).
  const TILE = 128;
  const TILE_TYPE = "tenant:pixel_tile";
  // UUIDv5 namespace of tile object IDs (extensions/pixel_common).
  const TILE_NAMESPACE = "2f0c6f6e-3c1b-4f4e-9d7a-6b5e2a1c8d90";
  // The whole-canvas snapshot object, UUIDv5 of "canvas" in that namespace
  // (extensions/pixel_common canvas_id). Every pixel names it as subject, so
  // tenant:canvas_painter applies it there; the partition key stays the tile.
  const CANVAS_ID = "faa42cd3-0631-5dc9-8c2c-56700a459553";
  const COOLDOWN_MS = 3000;
  // Indices are stored in the tiles (extensions/pixel_common): only append.
  const PALETTE = [
    "#ffffff", "#e4e4e4", "#888888", "#222222",
    "#ffa7d1", "#e50000", "#e59500", "#a06a42",
    "#e5d900", "#94e044", "#02be01", "#00d3dd",
    "#0083c7", "#0000ea", "#cf6ee4", "#820080",
    // 16..31: black, darker shades, skin tones and pastels.
    "#000000", "#515252", "#6d001a", "#be0039",
    "#ff4500", "#ffd635", "#fff8b8", "#6d482f",
    "#ffb470", "#00756f", "#00a368", "#7eed56",
    "#2450a4", "#51e9f4", "#6a5cff", "#ff99aa",
  ];
  // The swatches' order on screen: ramps by hue, dark to light.
  const SWATCH_ORDER = [
    16, 3, 17, 2, 1, 0, // greys
    18, 19, 5, 20, // reds
    6, 21, 8, 22, // oranges and yellows
    23, 7, 24, // browns and skin
    25, 26, 10, 9, 27, // greens
    28, 13, 30, 12, 11, 29, // blues
    15, 14, 4, 31, // purples and pinks
  ];
  const BACKGROUND = "#ffffff";
  const TOKEN_KEY = "pixelplace.token";
  const NAME_KEY = "pixelplace.name";
  const COLOR_KEY = "pixelplace.color";
  const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
  const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  // ---------- DOM ----------
  const $ = (id) => document.getElementById(id);
  const stage = $("stage");
  const board = $("board");
  const cursor = $("cursor");
  const statusEl = $("status");
  const coordsEl = $("coords");
  const cooldownEl = $("cooldown");
  const paletteEl = $("palette");
  const nameInput = $("name");

  const store = (() => { try { return window.localStorage; } catch { return null; } })();
  const load = (k) => { try { return store?.getItem(k) ?? null; } catch { return null; } };
  const save = (k, v) => { try { store?.setItem(k, v); } catch { /* private mode */ } };

  function setStatus(text, tone = "info") {
    statusEl.textContent = text;
    statusEl.dataset.tone = tone;
  }

  // ---------- identity ----------
  function hex(bytes) { return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""); }
  function guestToken() {
    const t = load(TOKEN_KEY);
    if (t !== null && /^guest\.[0-9a-f]{64}$/.test(t)) return t;
    const fresh = `guest.${hex(crypto.getRandomValues(new Uint8Array(32)))}`;
    save(TOKEN_KEY, fresh);
    return fresh;
  }
  // `bot-` names are the load test's (hidden, and being deleted): a player
  // may not take one.
  const BOT_NAME = /^bot-/i;
  function cleanName(s) {
    const t = String(s).replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim().replace(BOT_NAME, "");
    return Array.from(t).slice(0, 32).join("");
  }
  nameInput.value = cleanName(load(NAME_KEY) ?? "") ||
    `guest-${String(crypto.getRandomValues(new Uint16Array(1))[0] % 10000).padStart(4, "0")}`;
  nameInput.addEventListener("change", () => {
    nameInput.value = cleanName(nameInput.value) || nameInput.value;
    save(NAME_KEY, nameInput.value);
  });

  // ---------- canvas state ----------
  const ctx = board.getContext("2d", { alpha: false });
  ctx.fillStyle = BACKGROUND;
  ctx.fillRect(0, 0, SIZE, SIZE);
  // Per pixel, the time of the pixel shown. Live pixels and the history
  // replay arrive on separate subscriptions in any order: an older pixel
  // never paints over a newer one (pixels are last-write-wins), and a
  // replayed duplicate changes nothing.
  const shownAt = new Float64Array(SIZE * SIZE);
  // Per pixel, the name of whoever placed the pixel shown ("" for none).
  const authorOf = new Map();
  // Per pixel, the log offset + 1 of the pixel shown (0: none), from the
  // snapshot and from each delivered event's `position`. A cell's pixels
  // are all in one partition (partition key = tile), so this orders them
  // exactly: a pixel at or behind the cell's offset is already shown.
  const cellOffset = new Uint32Array(SIZE * SIZE);

  function paint(x, y, color) {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, 1, 1);
  }

  function applyEvent(ev, position) {
    if (ev === null || typeof ev !== "object") return;
    const p = ev.payload;
    if (p === null || typeof p !== "object") return;
    const x = Number(p.x), y = Number(p.y);
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= SIZE || y >= SIZE) return;
    if (typeof p.color !== "string" || !HEX_COLOR.test(p.color)) return;
    if (typeof p.author === "string" && BOT_NAME.test(p.author)) return; // load-test bot
    const i = y * SIZE + x;
    if (typeof position?.offset === "number") {
      const stored = position.offset + 1;
      if (stored <= cellOffset[i]) return;
      cellOffset[i] = stored;
    } else {
      const at = Date.parse(ev.occurred_at) || 0;
      if (at < shownAt[i]) return;
      shownAt[i] = at;
    }
    authorOf.set(i, typeof p.author === "string" ? p.author : "");
    paint(x, y, p.color);
  }
  // ---------- tiles ----------
  const tileName = (x, y) => `t-${Math.floor(x / TILE)}-${Math.floor(y / TILE)}`;

  // UUIDv5 (RFC 9562) of `name` in TILE_NAMESPACE: a tile's object ID.
  async function uuidv5(name) {
    const ns = Uint8Array.from(TILE_NAMESPACE.replace(/-/g, "").match(/../g), (h) => parseInt(h, 16));
    const data = new Uint8Array([...ns, ...new TextEncoder().encode(name)]);
    const b = new Uint8Array(await crypto.subtle.digest("SHA-1", data)).slice(0, 16);
    b[6] = (b[6] & 0x0f) | 0x50;
    b[8] = (b[8] & 0x3f) | 0x80;
    const h = hex(b);
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  const tileIds = new Map();
  async function loadTileIds() {
    for (let ty = 0; ty < SIZE / TILE; ty++) {
      for (let tx = 0; tx < SIZE / TILE; tx++) {
        const name = `t-${tx}-${ty}`;
        tileIds.set(name, await uuidv5(name));
      }
    }
  }

  // Paint a tile object's snapshot: `pixels` maps the index within the
  // tile (y*128+x) to a palette index, `authors` the same index to who
  // placed it.
  function applyTile(obj) {
    const v = obj?.value;
    const m = /^t-(\d+)-(\d+)$/.exec(String(v?.tile ?? ""));
    if (m === null || v.pixels === null || typeof v.pixels !== "object") return;
    const authors = v.authors !== null && typeof v.authors === "object" ? v.authors : {};
    const ox = Number(m[1]) * TILE, oy = Number(m[2]) * TILE;
    if (ox >= SIZE || oy >= SIZE) return; // a tile of the old, larger canvas
    for (const [k, c] of Object.entries(v.pixels)) {
      const i = Number(k), color = PALETTE[Number(c)];
      if (!Number.isInteger(i) || i < 0 || i >= TILE * TILE || color === undefined) continue;
      const x = ox + (i % TILE), y = oy + Math.floor(i / TILE);
      paint(x, y, color);
      authorOf.set(y * SIZE + x, typeof authors[k] === "string" ? authors[k] : "");
    }
  }

  // ---------- palette ----------
  let color = PALETTE.includes(load(COLOR_KEY)) ? load(COLOR_KEY) : PALETTE[5];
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
  function selectColor(c) {
    color = c;
    save(COLOR_KEY, c);
    for (const [sc, b] of swatches) b.setAttribute("aria-checked", String(sc === c));
  }
  selectColor(color);

  // ---------- view: pan and zoom ----------
  const view = { scale: 4, x: 0, y: 0 };
  function fit() {
    const r = stage.getBoundingClientRect();
    const s = Math.min(r.width, r.height) * 0.95 / SIZE;
    view.scale = s >= 1 ? Math.floor(s) : s;
    view.x = Math.round((r.width - SIZE * view.scale) / 2);
    view.y = Math.round((r.height - SIZE * view.scale) / 2);
    render();
  }
  function render() {
    board.style.setProperty("transform", `translate(${view.x}px, ${view.y}px) scale(${view.scale})`);
  }
  function cellAt(clientX, clientY) {
    const r = stage.getBoundingClientRect();
    const x = Math.floor((clientX - r.left - view.x) / view.scale);
    const y = Math.floor((clientY - r.top - view.y) / view.scale);
    return x >= 0 && y >= 0 && x < SIZE && y < SIZE ? { x, y } : null;
  }
  function showCursor(cell) {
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

  function zoomAt(clientX, clientY, next) {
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

  stage.addEventListener("wheel", (e) => {
    e.preventDefault();
    zoomAt(e.clientX, e.clientY, view.scale * (e.deltaY < 0 ? 1.25 : 0.8));
  }, { passive: false });
  let drag = null;
  stage.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    stage.setPointerCapture(e.pointerId);
    drag = { sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, moved: false };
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
  stage.addEventListener("pointerup", (e) => {
    const d = drag;
    drag = null;
    stage.classList.remove("dragging");
    if (d !== null && !d.moved) {
      if (view.scale < PLACE_SCALE) {
        zoomAt(e.clientX, e.clientY, CLICK_ZOOM);
        return;
      }
      const cell = cellAt(e.clientX, e.clientY);
      if (cell !== null) place(cell.x, cell.y);
    }
  });
  stage.addEventListener("pointerleave", () => { if (drag === null) showCursor(null); });

  // ---------- inspector: right-click shows who placed a pixel ----------
  const inspect = $("inspect");
  const inspectSwatch = $("inspect-swatch");
  const inspectWho = $("inspect-who");
  const inspectWhere = $("inspect-where");
  const hideInspect = () => { inspect.hidden = true; };

  stage.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    const cell = cellAt(e.clientX, e.clientY);
    if (cell === null) { hideInspect(); return; }
    const who = authorOf.get(cell.y * SIZE + cell.x);
    const [r, g, b] = ctx.getImageData(cell.x, cell.y, 1, 1).data;
    inspectSwatch.style.setProperty("background", `rgb(${r}, ${g}, ${b})`);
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
    const left = Math.min(e.clientX - r0.left + 14, r0.width - w - 8);
    const top = Math.min(e.clientY - r0.top + 14, r0.height - h - 8);
    inspect.style.setProperty("transform", `translate(${Math.max(8, left)}px, ${Math.max(8, top)}px)`);
  });
  stage.addEventListener("pointerdown", (e) => { if (e.button !== 2) hideInspect(); });
  stage.addEventListener("wheel", hideInspect, { passive: true });
  window.addEventListener("keydown", (e) => { if (e.key === "Escape") hideInspect(); });
  window.addEventListener("resize", hideInspect);
  window.addEventListener("resize", fit);

  // ---------- cooldown ----------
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
  function startCooldown(ms) {
    readyAt = Date.now() + ms;
    tickCooldown();
    cooldownTimer ??= setInterval(tickCooldown, 100);
  }

  // ---------- WebSocket transport (protocol trestap.v1, JSON encoding) ----------
  class Transport {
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

    // `onObjects`: a subscribe that starts from objects gets `objects`
    // pages under its request ID before its reply.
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
          try { p.onObjects(msg.objects ?? []); } catch { /* a bad tile never blocks the rest */ }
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

    async subscribe(eventTypes, start, handler, onObjects, filter) {
      this.fallback = handler;
      const body = { type: "subscribe", event_types: eventTypes, start };
      if (filter !== undefined) body.filter = filter;
      const r = await this.request(body, onObjects);
      if (r.sub !== undefined) this.subs.set(String(r.sub), handler);
    }

    async send(event) {
      const r = await this.request({
        type: "send",
        events: [{ ...event, idempotency_key: crypto.randomUUID() }],
      });
      return r.events;
    }
  }

  // ---------- placing ----------
  let transport = null;
  let live = false;

  async function place(x, y) {
    if (transport === null || !live) {
      setStatus("Not connected yet.", "error");
      return;
    }
    if (Date.now() < readyAt) return;
    const author = cleanName(nameInput.value) || undefined;
    const previous = ctx.getImageData(x, y, 1, 1).data;
    const i = y * SIZE + x;
    const previousAuthor = authorOf.get(i);
    paint(x, y, color); // optimistic; the stored event repaints it
    authorOf.set(i, author ?? "");
    startCooldown(COOLDOWN_MS);
    try {
      await transport.send({
        type: EVENT_TYPE,
        partition_key: tileName(x, y),
        subject: CANVAS_ID,
        payload: author === undefined ? { x, y, color } : { x, y, color, author },
      });
    } catch (err) {
      ctx.putImageData(new ImageData(previous, 1, 1), x, y);
      if (previousAuthor === undefined) authorOf.delete(i); else authorOf.set(i, previousAuthor);
      const code = err?.code ?? "";
      if (code === "rate_limited" || code === "limit_exceeded" || code === "too_many_requests") {
        startCooldown(Math.min(300000, Math.max(1000, err.retryAfterMs ?? 10000)));
        setStatus("Slow down: too many pixels.", "error");
      } else {
        readyAt = 0;
        tickCooldown();
        setStatus(`Pixel not placed (${code || "error"}).`, "error");
      }
    }
  }

  // ---------- loading the canvas ----------
  // Snapshot first (SNAPSHOT_START): the whole canvas in one compressed
  // object (tenant:canvas_snapshot, kept by tenant:canvas_painter), fetched
  // with get_objects; then pixel events from the snapshot's per-partition
  // positions, each applied only if its offset is newer than the cell's.
  // Off until the platform serves get_objects (card on the DataStream side).
  // Without it: live first, then the whole history behind it.
  const SNAPSHOT_TYPE = "tenant:canvas_snapshot";
  const PIXEL_TOPIC = "tenant:pixel_event";
  const SNAPSHOT_START = false;
  const REAL_PIXELS = { all: [{ field: "subject", op: "exists" }] };

  async function inflate(b64) {
    const z = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const stream = new Blob([z]).stream().pipeThrough(new DecompressionStream("deflate"));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  const PALETTE_RGB = PALETTE.map((h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)));

  // Draw the snapshot; returns its positions, or null when there is none.
  async function loadSnapshot() {
    const r = await transport.request({ type: "get_objects", object_type: SNAPSHOT_TYPE, ids: [CANVAS_ID] });
    const v = r.objects?.[0]?.value;
    if (v === undefined) return null;
    const cells = SIZE * SIZE;
    if (typeof v.pixels === "string") {
      const px = await inflate(v.pixels);
      if (px.length === cells) {
        const img = ctx.getImageData(0, 0, SIZE, SIZE);
        for (let i = 0; i < cells; i++) {
          const c = px[i];
          if (c === 0 || c > PALETTE_RGB.length) continue;
          const [r0, g0, b0] = PALETTE_RGB[c - 1];
          img.data[i * 4] = r0; img.data[i * 4 + 1] = g0; img.data[i * 4 + 2] = b0; img.data[i * 4 + 3] = 255;
        }
        ctx.putImageData(img, 0, 0);
      }
    }
    if (typeof v.offsets === "string") {
      const raw = await inflate(v.offsets);
      if (raw.length === cells * 4) cellOffset.set(new Uint32Array(raw.buffer, raw.byteOffset, cells));
    }
    if (typeof v.authors === "string") {
      const b = await inflate(v.authors);
      const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
      const names = [];
      let at = 2;
      const dec = new TextDecoder();
      for (let n = dv.getUint16(0, true); n > 0; n--) {
        const len = b[at];
        names.push(dec.decode(b.subarray(at + 1, at + 1 + len)));
        at += 1 + len;
      }
      if (b.length - at === cells * 2) {
        for (let i = 0; i < cells; i++) {
          const k = dv.getUint16(at + i * 2, true);
          if (k > 0) authorOf.set(i, names[k - 1] ?? "");
        }
      }
    }
    return v.positions ?? {};
  }

  async function subscribeCanvas() {
    if (SNAPSHOT_START) {
      setStatus("Loading canvas…");
      const positions = await loadSnapshot();
      if (positions !== null) {
        const partitions = Object.entries(positions)
          .map(([p, offset]) => ({ topic: PIXEL_TOPIC, partition: Number(p), offset: Number(offset) }));
        // A partition the snapshot has not seen yet starts from its beginning.
        await transport.subscribe([EVENT_TYPE], { positions: { default: "earliest", partitions } },
          applyEvent, undefined, REAL_PIXELS);
        return;
      }
    }
    // Live first: a subscription delivers each partition in order, so new
    // pixels on the history subscription would wait behind the whole
    // replay. `latest` shows them at once; `earliest` fills in behind
    // (applyEvent keeps the newest pixel per cell).
    await transport.subscribe([EVENT_TYPE], "latest", applyEvent, undefined, REAL_PIXELS);
    await transport.subscribe([EVENT_TYPE], "earliest", applyEvent, undefined, REAL_PIXELS);
  }
  // ---------- boot ----------
  async function boot() {
    fit();
    let site, cfg;
    try {
      [site, cfg] = await Promise.all([
        fetch("/_trestap/site.json", { cache: "no-cache" }).then((r) => r.json()),
        fetch("config.json", { cache: "no-cache" }).then((r) => r.json()),
      ]);
    } catch {
      setStatus("Pixel Place is unavailable right now.", "error");
      return;
    }
    if (typeof site?.ws_url !== "string" || !UUID.test(String(cfg?.installation ?? ""))) {
      setStatus("Pixel Place is not configured.", "error");
      return;
    }
    const url = new URL(site.ws_url);
    url.searchParams.set("installation", cfg.installation);
    url.searchParams.set("encoding", "json");

    await loadTileIds();
    transport = new Transport(url.toString(), guestToken());
    transport.onopen = async () => {
      setStatus("Loading canvas…");
      try {
        await subscribeCanvas();
        live = true;
        setStatus("Live. Pixels are public.", "ok");
      } catch (err) {
        setStatus(`Could not load the canvas (${err?.code ?? "error"}).`, "error");
      }
    };
    transport.onclose = (e) => {
      live = false;
      setStatus(e.code === 4001 || e.code === 4003
        ? "Access refused. Retrying…"
        : "Connection lost. Reconnecting…", "error");
    };
    transport.open();
  }

  boot();
})();
