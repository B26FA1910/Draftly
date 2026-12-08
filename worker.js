// CS2 $20 Draft: serves the game page and the online rooms (Cloudflare Workers + Durable Objects).
import { DurableObject } from "cloudflare:workers";
import html from "./index.html";
import favicon from "./favicon.ico";
import touchIcon from "./apple-touch-icon.png";
import manifest from "./manifest.webmanifest";
import icon192 from "./icon-192.png";
import icon512 from "./icon-512.png";
import iconMaskable from "./icon-maskable-512.png";

// Tab and home-screen icons (Safari ignores the SVG icon in the page and asks for these),
// plus the web app manifest and its icons, so the game can be installed like an app.
const ICONS = {
  "/favicon.ico": [favicon, "image/x-icon"],
  "/apple-touch-icon.png": [touchIcon, "image/png"],
  "/apple-touch-icon-precomposed.png": [touchIcon, "image/png"],
  "/manifest.webmanifest": [manifest, "application/manifest+json; charset=utf-8"],
  "/icon-192.png": [icon192, "image/png"],
  "/icon-512.png": [icon512, "image/png"],
  "/icon-maskable-512.png": [iconMaskable, "image/png"],
};

// Service worker for the installed app. Pages always come from the network first, so a new version shows
// up at once; the cached copy is used only when the network fails, so the game still opens offline
// (online rooms need the network). Chrome shows its install button only when a service worker
// handles fetches like this.
const SW = `const CACHE = "draftly-v1";
const CORE = ["/manifest.webmanifest", "/icon-192.png", "/icon-512.png", "/icon-maskable-512.png", "/apple-touch-icon.png", "/favicon.ico"];
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys()
    .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== self.location.origin || url.pathname === "/ws") return;
  const key = req.mode === "navigate" ? "/" : req;
  e.respondWith(fetch(req).then((res) => {
    if (res.ok) { const copy = res.clone(); e.waitUntil(caches.open(CACHE).then((c) => c.put(key, copy))); }
    return res;
  }).catch(() => caches.match(key, { ignoreSearch: true }).then((hit) => hit || Response.error())));
});
`;

const MAX_PEERS = 4;
const MAX_LOBBY_PEERS = 64;   // public lobbies (codes starting with LB) are shared by everyone looking for a game
const MAX_MSG_BYTES = 32768;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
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
    for (const peer of this.ctx.getWebSockets()) {
      if (peer === ws) continue;
      try { peer.send(message); } catch (e) {}
    }
  }

  async webSocketClose(ws) {
    try { ws.close(1000, "bye"); } catch (e) {}
  }

  async webSocketError(ws) {
    try { ws.close(1011, "error"); } catch (e) {}
  }
}
