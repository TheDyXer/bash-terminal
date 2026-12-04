// The distro images the tests boot: every out/*.erofs, or the paths in BASH_IMAGES (comma-separated).
import { readdirSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";

/** -> [{ name, path }], name = the file name without .erofs */
export function images() {
  const out = fileURLToPath(new URL("../out/", import.meta.url));
  const paths = process.env.BASH_IMAGES
    ? process.env.BASH_IMAGES.split(",").filter(Boolean)
    : readdirSync(out).filter((f) => f.endsWith(".erofs")).sort().map((f) => out + f);
  return paths.map((path) => ({ name: basename(path, ".erofs"), path }));
}
