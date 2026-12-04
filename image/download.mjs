// A download pinned by its SHA-256 (image/recipes.mjs): fetched to FILE.part, checked, and only then named FILE. A
// file that differs from its pin is deleted, so nothing unchecked ever lies under its final name.
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, renameSync, rmSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

export const sha256 = async (file) => { const h = createHash("sha256"); for await (const c of createReadStream(file)) h.update(c); return h.digest("hex"); };

export async function fetchPinned(url, pin, file) {
  let at = file;
  if (!existsSync(file)) {
    at = file + ".part";
    const r = await fetch(url);
    if (!r.ok) throw new Error(`GET ${url}: ${r.status} ${r.statusText}`);
    await pipeline(Readable.fromWeb(r.body), createWriteStream(at));
  }
  const got = await sha256(at);
  if (got !== pin) {
    rmSync(at, { force: true });
    throw new Error(`${file}: the file differs from its pin (SHA-256 ${got}, image/recipes.mjs pins ${pin}); it was deleted. `
      + "A new pin is the owner's decision, after the signature check in the README.");
  }
  if (at !== file) renameSync(at, file);
}
