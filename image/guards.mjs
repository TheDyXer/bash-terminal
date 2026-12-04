// What image/build.mjs lets in from the build guest, where a package's install script ran as root: tests/guards.test.mjs
// tries each with hostile input.
import { lstatSync, readdirSync } from "node:fs";

const MiB = 1048576;

/** an address the build guest may not reach: this PC, its LAN, or anything that is not an IPv4 dotted quad in its
 * canonical form (inet_aton reads 0177.0.0.1, 0x7f.0.0.1 and 127.1 as 127.0.0.1) */
export const local = (ip) => {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip), a = +m?.[1], b = +m?.[2];
  return !m || m.slice(1).some((o) => +o > 255 || (o.length > 1 && o[0] === "0"))
    || a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b < 32)
    || (a === 192 && b === 168) || (a === 100 && b >= 64 && b < 128) || (a === 198 && (b === 18 || b === 19));
};

// What the guest printed as the image's package list (it goes into a committed file): one "name version" (dpkg,
// pacman) or "name-version" (apk, rpm) per line, the version starting with a digit; nothing else.
const PACKAGE = /^[A-Za-z0-9][A-Za-z0-9+._@:-]*[\t ]\d[A-Za-z0-9+._~:^-]*$|^[A-Za-z0-9][A-Za-z0-9+._@-]*-\d[A-Za-z0-9+._~^-]*$/;
export function packageList(id, text) {
  const lines = text.trimEnd().split("\n");
  const bad = !text.trim() ? "it is empty" : text.length > MiB ? `${text.length} bytes` : lines.length > 20000 ? `${lines.length} lines`
    : lines.find((l) => l.length > 256 || !PACKAGE.test(l));
  if (bad !== undefined) throw new Error(`${id}: the package list is not a list of packages: ${printable(JSON.stringify(bad.slice(0, 200)))}`);
  return lines.join("\n") + "\n";
}

// The guest wrote the stage folder as root. The host takes only ID.tar from it, and only as a plain file of its own:
// a link planted there would make the host read (and pack) a file of this PC's instead.
export function stagedTar(id, dir, max = 4 * 1024 * MiB) {
  const name = `${id}.tar`, found = readdirSync(dir), s = lstatSync(dir + name, { throwIfNoEntry: false });
  const what = !s ? "missing" : s.isSymbolicLink() ? "a link" : !s.isFile() ? "not a file" : s.nlink !== 1 ? `a file with ${s.nlink} names (a hard link)`
    : s.size > max ? `${s.size} bytes, more than ${max}` : "";
  if (what || found.length !== 1) throw new Error(`${id}: the stage folder must hold ${name} alone, as a plain file; it holds ${printable(JSON.stringify(found))}${what ? `, and ${name} is ${what}` : ""}`);
  return dir + name;
}

/** the guest's text, fit for the build's terminal: no control characters but newline and tab */
export const printable = (s) => s.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
