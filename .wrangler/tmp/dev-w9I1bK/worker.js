var __defProp = Object.defineProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });

// worker.js
import { DurableObject } from "cloudflare:workers";
import html from "./f47000aafb9a0a2662562c5b3d3162cf7c3337d3-index.html";
import favicon from "./222bfd472353723a7ab70134cb7406d31098f5b2-favicon.ico";
import touchIcon from "./c9e15389e1aef1534f7ddd021b7718e617ed15e2-apple-touch-icon.png";
import adminHtml from "./13a86ec811e936a444444fe9804e4692ae0ef1b0-admin.html";
var ICONS = {
  "/favicon.ico": [favicon, "image/x-icon"],
  "/apple-touch-icon.png": [touchIcon, "image/png"],
  "/apple-touch-icon-precomposed.png": [touchIcon, "image/png"]
};
var SW = `self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
    .then(() => self.registration.unregister())
    .then(() => self.clients.matchAll())
    .then((cs) => cs.forEach((c) => c.navigate(c.url))));
});
`;
var MAX_PEERS = 4;
var MAX_LOBBY_PEERS = 64;
var MAX_MSG_BYTES = 32768;
var MAX_CHAT_CHARS = 200;
var CHAT_PER_WINDOW = 8;
var CHAT_WINDOW_MS = 1e4;
var GAME_KEYS = ["cs2", "f1", "fifa", "nba", "marvel", "anime", "beer", "food"];
var MAX_FEEDBACK_CHARS = 1e3;
var json = /* @__PURE__ */ __name((data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } }), "json");
var feedbackStore = /* @__PURE__ */ __name((env) => env.FEEDBACK.get(env.FEEDBACK.idFromName("main")), "feedbackStore");
async function isOwner(request, env) {
  const key = env.ADMIN_KEY;
  const given = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
  if (!key || !given) return false;
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([crypto.subtle.digest("SHA-256", enc.encode(key)), crypto.subtle.digest("SHA-256", enc.encode(given))]);
  return crypto.subtle.timingSafeEqual(a, b);
}
__name(isOwner, "isOwner");
async function handleFeedback(request, env, url) {
  const path = url.pathname;
  if (path === "/admin") {
    return new Response(adminHtml, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex" } });
  }
  if (path === "/api/admin" || path === "/api/admin/delete") {
    if (!env.ADMIN_KEY) return json({ error: "no-key" }, 503);
    if (request.method !== "POST") return json({ error: "method" }, 405);
    if (!await isOwner(request, env)) return json({ error: "wrong-key" }, 401);
    const store2 = feedbackStore(env);
    if (path === "/api/admin/delete") {
      const body2 = await request.json().catch(() => ({}));
      await store2.deleteFeedback(Number(body2.id) || 0);
      return json({ ok: true });
    }
    return json(await store2.summary());
  }
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const origin = request.headers.get("Origin");
  if (origin && origin !== url.origin) return json({ error: "origin" }, 403);
  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object") return json({ error: "bad" }, 400);
  const game = GAME_KEYS.includes(body.game) ? body.game : "";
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
__name(handleFeedback, "handleFeedback");
var worker_default = {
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
  }
};
var DraftlyRoom = class extends DurableObject {
  static {
    __name(this, "DraftlyRoom");
  }
  async fetch(request) {
    const code = (new URL(request.url).searchParams.get("room") || "").toUpperCase();
    const max = code.startsWith("LB") ? MAX_LOBBY_PEERS : MAX_PEERS;
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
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
    if (message.length < 2048 && message.includes('"t":"chat"')) {
      message = this.chat(ws, message);
      if (!message) return;
    }
    for (const peer of this.ctx.getWebSockets()) {
      if (peer === ws) continue;
      try {
        peer.send(message);
      } catch (e) {
      }
    }
  }
  chat(ws, message) {
    let d;
    try {
      d = JSON.parse(message);
    } catch (e) {
      return null;
    }
    if (!d || d.t !== "chat" || typeof d.m !== "string") return null;
    const m = d.m.trim();
    if (!m || m.length > MAX_CHAT_CHARS) return null;
    const now = Date.now();
    this.chatHits = this.chatHits || /* @__PURE__ */ new WeakMap();
    const hits = (this.chatHits.get(ws) || []).filter((t) => now - t < CHAT_WINDOW_MS);
    if (hits.length >= CHAT_PER_WINDOW) return null;
    hits.push(now);
    this.chatHits.set(ws, hits);
    return JSON.stringify({ t: "chat", pid: String(d.pid || "").slice(0, 40), code: String(d.code || "").slice(0, 8), id: String(d.id || "").slice(0, 24), m });
  }
  async webSocketClose(ws) {
    try {
      ws.close(1e3, "bye");
    } catch (e) {
    }
  }
  async webSocketError(ws) {
    try {
      ws.close(1011, "error");
    } catch (e) {
    }
  }
};
var LIMIT_PER_HOUR = { feedback: 10, rate: 60 };
var MAX_FEEDBACK_ROWS = 5e3;
var DraftlyFeedback = class extends DurableObject {
  static {
    __name(this, "DraftlyFeedback");
  }
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS feedback (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, game TEXT, name TEXT, text TEXT NOT NULL, lang TEXT)`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS ratings (cid TEXT NOT NULL, game TEXT NOT NULL, stars INTEGER NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (cid, game))`);
    this.hits = /* @__PURE__ */ new Map();
  }
  allowed(kind, ip) {
    const now = Date.now(), key = kind + "|" + ip;
    const list = (this.hits.get(key) || []).filter((t) => now - t < 36e5);
    if (list.length >= LIMIT_PER_HOUR[kind]) return false;
    list.push(now);
    this.hits.set(key, list);
    if (this.hits.size > 5e3) this.hits.clear();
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
};

