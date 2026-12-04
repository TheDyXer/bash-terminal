// The debugger's rules for stops: which stop the page shows and which it sends on, the reply line, where a
// breakpoint sits, which file of ~/project a stop is in, and look-back through the stops already taken.
// Pure functions, so they run under Node in the tests (tests/steps.test.mjs).
// A stop's text (src, cmd) and its dump come from the visitor's script: nothing here throws on them or builds HTML.

import { okPath } from "./project.js";
import { PROJECT } from "./shell.js";

export const HISTORY_MAX = 1000, HISTORY_BYTES = 16 << 20;

const EACH = 48;      // what an array element, an assoc entry or a local name costs in the heap beyond its text
const MODES = new Set(["s", "n", "o", "c"]);
const apply = (vars, diff) => { for (const [name, v] of diff) v === null ? vars.delete(name) : vars.set(name, v); };

/** Look-back: the stops of one session, oldest first. Each keeps only the variables whose JSON (flags and value)
 *  differs from the stop before (a name that is gone as null); a base Map holds the state before the oldest kept stop.
 *  After a push, while length > HISTORY_MAX, or while the bytes of the kept stops are over HISTORY_BYTES and length > 1,
 *  the oldest is folded into the base and `dropped` grows. A stop's bytes: the JSON length of its changes with their
 *  names, EACH more for every array element, the length of every string field of the stop (cmd, src, path …), and
 *  its locals (their lengths and EACH a name).
 *  Indices shift when a stop is dropped: the page holds `dropped + i`, and at() of a stop that is gone gives null. */
export class History {
  #base = new Map();      // the values before the oldest kept stop
  #last = new Map();      // name -> JSON of its entry at the newest stop, to find what changed
  #list = [];             // { stop, diff: Map<name, entry | null>, cut, locals, bytes }
  #bytes = 0;
  #dropped = 0;

