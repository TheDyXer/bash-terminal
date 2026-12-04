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

// The image is public: no account keeps a password or its hash (shadow(5): "!", "*", "!*" and "!!" are no password;
// a "!" before a hash only locks it), passwd has none in its second field, gshadow has no group password, and the
// backups the account tools left (the state before their last edit) are gone, and so are old passwords
// (etc/security/opasswd: missing or empty). Shell text for the build guest, with $R the image's tree. A bad line is
// named by its number, and by its account name only when that looks like a name: "7:?" for any other (no name, a line
// without a colon, a name that could be a hash). An empty line holds nothing. Each file is a plain file, not a link
// (gshadow may be missing): some awks skip a folder without failing, and a link could point out of the image.
export const ACCOUNTS = `for f in shadow passwd gshadow; do [ ! -L $R/etc/$f ] || { echo "shadow, passwd or gshadow is a link"; exit 1; }; done
      [ -f $R/etc/shadow ] && [ -f $R/etc/passwd ] && { [ -f $R/etc/gshadow ] || [ ! -e $R/etc/gshadow ]; } || { echo "shadow, passwd or gshadow is not a file"; exit 1; }
      [ ! -L $R/etc/security/opasswd ] && [ ! -s $R/etc/security/opasswd ] || { echo "etc/security/opasswd is not empty (old passwords)"; exit 1; }
      s=$(awk -F: 'NF && $2 !~ /^(!|[*]|![*]|!!)$/ { print NR ":" (NF > 1 && $1 ~ /^[a-z_][a-z0-9_.-]*$/ ? $1 : "?") }' $R/etc/shadow)
      p=$(awk -F: 'NF && $2 != "x" { print NR ":" (NF > 1 && $1 ~ /^[a-z_][a-z0-9_.-]*$/ ? $1 : "?") }' $R/etc/passwd)
      g=$(if [ -f $R/etc/gshadow ]; then awk -F: 'NF && $2 != "" && $2 !~ /^(!|[*]|![*]|!!)$/ { print NR ":" (NF > 1 && $1 ~ /^[a-z_][a-z0-9_.-]*$/ ? $1 : "?") }' $R/etc/gshadow; fi)
      rm -f $R/etc/passwd- $R/etc/shadow- $R/etc/group- $R/etc/gshadow- $R/etc/subuid- $R/etc/subgid-
      b=$(find $R/etc -maxdepth 1 -name '*-')
      [ -z "$s$p$g$b" ] || { echo "a password or a backup in the image: shadow [$s] passwd [$p] gshadow [$g] backups [$b]" | tr '\\n' ' '; exit 1; }
      echo "no password in shadow, passwd or gshadow; no backups"`;

/** Whether build.mjs may take an image: tests/gonogo.test.mjs takes the pass out of out/ID.json when a run starts and
 *  writes it with the image's SHA-256 when the run passes. header: readHeader() of the image (null: none); record: the
 *  parsed out/ID.json (null: none or unreadable); sha256: of the image's bytes. -> "" or why not */
export function passed(header, record, sha256) {
  if (!record) return "it has no go/no-go record (out/ID.json)";
  if (!header || record.image !== header.id) return "its go/no-go record is of another image";
  if (!(record.ready > 0)) return "its last go/no-go run did not pass, or did not finish";
  return record.sha256 === sha256 ? "" : "its pass is of other bytes";
}

/** the guest's text, fit for the build's terminal: no control characters but newline and tab */
export const printable = (s) => s.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, "");