// ../wr/node_modules/wrangler/templates/middleware/middleware-ensure-req-body-drained.ts
var drainBody = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } finally {
    try {
      if (request.body !== null && !request.bodyUsed) {
        const reader = request.body.getReader();
        while (!(await reader.read()).done) {
        }
      }
    } catch (e) {
      console.error("Failed to drain the unused request body.", e);
    }
  }
}, "drainBody");
var middleware_ensure_req_body_drained_default = drainBody;

// ../wr/node_modules/wrangler/templates/middleware/middleware-miniflare3-json-error.ts
function reduceError(e) {
  return {
    name: e?.name,
    message: e?.message ?? String(e),
    stack: e?.stack,
    cause: e?.cause === void 0 ? void 0 : reduceError(e.cause)
  };
}
__name(reduceError, "reduceError");
var jsonError = /* @__PURE__ */ __name(async (request, env, _ctx, middlewareCtx) => {
  try {
    return await middlewareCtx.next(request, env);
  } catch (e) {
    const error = reduceError(e);
    const body = JSON.stringify(error);
    const headers = {
      "Content-Type": "application/json",
      "MF-Experimental-Error-Stack": "true"
    };
    const encoded = encodeURIComponent(body);
    if (encoded.length <= 8192) {
      headers["MF-Experimental-Error-Stack-Payload"] = encoded;
    }
    return new Response(body, { status: 500, headers });
  }
}, "jsonError");
var middleware_miniflare3_json_error_default = jsonError;

// .wrangler/tmp/bundle-5cOQUg/middleware-insertion-facade.js
var __INTERNAL_WRANGLER_MIDDLEWARE__ = [
  middleware_ensure_req_body_drained_default,
  middleware_miniflare3_json_error_default
];
var middleware_insertion_facade_default = worker_default;

