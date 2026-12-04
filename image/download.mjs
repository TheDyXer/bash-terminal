// A download pinned by its SHA-256 (image/recipes.mjs): fetched to FILE.part, checked, and only then named FILE. A
// file that differs from its pin is deleted, so nothing unchecked ever lies under its final name.
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, renameSync, rmSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export const sha256 = async (file) => { const h = createHash("sha256"); for await (const c of createReadStream(file)) h.update(c); return h.digest("hex"); };

/** Generous limits: the largest pin (Arch Linux ARM, about 830 MB) takes 3 minutes on a 40 Mbit/s line. */
export async function fetchPinned(url, pin, file, { maxBytes = 2 * 1024 ** 3, timeoutMs = 3_600_000 } = {}) {
  let at = file;
  if (!existsSync(file)) {
    at = file + ".part";
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });      // the whole download, body included
      if (!r.ok) throw new Error(`GET ${url}: ${r.status} ${r.statusText}`);
      let n = 0;
      const capped = async function* (body) {
        for await (const c of body) { if ((n += c.length) > maxBytes) throw new Error(`GET ${url}: more than ${maxBytes} bytes, stopped`); yield c; }
      };
      await pipeline(Readable.fromWeb(r.body), capped, createWriteStream(at));
    } catch (e) {
      rmSync(at, { force: true });
      throw e.name === "TimeoutError" ? new Error(`GET ${url}: not done in ${timeoutMs / 1000} s, stopped`) : e;
    }
  }
  const got = await sha256(at);
  if (got !== pin) {
    rmSync(at, { force: true });
    throw new Error(`${file}: the file differs from its pin (SHA-256 ${got}, image/recipes.mjs pins ${pin}); it was deleted. `
      + "A new pin is the owner's decision, after the signature check in the README.");
  }
  if (at !== file) renameSync(at, file);
}