  /** vars: Map from parseDeclare. cut: parseDeclare's cut OR the dump file's size > DUMP_MAX: a read that ends on a
   *  newline looks whole to the reader, so only the caller, who knows the size, can say the rest is missing.
   *  locals: the names local to the stopped function, an array of strings, or null.
   *  -> the new length; a stop that is not an object or vars that are not a Map are not kept */
  push(stop, vars, cut = false, locals = null) {
    if (!stop || typeof stop !== "object" || !(vars instanceof Map)) return this.#list.length;
    const diff = new Map(), last = new Map();
    let bytes = 0;
    for (const [name, v] of vars) {
      const json = JSON.stringify(v);
      last.set(name, json);
      if (this.#last.get(name) !== json) {
        diff.set(name, v);
        bytes += name.length + json.length + (Array.isArray(v?.value) ? v.value.length * EACH : 0);
      }
    }
    for (const name of this.#last.keys()) if (!last.has(name)) { diff.set(name, null); bytes += name.length + 4; }
    for (const x of Object.values(stop)) if (typeof x === "string") bytes += x.length;
    if (!Array.isArray(locals)) locals = null;
    for (const x of locals ?? []) bytes += EACH + (typeof x === "string" ? x.length : 0);
    this.#last = last;
    this.#list.push({ stop, diff, cut: !!cut, locals, bytes });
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

  /** -> { stop, vars: Map, changed: Set<name>, cut, locals } with the values as they were at stop i, or null when there
   *  is no stop i. changed: the names that differ from the stop before; a name in changed but not in vars was gone.
   *  stop, locals and the entries in vars are the history's own: read them, never change them. */
  at(i) {
    if (!Number.isInteger(i) || i < 0 || i >= this.#list.length) return null;
    const vars = new Map(this.#base);
    for (let j = 0; j <= i; j++) apply(vars, this.#list[j].diff);
    const { stop, diff, cut, locals } = this.#list[i];
    return { stop, vars, changed: new Set(diff.keys()), cut, locals };
  }
}

/** The reply line: reply("x") -> "x"; any other mode -> the mode, then every breakpoint line of every file, once, in
 *  ascending order ("c 3 11"). bps: Map<path, Set<line>>. Only whole positive numbers go on the wire, and a mode that
 *  is not one of s n o c gives "x": nothing else may reach the stopped script. */
export function reply(mode, bps) {
  if (!MODES.has(mode)) return "x";
  const lines = new Set();
  for (const set of bps instanceof Map ? bps.values() : []) {
    if (set instanceof Set) for (const n of set) if (Number.isSafeInteger(n) && n > 0) lines.add(n);
  }
  return [mode, ...[...lines].sort((a, b) => a - b)].join(" ");
}

/** What the page does with a stop. intent: { sess, mode: "s"|"n"|"o"|"c"|"x", from: the stop the mode was chosen at, bps }.
 *  prev: the last stop SEEN, shown or passed on, or null.  -> null (show it) | the reply that sends it on unseen.
 *  The hook only knows lines, not files: a breakpoint's line in another file comes here and is sent on.
 *  Without prev or from (the first stop) the stop is shown; so is a missing stop or intent. */
export function decide(stop, prev, intent) {
  if (!stop || !intent) return null;
  const { sess, mode, from, bps } = intent;
  if (stop.sess !== sess || mode === "x") return "x";      // another session is a debug inside the debugged script
  // bash stops once on entering a function: one deeper than the call it saw just before, with the caller's command.
  // Against the last stop seen, not the last shown, so r() { r; } shows r's own first command.
  if (mode === "s" && prev && stop.pid === prev.pid && stop.depth === prev.depth + 1 && stop.cmd === prev.cmd) return reply("s", bps);
  const here = bps instanceof Map ? bps.get(stop.path) : null;
  if (here instanceof Set && here.has(stop.line)) return null;
  if (mode === "c") return reply("c", bps);
  if (mode === "n" && stop.depth > from?.depth) return reply("n", bps);
  if (mode === "o" && stop.depth >= from?.depth) return reply("o", bps);
  return null;
}

const NO_COMMAND = new Set(["done", "fi", "esac", "then", "else", "do", "{", "}", ";;"]);

/** The line a click on line `line` sets a breakpoint on: the first line from `line` on whose trimmed text is not empty,
 *  not a comment, and not only one of: done fi esac then else do { } ;;  -> number | null */
export function bpLine(text, line) {
  if (typeof text !== "string" || !Number.isInteger(line) || line < 1) return null;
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
  const rel = inProject(src, cwd);
  return rel !== null && okPath(rel) ? rel : null;
}
/** As toProject, also for a name okPath refuses: the path under PROJECT, or null when it is outside. */
export function inProject(src, cwd) {
  if (typeof src !== "string" || !src || src.endsWith("/")) return null;      // a folder, never a file to open
  const full = src.startsWith("/") ? src : typeof cwd === "string" && cwd.startsWith("/") ? cwd + "/" + src : null;
  if (full === null) return null;
  const parts = [];
  for (const p of full.split("/")) if (p === "..") parts.pop(); else if (p && p !== ".") parts.push(p);
  const path = "/" + parts.join("/");
  return path.startsWith(PROJECT + "/") ? path.slice(PROJECT.length + 1) : null;
}

/** bash.v2's breakpoints as kept: { path: [line] }, whole lines above 0, once each and in order; a path without lines
 *  is left out, and anything else stored gives {}. Without a prototype: a file may be called constructor or __proto__. */
export function bpsOf(raw) {
  const ok = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}, out = Object.create(null);
  for (const [p, l] of Object.entries(ok)) {
    const lines = Array.isArray(l) ? [...new Set(l.filter((n) => Number.isSafeInteger(n) && n > 0))].sort((a, b) => a - b) : [];
    if (lines.length) out[p] = lines;
  }
  return out;
}
/** A file or folder renamed (to) or deleted (null): its breakpoints go with it. Changes list (bpsOf's) in place. */
export function followBps(list, from, to) {
  for (const p of Object.keys(list)) {
    if (p !== from && !p.startsWith(from + "/")) continue;
    if (to !== null) list[to + p.slice(from.length)] = list[p];
    delete list[p];
  }
}
/** A file that is gone (text(path) is no string) loses its breakpoints, a file the lines past its end. In place.
 *  -> whether list changed */
export function pruneBps(list, text) {
  let changed = false;
  for (const p of Object.keys(list)) {
    const t = text(p), n = typeof t === "string" ? t.split("\n").length : 0, kept = list[p].filter((l) => l <= n);
    if (kept.length === list[p].length) continue;
    changed = true;
    if (kept.length) list[p] = kept; else delete list[p];
  }
  return changed;
}
