// A static file server for local testing: Range requests (the disk image is read in pieces) and the
// cross-origin isolation headers the site's nginx sends. Not used in production.
//   node tools/serve.mjs [port] [/url/prefix=dir ...]     default: 8790, the built site in dist/site
import { createServer } from "node:http";
import { createReadStream, statSync } from "node:fs";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".wasm": "application/wasm",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8",
  ".webmanifest": "application/manifest+json", ".sh": "text/plain; charset=utf-8" };

// the same policy as the site's nginx: keep the two alike, so the tests run under it. The two http: addresses are the
// visitor's own computer, for a local LLM (Hints): nothing else outside this site can be reached
const CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; connect-src 'self' blob: data: http://127.0.0.1:* http://localhost:*; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** onServe(path, bytes): called for every answer with a body, so a test can count what a page load costs. */
export function serve(port, mounts, onServe = () => {}) {
  // longest prefix first, so "/" is the fallback
  const table = Object.entries(mounts).map(([prefix, dir]) => [prefix.endsWith("/") ? prefix : prefix + "/", resolve(dir)]).sort((a, b) => b[0].length - a[0].length);
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, "http://x").pathname);
    const hit = table.find(([prefix]) => (path + "/").startsWith(prefix) || path.startsWith(prefix));
    if (!hit) return void res.writeHead(404).end();
    let file = join(hit[1], normalize(path.slice(hit[0].length - 1)));
    if (!file.startsWith(hit[1])) return void res.writeHead(403).end();
    let st;
    try { st = statSync(file); if (st.isDirectory()) { file = join(file, "index.html"); st = statSync(file); } } catch { return void res.writeHead(404).end("not found"); }
    const head = {
      // the kernel is WebAssembly under a .bin name (see build.mjs); the browser compiles it only with this type
      "Content-Type": path.endsWith("/kernel.bin") ? "application/wasm" : TYPES[extname(file)] || "application/octet-stream", "Accept-Ranges": "bytes", "Cache-Control": "no-cache",
      "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp", "ETag": `"${st.size}-${st.mtimeMs | 0}"`,
      "Content-Security-Policy": CSP, "X-Content-Type-Options": "nosniff",
    };
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || "");
    if (m && (m[1] || m[2])) {
      const start = m[1] ? +m[1] : Math.max(0, st.size - +m[2]), end = m[1] && m[2] ? Math.min(+m[2], st.size - 1) : st.size - 1;
      if (start > end || start >= st.size) return void res.writeHead(416, { "Content-Range": `bytes */${st.size}` }).end();
      res.writeHead(206, { ...head, "Content-Range": `bytes ${start}-${end}/${st.size}`, "Content-Length": end - start + 1 });
      if (req.method !== "HEAD") onServe(path, end - start + 1);
      return void (req.method === "HEAD" ? res.end() : createReadStream(file, { start, end }).pipe(res));
    }
    res.writeHead(200, { ...head, "Content-Length": st.size });
    if (req.method !== "HEAD") onServe(path, st.size);
    req.method === "HEAD" ? res.end() : createReadStream(file).pipe(res);
  });
  return new Promise((ok) => server.listen(port, "127.0.0.1", () => ok(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [port = "8790", ...pairs] = process.argv.slice(2);
  const root = fileURLToPath(new URL("../", import.meta.url));
  const mounts = pairs.length ? Object.fromEntries(pairs.map((p) => p.split("="))) : { "/": root + "dist/site" };
  const server = await serve(+port, mounts);
  // the terminal's internet, as on the live site: the relay on /wisp/, for pages of this address only
  const { createRelay } = await import("../proxy/server.mjs");
  server.on("upgrade", createRelay({ origins: [`http://127.0.0.1:${port}`, `http://localhost:${port}`] }).upgrade);
  console.log(`http://127.0.0.1:${port}/`, mounts);
}
