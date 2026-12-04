// The relay's limits, with unkernel's own Wisp client (the one the page uses): node --test tests/proxy.test.mjs
// One relay per process (wisp-js keeps its options in one place), so each case sets the relay up anew, in turn.
import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { fileURLToPath } from "node:url";
import { createKernel, wispBackend } from "unkernel";
import { createRelay, DEFAULTS } from "../proxy/server.mjs";

const ORIGIN = "http://test.local";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const listen = (server) => new Promise((ok) => server.listen(0, "127.0.0.1", () => ok(server.address().port)));
const servers = [];
after(() => { for (const s of servers) { s.closeAllConnections?.(); s.close(); } setTimeout(() => process.exit(0), 200).unref(); });

// what the relay would reach if it let us: a web server on this computer
const target = http.createServer((req, res) => {
  if (req.url === "/big") return void res.end(Buffer.alloc(300_000, 97));
  res.end("target says hi");
});
servers.push(target);
const TARGET = await listen(target);

async function relay(config) {
  const lines = [], r = createRelay({ origins: [ORIGIN], ports: [TARGET], log: (l) => lines.push(l), ...config });
  const server = http.createServer(r.request);
  server.on("upgrade", r.upgrade);
  servers.push(server);
  const port = await listen(server);
  return { r, lines, port, url: `ws://127.0.0.1:${port}/wisp/`, client: (headers = { Origin: ORIGIN }) => wispBackend(`ws://127.0.0.1:${port}/wisp/`, { headers }) };
}
/** One GET through the relay -> { body, error, ms } once the connection is over. A refused one has no body: the client
 *  cannot tell earlier, Wisp has no answer to a connect. */
function get(backend, host, port, path = "/") {
  return new Promise((done) => {
    const t0 = Date.now(), out = { body: "", error: null, ms: 0 }, dec = new TextDecoder();
    const timer = setTimeout(() => { out.error = new Error("no answer in 15 s"); done(out); }, 15000);
    const c = backend.connect({ host, port }, {
      onConnect() { c.write(new TextEncoder().encode(`GET ${path} HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`)); },
      onData(d) { out.body += dec.decode(d, { stream: true }); },
      onEnd() {}, onDrain() {},
      onClose(error) { clearTimeout(timer); out.error = error; out.ms = Date.now() - t0; done(out); },
    });
  });
}
/** The status line of a WebSocket handshake made by hand. */
const handshake = (port, path, headers) => new Promise((ok, bad) => {
  const req = http.request({ port, host: "127.0.0.1", path, headers: { Connection: "Upgrade", Upgrade: "websocket", "Sec-WebSocket-Version": "13", "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==", ...headers } });
  req.on("response", (res) => { ok(res.statusCode); res.resume(); });
  req.on("upgrade", (res, socket) => { ok(res.statusCode); socket.destroy(); });
  req.on("error", bad);
  req.end();
});

test("only the site's own pages, on the one path", async () => {
  const { port } = await relay({ allowLoopback: true });
  assert.equal(await handshake(port, "/wisp/", { Origin: "https://evil.example" }), 403);
  assert.equal(await handshake(port, "/wisp/", {}), 403);
  assert.equal(await handshake(port, "/wisp/127.0.0.1:" + TARGET, { Origin: ORIGIN }), 404);      // wisp-js's old "wsproxy" way in
  assert.equal(await handshake(port, "/", { Origin: ORIGIN }), 404);
  assert.equal(await handshake(port, "/wisp/", { Origin: ORIGIN }), 101);
  assert.equal((await fetch(`http://127.0.0.1:${port}/wisp/`)).status, 404);      // a plain request gets nothing
});

test("with loopback allowed (tests only) a name on an allowed port is reached: the refusals below are the policy's", async () => {
  const { client, lines } = await relay({ allowLoopback: true });
  const c = client(), a = await get(c, "localhost", TARGET);
  assert.ok(a.body.includes("target says hi"), JSON.stringify(a));
  assert.ok(lines.some((l) => l.endsWith(` localhost:${TARGET}`)), "the connection is in the log: " + lines);
  // a port that is not on the list, an address as numbers
  assert.equal((await get(c, "localhost", TARGET + 1)).body, "");
  assert.equal((await get(c, "127.0.0.1", TARGET)).body, "");
  c.close();
});

test("never to this computer or the home network, whatever name points there", async () => {
  const { client, lines } = await relay({});
  const c = client();
  for (const host of ["localhost", "127.0.0.1", "0.0.0.0", "[::1]", "192.168.1.10", "10.0.0.1", "169.254.169.254"]) {
    const a = await get(c, host, TARGET);
    assert.equal(a.body, "", `${host} answered`);
    assert.ok(a.error, `${host}: the connection was not refused`);
  }
  // a name is a stranger's text: it must not be able to write a line of its own into the log
  const warn = console.warn, warned = [];
  console.warn = (...a) => warned.push(a.join(" "));      // wisp-js's own log lines
  try { await get(c, "evil.example\n2026-01-01T00:00:00Z 9.9.9.9 forged.example", TARGET); } finally { console.warn = warn; }
  assert.ok(lines.every((l) => !/[\r\n]/.test(l)), "a name put a line break into the log");
  assert.ok(lines.some((l) => l.includes("REFUSED name evil.example?2026")), "the odd name is in the log, made harmless: " + lines.slice(-2));
  assert.ok(warned.every((w) => !w.includes("forged")), "the odd name reached wisp-js's log: " + warned);
  c.close();
});

