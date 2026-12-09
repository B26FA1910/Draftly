// CS2 $20 Draft: serves the game page and the online rooms (Cloudflare Workers + Durable Objects).
import { DurableObject } from "cloudflare:workers";
import html from "./index.html";
import favicon from "./favicon.ico";
import touchIcon from "./apple-touch-icon.png";
import adminHtml from "./admin.html";

// Tab and home-screen icons (Safari ignores the SVG icon in the page and asks for these).
const ICONS = {
  "/favicon.ico": [favicon, "image/x-icon"],
  "/apple-touch-icon.png": [touchIcon, "image/png"],
  "/apple-touch-icon-precomposed.png": [touchIcon, "image/png"],
};

// The game is no longer an installable app. Browsers that installed the old service worker
// fetch this file again; it clears the old cache and removes itself.
const SW = `self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
    .then(() => self.registration.unregister())
    .then(() => self.clients.matchAll())
    .then((cs) => cs.forEach((c) => c.navigate(c.url))));
});
`;

const MAX_PEERS = 4;
const MAX_LOBBY_PEERS = 64;   // public lobbies (codes starting with LB) are shared by everyone looking for a game
const MAX_MSG_BYTES = 32768;
const MAX_CHAT_CHARS = 200;   // longest chat message; the page has the same limit
const CHAT_PER_WINDOW = 8, CHAT_WINDOW_MS = 10000;   // at most 8 chat messages per player every 10 seconds

const GAME_KEYS = ["cs2", "f1", "fifa", "nba", "marvel", "anime", "beer", "food"];
const MAX_FEEDBACK_CHARS = 1000;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

// The one storage object that holds every suggestion and rating.
const feedbackStore = (env) => env.FEEDBACK.get(env.FEEDBACK.idFromName("main"));
// The one object that keeps, in memory, who has the page open right now and in which game.
const presenceStore = (env) => env.PRESENCE.get(env.PRESENCE.idFromName("main"));

// True when the request carries the owner's password (the ADMIN_KEY secret set in Cloudflare).
async function isOwner(request, env) {
  const key = env.ADMIN_KEY;
  const given = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!key || !given) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(key)), crypto.subtle.digest("SHA-256", enc.encode(given))]);
  return crypto.subtle.timingSafeEqual(a, b);
}