// ../wr/node_modules/wrangler/templates/middleware/common.ts
var __facade_middleware__ = [];
function __facade_register__(...args) {
  __facade_middleware__.push(...args.flat());
}
__name(__facade_register__, "__facade_register__");
function __facade_invokeChain__(request, env, ctx, dispatch, middlewareChain) {
  const [head, ...tail] = middlewareChain;
  const middlewareCtx = {
    dispatch,
    next(newRequest, newEnv) {
      return __facade_invokeChain__(newRequest, newEnv, ctx, dispatch, tail);
    }
  };
  return head(request, env, ctx, middlewareCtx);
}
__name(__facade_invokeChain__, "__facade_invokeChain__");
function __facade_invoke__(request, env, ctx, dispatch, finalMiddleware) {
  return __facade_invokeChain__(request, env, ctx, dispatch, [
    ...__facade_middleware__,
    finalMiddleware
  ]);
}
__name(__facade_invoke__, "__facade_invoke__");

// .wrangler/tmp/bundle-5cOQUg/middleware-loader.entry.ts
var __Facade_ScheduledController__ = class ___Facade_ScheduledController__ {
  constructor(scheduledTime, cron, noRetry) {
    this.scheduledTime = scheduledTime;
    this.cron = cron;
    this.#noRetry = noRetry;
  }
  scheduledTime;
  cron;
  static {
    __name(this, "__Facade_ScheduledController__");
  }
  #noRetry;
  noRetry() {
    if (!(this instanceof ___Facade_ScheduledController__)) {
      throw new TypeError("Illegal invocation");
    }
    this.#noRetry();
  }
};
function wrapExportedHandler(worker) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return worker;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  const fetchDispatcher = /* @__PURE__ */ __name(function(request, env, ctx) {
    if (worker.fetch === void 0) {
      throw new Error("Handler does not export a fetch() function.");
    }
    return worker.fetch(request, env, ctx);
  }, "fetchDispatcher");
  return {
    ...worker,
    fetch(request, env, ctx) {
      const dispatcher = /* @__PURE__ */ __name(function(type, init) {
        if (type === "scheduled" && worker.scheduled !== void 0) {
          const controller = new __Facade_ScheduledController__(
            Date.now(),
            init.cron ?? "",
            () => {
            }
          );
          return worker.scheduled(controller, env, ctx);
        }
      }, "dispatcher");
      return __facade_invoke__(request, env, ctx, dispatcher, fetchDispatcher);
    }
  };
}
__name(wrapExportedHandler, "wrapExportedHandler");
function wrapWorkerEntrypoint(klass) {
  if (__INTERNAL_WRANGLER_MIDDLEWARE__ === void 0 || __INTERNAL_WRANGLER_MIDDLEWARE__.length === 0) {
    return klass;
  }
  for (const middleware of __INTERNAL_WRANGLER_MIDDLEWARE__) {
    __facade_register__(middleware);
  }
  return class extends klass {
    #fetchDispatcher = /* @__PURE__ */ __name((request, env, ctx) => {
      this.env = env;
      this.ctx = ctx;
      if (super.fetch === void 0) {
        throw new Error("Entrypoint class does not define a fetch() function.");
      }
      return super.fetch(request);
    }, "#fetchDispatcher");
    #dispatcher = /* @__PURE__ */ __name((type, init) => {
      if (type === "scheduled" && super.scheduled !== void 0) {
        const controller = new __Facade_ScheduledController__(
          Date.now(),
          init.cron ?? "",
          () => {
          }
        );
        return super.scheduled(controller);
      }
    }, "#dispatcher");
    fetch(request) {
      return __facade_invoke__(
        request,
        this.env,
        this.ctx,
        this.#dispatcher,
        this.#fetchDispatcher
      );
    }
  };
}
__name(wrapWorkerEntrypoint, "wrapWorkerEntrypoint");
var WRAPPED_ENTRY;
if (typeof middleware_insertion_facade_default === "object") {
  WRAPPED_ENTRY = wrapExportedHandler(middleware_insertion_facade_default);
} else if (typeof middleware_insertion_facade_default === "function") {
  WRAPPED_ENTRY = wrapWorkerEntrypoint(middleware_insertion_facade_default);
}
var middleware_loader_entry_default = WRAPPED_ENTRY;
export {
  DraftlyFeedback,
  DraftlyRoom,
  __INTERNAL_WRANGLER_MIDDLEWARE__,
  middleware_loader_entry_default as default
};
//# sourceMappingURL=worker.js.map