test("never to the line's own public address", async () => {
  const { client } = await relay({ allowLoopback: true, self: () => "127.0.0.1" });      // loopback plays the public address here
  const c = client(), a = await get(c, "localhost", TARGET);
  assert.equal(a.body, "");
  assert.ok(a.error);
  c.close();
});

test("new connections per visitor are limited, and a flood switches the relay off and tells the owner", async () => {
  const told = [];
  const { client, lines, r, port } = await relay({ allowLoopback: true, clientBurst: 3, clientPerSec: 0, tripAfter: 4, notify: (t) => told.push(t) });
  const c = client();
  for (let i = 0; i < 3; i++) assert.match((await get(c, "localhost", TARGET)).body, /target says hi/, `connection ${i + 1} of the burst`);
  for (let i = 0; i < 4; i++) assert.equal((await get(c, "localhost", TARGET)).body, "", "past the burst");
  assert.equal(lines.filter((l) => l.includes(" REFUSED rate ")).length, 4);
  assert.equal(r.stats().off, false);
  assert.equal((await get(c, "localhost", TARGET)).body, "");      // the fifth refusal trips it
  assert.equal(r.stats().off, true);
  assert.equal(told.length, 1);
  assert.match(told[0], /switched itself off/);
  assert.equal(await handshake(port, "/wisp/", { Origin: ORIGIN }), 503);      // and no new visitor gets in meanwhile
  c.close();
});

test("everybody together: the second budget", async () => {
  const { client, lines } = await relay({ allowLoopback: true, allBurst: 2, allPerSec: 0 });
  const c = client();
  assert.match((await get(c, "localhost", TARGET)).body, /target says hi/);
  assert.match((await get(c, "localhost", TARGET)).body, /target says hi/);
  assert.equal((await get(c, "localhost", TARGET)).body, "");
  assert.ok(lines.some((l) => l.includes(" REFUSED rate-all ")));
  c.close();
});

test("tabs per visitor are limited", async () => {
  const { port } = await relay({ socketsPerClient: 1 });
  const first = new WebSocket(`ws://127.0.0.1:${port}/wisp/`, { headers: { Origin: ORIGIN } });
  await new Promise((ok, bad) => { first.onopen = ok; first.onerror = bad; });
  assert.equal(await handshake(port, "/wisp/", { Origin: ORIGIN }), 503);
  assert.equal(await handshake(port, "/wisp/", { Origin: ORIGIN, "X-Real-IP": "203.0.113.9" }), 101);      // another visitor
  first.close();
  await sleep(200);
  assert.equal(await handshake(port, "/wisp/", { Origin: ORIGIN }), 101);
});

test("the shared download limit is 1.5 MB per second for all visitors together, the upload limit 250 kB", () => {
  assert.equal(DEFAULTS.downBytesPerSec, 1_500_000);
  assert.equal(DEFAULTS.upBytesPerSec, 250_000);
});

test("bytes are paced", async () => {
  const { client } = await relay({ allowLoopback: true, downBytesPerSec: 200_000 });
  const c = client(), a = await get(c, "localhost", TARGET, "/big");
  assert.ok(a.body.length >= 300_000, `got ${a.body.length} bytes`);
  assert.ok(a.ms > 1000, `300 kB at 200 kB/s took only ${a.ms} ms`);
  c.close();
});

test("the real thing: curl in the Debian guest reaches the internet through the relay, and not this computer", async (t) => {
  if (!(await fetch("https://example.com/", { signal: AbortSignal.timeout(8000) }).then((r) => r.ok, () => false))) return t.skip("no internet here");
  const { url, lines } = await relay({ ports: [80, 443] });
  const vm = await createKernel({ distro: fileURLToPath(new URL("../out/debian.erofs", import.meta.url)), memoryMiB: 512, net: wispBackend(url, { headers: { Origin: ORIGIN } }) });
  try {
    const sh = async (cmd) => { const r = await vm.exec("bash", ["-c", cmd]); return (r.stdout + r.stderr).trim() + ` [${r.exitCode}]`; };
    assert.match(await sh("curl -sS -m 30 -o /dev/null -w '%{http_code}' https://example.com/"), /^200 \[0\]$/);
    assert.match(await sh("curl -sS -m 30 -o /dev/null -w '%{http_code}' http://example.com/"), /^200 \[0\]$/);
    assert.ok(lines.some((l) => l.endsWith(" example.com:443")) && lines.some((l) => l.endsWith(" example.com:80")), "both are in the log: " + lines);
    // the target on this computer listens, and the guest must not get to it by number or by name
    assert.doesNotMatch(await sh(`curl -sS -m 10 http://127.0.0.1:${TARGET}/ ; curl -sS -m 10 http://10.0.2.2:${TARGET}/ ; curl -sS -m 10 http://localhost.example.com:${TARGET}/`), /target says hi/);
    assert.doesNotMatch(await sh("curl -sS -m 10 https://example.com:8443/"), /\[0\]$/);      // not a web port
  } finally {
    vm.write("poweroff\n");
    await Promise.race([vm.exited, sleep(10000)]);
  }
});
