// The internet of bash.colombus.fun's terminals. A browser cannot open TCP connections, so the Linux in the tab
// sends them here over one WebSocket (the Wisp protocol, wisp-js), and this process opens them.
// It is an open relay on somebody's own line, so everything is limited:
//   - only the site's own pages may connect (Origin), on one path
//   - only to names, never to an address typed as numbers, and never to a private, local or loopback address:
//     the name is looked up once, the answer is checked, and the connection goes to that very answer
//   - never to this line's own public address: from the inside that can be the router's own pages
//   - only web ports (80, 443); no UDP
//   - a few connections per visitor and in all; new connections per second per visitor and in all
//   - one byte rate for everybody together, so the line stays usable
//   - too many refused connections in a short time switch it off for a while, and tell the owner
// Every connection is written to the log: time, visitor's address, destination.
//   node proxy/server.mjs        PORT (8080), ORIGINS (comma separated), NOTIFY_URL (an ntfy topic, optional)
import http from "node:http";
import { fileURLToPath } from "node:url";
import { server as wisp, logging, packet } from "@mercuryworkshop/wisp-js/server";

// the socket class is not among the package's exports; it sits next to the server entry
const { NodeTCPSocket } = await import(new URL("../server/net.mjs", import.meta.resolve("@mercuryworkshop/wisp-js/server")));

export const DEFAULTS = {
  origins: ["https://bash.colombus.fun"],
  ports: [80, 443],
  socketsPerClient: 4,                // browser tabs of one visitor
  sockets: 150,                       // tabs of everybody
  streamsPerSocket: 32, streamsPerHost: 12,
  clientBurst: 40, clientPerSec: 2,   // new connections of one visitor
  allBurst: 120, allPerSec: 8,        // new connections of everybody: far below what a provider calls a scan
  downBytesPerSec: 1_000_000, upBytesPerSec: 250_000,
  tripAfter: 600, tripWindowMs: 600_000, tripForMs: 1_800_000,
  notify: null,                       // (text) => void
  log: (line) => console.log(`${new Date().toISOString()} ${line}`),
  allowLoopback: false,               // for the tests only: their target runs on this computer
  self: null,                         // () => this line's public address, or "" when unknown
};

const bucket = (burst, perSec) => {
  let n = burst, at = Date.now();
  return () => { const now = Date.now(); n = Math.min(burst, n + (now - at) / 1000 * perSec); at = now; if (n < 1) return false; n--; return true; };
};
// everybody's bytes through one gate: each piece waits until the ones before it have had their time
const pacer = (bytesPerSec) => {
  let free = 0;
  return (n) => { const now = Date.now(); free = Math.max(free, now) + n / bytesPerSec * 1000; const wait = free - now - 50; return wait > 0 ? new Promise((r) => setTimeout(r, wait)) : null; };
};

// Every new connection of a visitor passes here before anything is looked up or opened: the relay that took the
// visitor in left its gate on the socket class it gave the connection.
const create = wisp.ServerConnection.prototype.create_stream;
wisp.ServerConnection.prototype.create_stream = function (id, type, hostname, port) {
  // The name is a stranger's text. One that cannot be a host name goes no further (not to the resolver, not into
  // wisp-js's own log lines), and what is logged of it here cannot draw a second line.
  const name = String(hostname), valid = /^[A-Za-z0-9.:[\]-]{1,255}$/.test(name);
  const why = this.TCPSocket.gate?.(`${valid ? name : name.slice(0, 80).replace(/[^\w.:[\]-]/g, "?")}:${port}`, valid);
  if (why) return void this.send_close_packet(id, why === "name" ? packet.close_reasons.InvalidInfo : packet.close_reasons.ConnThrottled);
  return create.call(this, id, type, hostname, port);
};

