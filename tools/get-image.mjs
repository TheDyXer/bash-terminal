// npm run get-image: unkernel's Debian image for the installed unkernel version -> out/debian.erofs.
// fetchDistro() downloads it once from the GitHub release of that version and checks size and SHA-256.
// shortcut: the stock image, as unkernel ships it (no nano, vim, man or shellcheck; `sudo apt install` gets them).
// Build an image of our own (as cc-compiler's image/build.mjs does) when visitors miss tools on the first visit.
import { fetchDistro } from "unkernel";
import { copyFileSync, mkdirSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const out = fileURLToPath(new URL("../out/", import.meta.url));
mkdirSync(out, { recursive: true });
const path = await fetchDistro("debian");
copyFileSync(path, out + "debian.erofs");
console.log(`out/debian.erofs is ready (${(statSync(path).size / 1048576).toFixed(1)} MiB, from ${path})`);