// Players' suggestions and star ratings, and the owner's private page that lists them.
async function handleFeedback(request, env, url) {
  const path = url.pathname;
  if (path === "/admin") {
    return new Response(adminHtml, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
  }
  if (path === "/api/admin" || path === "/api/admin/delete" || path === "/api/admin/live") {
    if (!env.ADMIN_KEY) return json({ error: "no-key" }, 503);
    if (request.method !== "POST") return json({ error: "method" }, 405);
    if (!(await isOwner(request, env))) return json({ error: "wrong-key" }, 401);
    if (path === "/api/admin/live") return json(await presenceStore(env).live());
    const store = feedbackStore(env);
    if (path === "/api/admin/delete") {
      const body = await request.json().catch(() => ({}));
      await store.deleteFeedback(Number(body.id) || 0);
      return json({ ok: true });
    }
    return json(await store.summary());
  }
  if (request.method !== "POST") return json({ error: "method" }, 405);
  // Only the game page itself may post (not other websites).
  const origin = request.headers.get("Origin");
  if (origin && origin !== url.origin) return json({ error: "origin" }, 403);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return json({ error: "bad" }, 400);
  const game = GAME_KEYS.includes(body.game) ? body.game : "";
  if (path === "/api/ping") {
    const cid = String(body.cid || "").replace(/[^a-zA-Z0-9]/g, "").slice(0, 40);
    if (cid.length < 8) return json({ error: "bad" }, 400);
    const mode = ["cpu", "local", "online"].includes(body.mode) ? body.mode : "";
    await presenceStore(env).ping({
      cid, game, gone: body.gone === true, mode,
      sub: String(body.sub || "").slice(0, 32), st: body.st === "play" ? "play" : "menu",
    });
    return json({ ok: true });
  }
  const ip = request.headers.get("CF-Connecting-IP") || "";
  const store = feedbackStore(env);
  if (path === "/api/feedback") {
    const text = String(body.text || "").trim().slice(0, MAX_FEEDBACK_CHARS);
    if (!text) return json({ error: "empty" }, 400);
    const name = String(body.name || "").trim().slice(0, 32);
    const lang = body.lang === "en" ? "en" : "mn";
    const ok = await store.addFeedback({ game, name, text, lang, ip });
    return ok ? json({ ok: true }) : json({ error: "slow-down" }, 429);
  }
  if (path === "/api/rate") {
    const stars = Math.round(Number(body.stars));
    const cid = String(body.cid || "").replace(/[^a-zA-Z0-9]/g, "").slice(0, 40);
    if (!game || !(stars >= 1 && stars <= 5) || cid.length < 8) return json({ error: "bad" }, 400);
    const ok = await store.rate({ cid, game, stars, ip });
    return ok ? json({ ok: true }) : json({ error: "slow-down" }, 429);
  }
  return json({ error: "not-found" }, 404);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/admin" || url.pathname.startsWith("/api/")) {
      return handleFeedback(request, env, url);
    }
    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket") {
        return new Response("Expected a WebSocket upgrade", { status: 426 });
      }
      const code = (url.searchParams.get("room") || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (code.length !== 4) return new Response("Bad room code", { status: 400 });
      return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(request);
    }
    if (url.pathname === "/" || url.pathname === "/index.html") {
      return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-cache" } });
    }
    if (url.pathname === "/sw.js") {
      return new Response(SW, { headers: { "content-type": "text/javascript; charset=utf-8", "cache-control": "no-cache" } });
    }
    const icon = ICONS[url.pathname];
    if (icon) {
      return new Response(icon[0], { headers: { "content-type": icon[1], "cache-control": "public, max-age=86400" } });
    }
    return new Response("Not found", { status: 404 });
  },
};

export class DraftlyRoom extends DurableObject {
  async fetch(request) {
    const code = (new URL(request.url).searchParams.get("room") || "").toUpperCase();
    const max = code.startsWith("LB") ? MAX_LOBBY_PEERS : MAX_PEERS;
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    // A full room turns the newcomer away and keeps everyone already in it. The socket is accepted and
    // closed at once with code 4001 (not refused with an HTTP error) so the page can tell "room full"
    // apart from a network failure. It is never added to the room, so it is not counted or relayed to.
    if (this.ctx.getWebSockets().length >= max) {
      server.accept();
      server.close(4001, "room full");
      return new Response(null, { status: 101, webSocket: client });
    }
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, message) {
    if (typeof message !== "string" || message.length > MAX_MSG_BYTES) return;
    // Chat between the players: passed on only if short, rebuilt so nothing else rides along, and limited per player.
    if (message.length < 2048 && message.includes('"t":"chat"')) {
      message = this.chat(ws, message);
      if (!message) return;
    }
    for (const peer of this.ctx.getWebSockets()) {
      if (peer === ws) continue;
      try { peer.send(message); } catch (e) {}
    }
  }

  chat(ws, message) {
    let d;
    try { d = JSON.parse(message); } catch (e) { return null; }
    if (!d || d.t !== "chat" || typeof d.m !== "string") return null;
    const m = d.m.trim();
    if (!m || m.length > MAX_CHAT_CHARS) return null;
    const now = Date.now();
    this.chatHits = this.chatHits || new WeakMap();
    const hits = (this.chatHits.get(ws) || []).filter((t) => now - t < CHAT_WINDOW_MS);
    if (hits.length >= CHAT_PER_WINDOW) return null;
    hits.push(now);
    this.chatHits.set(ws, hits);
    return JSON.stringify({ t: "chat", pid: String(d.pid || "").slice(0, 40), code: String(d.code || "").slice(0, 8), id: String(d.id || "").slice(0, 24), m });
  }

  async webSocketClose(ws) {
    try { ws.close(1000, "bye"); } catch (e) {}
  }

  async webSocketError(ws) {
    try { ws.close(1011, "error"); } catch (e) {}
  }
}