/** -> { upgrade(req, socket, head), request(req, res), stats() } for a node:http server. One per process: wisp-js keeps its options in one place. */
export function createRelay(config = {}) {
  const cfg = { ...DEFAULTS, ...config };
  Object.assign(wisp.options, {
    port_whitelist: cfg.ports, allow_direct_ip: false, allow_private_ips: false, allow_loopback_ips: cfg.allowLoopback,
    allow_udp_streams: false, stream_limit_total: cfg.streamsPerSocket, stream_limit_per_host: cfg.streamsPerHost,
    dns_result_order: "ipv4first",
  });
  logging.set_level(logging.WARN);

  const clients = new Map();          // visitor's address -> { ip, sockets, take, seen }
  const all = bucket(cfg.allBurst, cfg.allPerSec), down = pacer(cfg.downBytesPerSec), up = pacer(cfg.upBytesPerSec);
  let sockets = 0, refused = 0, windowAt = Date.now(), offUntil = 0;

  const refuse = (client, why, to) => {
    cfg.log(`${client.ip} REFUSED ${why} ${to}`);
    const now = Date.now();
    if (now - windowAt > cfg.tripWindowMs) { windowAt = now; refused = 0; }
    if (++refused > cfg.tripAfter && now >= offUntil) {
      offUntil = now + cfg.tripForMs; refused = 0;
      const text = `bash.colombus.fun: the internet relay switched itself off for ${Math.round(cfg.tripForMs / 60000)} minutes: more than ${cfg.tripAfter} refused connections in ${Math.round(cfg.tripWindowMs / 60000)} minutes, the last from ${client.ip}`;
      cfg.log("OFF " + text);
      try { cfg.notify?.(text); } catch { /* the relay matters more than the message */ }
    }
  };

  // what create_stream (below) asks for every new connection of this relay's visitors: "" or why not
  const gate = (client, to, valid) => {
    const why = Date.now() < offUntil ? "off" : !valid ? "name" : !client.take() ? "rate" : !all() ? "rate-all" : "";
    if (why && why !== "off") refuse(client, why, to);
    if (!why) cfg.log(`${client.ip} ${to}`);
    return why;
  };
  const socketFor = (client) => class extends NodeTCPSocket {
    static gate = (to, valid) => gate(client, to, valid);
    // Paced at the socket itself: what is not read yet waits in the kernel. Holding it back after wisp-js has queued
    // it loses the rest of a download, because wisp-js empties its queue when the far side closes.
    async connect(ip) {
      if (ip === cfg.self?.()) throw new Error("this line's own address");      // here, not at the lookup: wisp-js remembers lookups
      await super.connect(ip);
      const s = this.socket;
      s?.on("data", (d) => { const wait = down(d.length); if (wait) { s.pause(); wait.then(() => s.resume()); } });
    }
    async send(data) { await up(data.length); return super.send(data); }
  };

  const deny = (socket, status, text) => { socket.end(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`); };
  return {
    stats: () => ({ sockets, clients: clients.size, off: Date.now() < offUntil }),
    request(req, res) { res.writeHead(404, { "Content-Type": "text/plain" }).end("a WebSocket relay; nothing to read here\n"); },
    upgrade(req, socket, head) {
      socket.on("error", () => {});      // a visitor who hangs up mid-handshake must not end the process
      // behind the site's nginx, which is the only one that reaches this port: it passes the visitor's address on
      const ip = String(req.headers["x-real-ip"] || socket.remoteAddress || "?").slice(0, 64).replace(/[^0-9a-fA-F:.]/g, "?");
      if (new URL(req.url, "http://x").pathname !== "/wisp/") return deny(socket, 404, "Not Found");
      if (!cfg.origins.includes(req.headers.origin)) return deny(socket, 403, "Forbidden");
      const now = Date.now();
      for (const [key, c] of clients) if (!c.sockets && now - c.seen > 600_000) clients.delete(key);      // a visitor who left; coming back at once does not refill the bucket
      const client = clients.get(ip) || { ip, sockets: 0, take: bucket(cfg.clientBurst, cfg.clientPerSec), seen: now };
      if (now < offUntil || sockets >= cfg.sockets || client.sockets >= cfg.socketsPerClient) return deny(socket, 503, "Service Unavailable");
      clients.set(ip, client);
      client.sockets++; sockets++; client.seen = now;
      socket.once("close", () => { client.sockets--; sockets--; client.seen = Date.now(); });
      wisp.routeRequest(req, socket, head, { TCPSocket: socketFor(client) });
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const env = process.env, topic = env.NOTIFY_URL;
  // this line's public address, as Cloudflare sees it: asked again every 10 minutes (every minute while it is not
  // known), the last answer kept
  let self = "";
  const ask = () => fetch("https://1.1.1.1/cdn-cgi/trace", { signal: AbortSignal.timeout(10000) }).then((r) => r.text())
    .then((t) => { self = /^ip=([\d.]+)$/m.exec(t)?.[1] || self; }, () => {}).finally(() => setTimeout(ask, self ? 600_000 : 60_000).unref());
  await ask();
  const relay = createRelay({
    ...(env.ORIGINS ? { origins: env.ORIGINS.split(",").map((s) => s.trim()).filter(Boolean) } : {}),
    self: () => self,
    notify: topic ? (text) => { fetch(topic, { method: "POST", body: text, signal: AbortSignal.timeout(10000) }).catch(() => {}); } : null,
  });
  process.on("unhandledRejection", (e) => console.error("unhandled:", e));      // one visitor's broken stream must not end everybody's
  const server = http.createServer(relay.request);
  server.on("upgrade", relay.upgrade);
  server.listen(+(env.PORT || 8080), "0.0.0.0", () => console.log(`${new Date().toISOString()} relay on :${server.address().port}, own address ${self ? "known" : "UNKNOWN"}`));
}
