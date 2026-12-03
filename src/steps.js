// The debugger's rules for stops: which stop the page shows and which it sends on, the reply line, where a
// breakpoint sits, which file of ~/project a stop is in, and look-back through the stops already taken.
// Pure functions, so they run under Node in the tests (tests/steps.test.mjs).
// A stop's text (src, cmd) and its dump come from the visitor's script: nothing here throws on them or builds HTML.

import { okPath } from "./project.js";
import { PROJECT } from "./shell.js";

export const HISTORY_MAX = 1000, HISTORY_BYTES = 16 << 20;

const apply = (vars, diff) => { for (const [name, v] of diff) v === null ? vars.delete(name) : vars.set(name, v); };

/** Look-back: the stops of one session, oldest first. Each keeps only the variables whose JSON (flags and value)
 *  differs from the stop before (a name that is gone as null); a base Map holds the state before the oldest kept stop.
 *  After a push, while length > HISTORY_MAX, or while the JSON length of the kept changes is over HISTORY_BYTES and
 *  length > 1, the oldest is folded into the base and `dropped` grows.
 *  Indices shift when a stop is dropped: the page holds `dropped + i`, and at() of a stop that is gone gives null. */
export class History {
  #base = new Map();      // the values before the oldest kept stop
  #last = new Map();      // name -> JSON of its entry at the newest stop, to find what changed
  #list = [];             // { stop, diff: Map<name, entry | null>, cut, bytes }
  #bytes = 0;
  #dropped = 0;

  /** vars: Map from parseDeclare. cut: parseDeclare's cut OR the dump file's size > DUMP_MAX: a read that ends on a
   *  newline looks whole to the reader, so only the caller, who knows the size, can say the rest is missing.
   *  -> the new length */
  push(stop, vars, cut = false) {
    const diff = new Map(), last = new Map();
    let bytes = 0;
    for (const [name, v] of vars) {
      const json = JSON.stringify(v);
      last.set(name, json);
      if (this.#last.get(name) !== json) { diff.set(name, v); bytes += name.length + json.length; }
    }
    for (const name of this.#last.keys()) if (!last.has(name)) { diff.set(name, null); bytes += name.length + 4; }
    this.#last = last;
    this.#list.push({ stop, diff, cut: !!cut, bytes });
    this.#bytes += bytes;
    while (this.#list.length > HISTORY_MAX || (this.#bytes > HISTORY_BYTES && this.#list.length > 1)) {
      const old = this.#list.shift();
      apply(this.#base, old.diff);
      this.#bytes -= old.bytes;
      this.#dropped++;
    }
    return this.#list.length;
  }

  get length() { return this.#list.length; }
  get dropped() { return this.#dropped; }

  /** -> { stop, vars: Map, changed: Set<name>, cut } with the values as they were at stop i, or null when there is no
   *  stop i. changed: the names that differ from the stop before; a name in changed but not in vars was gone. */
  at(i) {
    if (!Number.isInteger(i) || i < 0 || i >= this.#list.length) return null;
    const vars = new Map(this.#base);
    for (let j = 0; j <= i; j++) apply(vars, this.#list[j].diff);
    const { stop, diff, cut } = this.#list[i];
    return { stop, vars, changed: new Set(diff.keys()), cut };
  }
}

/** The reply line: reply("x") -> "x"; any other mode -> the mode, then every breakpoint line of every file, once, in
 *  ascending order ("c 3 11"). bps: Map<path, Set<line>>. Only whole positive numbers go on the wire. */
export function reply(mode, bps) {
  if (mode === "x") return "x";
  const lines = new Set();
  for (const set of bps?.values() ?? []) for (const n of set) if (Number.isSafeInteger(n) && n > 0) lines.add(n);
  return [mode, ...[...lines].sort((a, b) => a - b)].join(" ");
}

/** What the page does with a stop. intent: { sess, mode: "s"|"n"|"o"|"c"|"x", from: the stop the mode was chosen at, bps }.
 *  prev: the stop shown last, or null.  -> null (show it) | the reply that sends it on unseen.
 *  The hook only knows lines, not files: a breakpoint's line in another file comes here and is sent on.
 *  Without prev or from (the first stop) the stop is shown. */
export function decide(stop, prev, intent) {
  const { sess, mode, from, bps } = intent;
  if (stop.sess !== sess || mode === "x") return "x";      // another session is a debug inside the debugged script
  // bash stops once on entering a function, at its own line with the caller's command
  if (mode === "s" && prev && stop.pid === prev.pid && stop.depth > prev.depth && stop.cmd === prev.cmd) return reply("s", bps);
  if (bps?.get(stop.path)?.has(stop.line)) return null;
  if (mode === "c") return reply("c", bps);
  if (mode === "n" && stop.depth > from?.depth) return reply("n", bps);
  if (mode === "o" && stop.depth >= from?.depth) return reply("o", bps);
  return null;
}

const NO_COMMAND = new Set(["done", "fi", "esac", "then", "else", "do", "{", "}", ";;"]);

/** The line a click on line `line` sets a breakpoint on: the first line from `line` on whose trimmed text is not empty,
 *  not a comment, and not only one of: done fi esac then else do { } ;;  -> number | null */
export function bpLine(text, line) {
  if (!Number.isInteger(line) || line < 1) return null;
  const lines = text.split("\n");
  for (let i = line - 1; i < lines.length; i++) {
    const t = lines[i].trim();
    if (t && !t.startsWith("#") && !NO_COMMAND.has(t)) return i + 1;
  }
  return null;
}

/** bash's name of a file (BASH_SOURCE, or the script as typed) and the directory the session started in -> the path
 *  under PROJECT ("lib/a.sh"), or null when it is outside or does not pass okPath.
 *  `.` and `..` are resolved as text: through a symlink the kernel may have meant another file, but never one outside
 *  ~/project that this would name. */
export function toProject(src, cwd) {
  if (typeof src !== "string" || !src) return null;
  const full = src.startsWith("/") ? src : typeof cwd === "string" && cwd.startsWith("/") ? cwd + "/" + src : null;
  if (full === null) return null;
  const parts = [];
  for (const p of full.split("/")) if (p === "..") parts.pop(); else if (p && p !== ".") parts.push(p);
  const path = "/" + parts.join("/");
  if (!path.startsWith(PROJECT + "/")) return null;
  const rel = path.slice(PROJECT.length + 1);
  return okPath(rel) ? rel : null;
}