// Players' suggestions and ratings. One rating per player (a random id kept in their browser) per game;
// rating again changes it. A simple per-address limit keeps one person from flooding the list.
const LIMIT_PER_HOUR = { feedback: 10, rate: 60 };
const MAX_FEEDBACK_ROWS = 5000;

export class DraftlyFeedback extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS feedback (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, game TEXT, name TEXT, text TEXT NOT NULL, lang TEXT)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS ratings (cid TEXT NOT NULL, game TEXT NOT NULL, stars INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (cid, game))`);
    this.hits = new Map();
  }

  allowed(kind, ip) {
    const now = Date.now(), key = kind + "|" + ip;
    const list = (this.hits.get(key) || []).filter((t) => now - t < 3600000);
    if (list.length >= LIMIT_PER_HOUR[kind]) return false;
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 5000) this.hits.clear();
    return true;
  }

  addFeedback({ game, name, text, lang, ip }) {
    if (!this.allowed("feedback", ip)) return false;
    this.sql.exec(`INSERT INTO feedback (at, game, name, text, lang) VALUES (?, ?, ?, ?, ?)`, Date.now(), game, name, text, lang);
    this.sql.exec(`DELETE FROM feedback WHERE id NOT IN (SELECT id FROM feedback ORDER BY id DESC LIMIT ?)`, MAX_FEEDBACK_ROWS);
    return true;
  }

  rate({ cid, game, stars, ip }) {
    if (!this.allowed("rate", ip)) return false;
    this.sql.exec(`INSERT INTO ratings (cid, game, stars, at) VALUES (?, ?, ?, ?) ON CONFLICT (cid, game) DO UPDATE SET stars = excluded.stars, at = excluded.at`, cid, game, stars, Date.now());
    return true;
  }

  deleteFeedback(id) {
    this.sql.exec(`DELETE FROM feedback WHERE id = ?`, id);
  }

  summary() {
    const ratings = this.sql.exec(`SELECT game, stars, COUNT(*) AS n FROM ratings GROUP BY game, stars`).toArray();
    const feedback = this.sql.exec(`SELECT id, at, game, name, text, lang FROM feedback ORDER BY id DESC LIMIT 500`).toArray();
    const total = this.sql.exec(`SELECT COUNT(*) AS n FROM feedback`).one().n;
    return { ratings, feedback, feedbackTotal: total };
  }
}

// Who has the page open right now. Each open tab pings every 40 seconds; anyone not heard from for
// PRESENCE_TTL_MS counts as gone. Kept only in memory: nothing is stored, and nothing personal is kept.
const PRESENCE_TTL_MS = 95000;
const MAX_PRESENCE = 20000;

export class DraftlyPresence extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.seen = new Map();
  }

  prune() {
    const now = Date.now();
    for (const [cid, v] of this.seen) if (now - v.at > PRESENCE_TTL_MS) this.seen.delete(cid);
  }

  ping({ cid, game, sub, st, mode, gone }) {
    if (gone) { this.seen.delete(cid); return; }
    if (!this.seen.has(cid) && this.seen.size >= MAX_PRESENCE) {
      this.prune();
      if (this.seen.size >= MAX_PRESENCE) return;
    }
    this.seen.set(cid, { game, sub, st, mode, at: Date.now() });
  }

  // Totals for the owner's page: everyone, then per game how many are in a match and how many in its menus.
  live() {
    this.prune();
    const games = {};
    let total = 0, playing = 0;
    for (const v of this.seen.values()) {
      total++;
      if (v.st === "play") playing++;
      const g = (games[v.game] = games[v.game] || { n: 0, play: 0, menu: 0, modes: {}, subs: {} });
      g.n++;
      g[v.st]++;
      if (v.st === "play" && v.mode) g.modes[v.mode] = (g.modes[v.mode] || 0) + 1;
      if (v.sub) g.subs[v.sub] = (g.subs[v.sub] || 0) + 1;
    }
    return { total, playing, games, at: Date.now(), ttl: PRESENCE_TTL_MS };
  }
}
