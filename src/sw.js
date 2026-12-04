// Service worker of bash.colombus.fun (the one of cc.colombus.fun, its sister site). Two jobs:
//   1. Keep what was downloaded. The disk image is read in pieces (HTTP Range), and a browser's own cache does
//      not keep such answers, so without this every visit would fetch the same megabytes again. Here each piece is
//      stored as fixed 256 KiB chunks (the loader's own unit) and a later request is answered from them. A small
//      image, fetched whole, is kept whole.
//   2. Work without a network after a visit: the page, its scripts and the kernel are kept too.
// Everything it touches is a GET to this site (the terminal's internet is a WebSocket, and analytics are left alone).
// Whatever goes wrong in here falls back to the plain network.
const VERSION = "v1";
const SHELL = `bash-shell-${VERSION}`, CHUNKS = `bash-image-${VERSION}`;
const CHUNK = 262144;
const IMAGE = /^\/img\/(@DISTROS@)-[0-9a-f]+\.bin$/;      // a distro's disk image: build.mjs writes the ids of DISTROS (src/distros.js) in
const kind = (path) => IMAGE.exec(path)?.[1];
const FIXED = /^\/(b\/[0-9a-f]+\/|vendor\/unkernel-[^/]+\/)/;      // the version is in the path: what is stored never goes stale

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith("bash-") && name !== SHELL && name !== CHUNKS) await caches.delete(name);
  await self.clients.claim();
})()));

const chunkKey = (path, i) => `${path}?chunk=${i}`;
// which chunks are stored: asked once per image, then kept in memory, so a big request does not mean a look-up per chunk
const have = new Map();
async function stored(path) {
  if (!have.has(path)) {
    const cache = await caches.open(CHUNKS), set = new Set();
    for (const req of await cache.keys()) { const u = new URL(req.url); if (u.pathname === path && u.searchParams.has("chunk")) set.add(+u.searchParams.get("chunk")); }
    have.set(path, set);
  }
  return have.get(path);
}
// Chunks or the whole of an older image of the same distro are of no use to anyone; the other distros' stay. Only
// once the network has really answered for this path (200 or 206): a made-up address must not empty what is kept.
const tidied = new Set();
async function tidy(path) {
  if (tidied.has(path)) return;
  tidied.add(path);
  const cache = await caches.open(CHUNKS);
  for (const req of await cache.keys()) {
    const p = new URL(req.url).pathname;
    if (p !== path && kind(p) === kind(path)) { have.delete(p); await cache.delete(req); }
  }
}

async function image(request, url) {
  const m = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get("Range") || "");
  if (!m) return request.headers.has("Range") ? fetch(request) : whole(request, url.pathname);      // an open-ended range: not ours to split

  const start = +m[1], end = +m[2], path = url.pathname;
  const first = Math.floor(start / CHUNK), last = Math.floor(end / CHUNK);
  const set = await stored(path), cache = await caches.open(CHUNKS);
  let all = true;
  for (let i = first; i <= last && all; i++) all = set.has(i);
  if (all) {
    const parts = [];
    let total = 0, type = "application/octet-stream";
    for (let i = first; i <= last; i++) {
      const hit = await cache.match(chunkKey(path, i));
      if (!hit) { set.delete(i); return fromNetwork(request, path, start, end, set, cache); }      // the browser dropped it meanwhile
      total = +hit.headers.get("X-Total") || total;
      type = hit.headers.get("Content-Type") || type;
      parts.push(await hit.blob());
    }
    const body = new Blob(parts).slice(start - first * CHUNK, end + 1 - first * CHUNK);
    if (body.size === end - start + 1) {
      return new Response(body, { status: 206, statusText: "Partial Content", headers: {
        "Content-Type": type, "Content-Length": String(body.size), "Content-Range": `bytes ${start}-${end}/${total || "*"}`, "Accept-Ranges": "bytes",
        "Cross-Origin-Resource-Policy": "same-origin", "Cache-Control": "public, max-age=31536000, immutable", "X-From": "bash-chunks",
      } });
    }
  }
  return fromNetwork(request, path, start, end, set, cache);
}

// An image of 16 MiB or less is fetched whole, without a Range: kept whole, under its path. Only a complete 200 is
// stored (a body cut short makes cache.put fail).
async function whole(request, path) {
  const cache = await caches.open(CHUNKS), hit = await cache.match(path);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.status === 200) { await tidy(path).catch(() => {}); cache.put(path, response.clone()).catch(() => {}); }      // an older image of the same distro goes, as for chunks
  return response;
}

// the network's answer goes to the page as it arrives; a copy is cut into chunks and stored on the side
async function fromNetwork(request, path, start, end, set, cache) {
  const response = await fetch(request);
  const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get("Content-Range") || "");
  if (response.status !== 206 || !range || +range[1] !== start || !response.body) return response;
  await tidy(path).catch(() => {});
  const total = +range[3], type = response.headers.get("Content-Type") || "application/octet-stream";
  const [toPage, toStore] = response.body.tee();
  (async () => {
    const reader = toStore.getReader();
    let at = start, buf = [], bufLen = 0;       // `at`: the offset of the first byte in buf
    const put = async (bytes, i) => {
      await cache.put(chunkKey(path, i), new Response(bytes, { headers: { "Content-Type": type, "X-Total": String(total) } }));
      set.add(i);
    };
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf.push(value); bufLen += value.length;
      // a chunk is stored only whole: skip to the next boundary, then cut full chunks (the last one of the file may be short)
      for (;;) {
        const skip = (CHUNK - (at % CHUNK)) % CHUNK;
        const need = skip + Math.min(CHUNK, total - (at + skip));
        if (bufLen < need || need <= skip) break;
        const flat = new Uint8Array(bufLen);
        let o = 0;
        for (const b of buf) { flat.set(b, o); o += b.length; }
        await put(flat.slice(skip, need), (at + skip) / CHUNK);
        const rest = flat.subarray(need);
        buf = rest.length ? [rest] : []; bufLen = rest.length; at += need;
      }
    }
  })().catch(() => {});       // storage full or the download cut short: the page has its bytes, the next visit fetches again
  return new Response(toPage, { status: 206, statusText: response.statusText, headers: response.headers });
}

// kept for good once seen
async function fixed(request) {
  const cache = await caches.open(SHELL);
  const hit = await cache.match(request);
  if (hit) return hit;
  const response = await fetch(request);
  if (response.status === 200) cache.put(request, response.clone()).catch(() => {});
  return response;
}

// the page itself and the few files next to it: the network's copy when there is one, the kept copy when not
async function fresh(request) {
  const cache = await caches.open(SHELL);
  try {
    const response = await fetch(request);
    if (response.status === 200) cache.put(request, response.clone()).catch(() => {});
    return response;
  } catch (e) {
    const hit = await cache.match(request, { ignoreSearch: true });
    if (hit) return hit;
    throw e;
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request, url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin) return;
  const img = IMAGE.test(url.pathname);
  if (img && request.mode === "navigate") return;      // a link to an image (any site can make one): the network answers it
  const handler = img ? image(request, url) : FIXED.test(url.pathname) ? fixed(request)
    : request.mode === "navigate" || /^\/(icon\.svg|licenses\.html|version\.json)?$/.test(url.pathname) ? fresh(request) : null;
  if (handler) event.respondWith(handler.catch(() => fetch(request)));
});
