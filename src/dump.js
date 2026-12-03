// The debugger's view of the variables: reading the `declare -p` dump the hook writes at each stop, and what the
// Variables table and the call stack make of it. Pure functions, so they run under Node in the tests (tests/dump.test.mjs).
// The dump lies where the visitor's script can write too: any text may arrive, and nothing here throws on it.

export const DUMP_MAX = 1 << 20;
/** Names bash or the hook move by themselves; never listed among the script's own. */
export const HIDDEN = new Set(["BASH_COMMAND", "BASH_LINENO", "BASH_SOURCE", "BASH_SUBSHELL", "BASHPID", "FUNCNAME", "LINENO",
  "RANDOM", "SRANDOM", "SECONDS", "EPOCHREALTIME", "EPOCHSECONDS", "_", "PIPESTATUS", "BASH_ARGC", "BASH_ARGV", "BASH_ARGV0",
  "HISTCMD", "COLUMNS", "LINES"]);

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/, FLAGS = /^-(-|[A-Za-z]+)$/;
const ESC = { n: "\n", t: "\t", r: "\r", a: "\x07", b: "\b", f: "\f", v: "\v", e: "\x1b", E: "\x1b", "\\": "\\", "'": "'", '"': '"', "?": "?" };
const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });      // a value may start with a BOM: keep it
const BAD = new Error("not bash's dump");

/** The text of `declare -p` (bash 5.2 and 5.3 print the same, facts.out and facts53.out).
 *  -> { vars: Map<name, { flags, value }>, cut }
 *  flags: as printed ("--", "-i", "-a", "-A", "-ai", "-x" …). value: string | null (declared, no value) |
 *  [[key, string], …] when flags has a or A, in the printed order.
 *  Quoting: "…" with \" \\ \$ \` ; $'…' with \n \t \r \a \b \f \v \e \E \\ \' \" \? \NNN \xHH \uHHHH \cX, where the
 *  bytes of \NNN and \xHH are decoded as UTF-8 (the C locale prints "ő" as $'\305\221'); a bare word up to the next space.
 *  cut: the text ends inside an entry, goes on with text bash does not print, or is longer than DUMP_MAX; the entries
 *  before it are kept.
 *  An entry counts only with its newline: without it a bare value or a name may have lost its end. */
export function parseDeclare(text) {
  const longer = text.length > DUMP_MAX;      // DUMP_MAX bytes of UTF-8 never decode to more UTF-16 units than this
  text = text.slice(0, DUMP_MAX);
  const vars = new Map();
  let i = 0;
  const need = (ok) => { if (!ok) throw BAD; };
  const word = (stop) => { const s = i; while (i < text.length && !stop.includes(text[i])) i++; return text.slice(s, i); };
  const hex = (max) => { const s = i; while (i - s < max && /[0-9a-fA-F]/.test(text[i] ?? "")) i++; return text.slice(s, i); };

  function ansiC() {      // $'…': escapes give bytes, so that \305\221 becomes "ő"
    let s = "", bytes = [];
    const flush = () => { if (bytes.length) { s += utf8.decode(new Uint8Array(bytes)); bytes = []; } };
    const add = (str) => { flush(); s += str; };
    for (i += 2; ;) {
      need(i < text.length);
      const c = text[i++];
      if (c === "'") { flush(); return s; }
      if (c !== "\\") { add(c); continue; }
      need(i < text.length);
      const e = text[i++];
      if (Object.hasOwn(ESC, e)) add(ESC[e]);
      else if (e >= "0" && e <= "7") { let o = e; while (o.length < 3 && text[i] >= "0" && text[i] <= "7") o += text[i++]; bytes.push(parseInt(o, 8) & 255); }
      else if (e === "x") { const h = hex(2); if (h) bytes.push(parseInt(h, 16)); else add("\\x"); }
      else if (e === "u") { const h = hex(4); add(h ? String.fromCharCode(parseInt(h, 16)) : "\\u"); }
      else if (e === "c") { need(i < text.length); const x = text[i++]; bytes.push(x === "?" ? 0x7f : x.toUpperCase().charCodeAt(0) & 31); }
      else add("\\" + e);      // bash keeps an escape it does not know
    }
  }
  function scalar(stop) {
    if (text.startsWith("$'", i)) return ansiC();
    if (text[i] !== '"') return word(stop);
    let s = "";
    for (i++; ;) {
      need(i < text.length);
      const c = text[i++];
      if (c === '"') return s;
      s += c === "\\" && i < text.length && '"\\$`'.includes(text[i]) ? text[i++] : c;
    }
  }

  try {
    while (i < text.length) {
      if (text[i] === "\n") { i++; continue; }
      need(text.startsWith("declare ", i));
      i += 8;
      const flags = word(" \n");
      need(FLAGS.test(flags) && text[i] === " ");
      i++;
      const name = word("=\n");
      need(NAME.test(name));
      let value = null;
      if (text[i] === "=") {
        i++;
        if (!/[aA]/.test(flags)) value = scalar(" \n");
        else {
          need(text[i] === "(");
          for (i++, value = []; ;) {
            while (text[i] === " ") i++;
            if (text[i] === ")") { i++; break; }
            need(text[i] === "[");
            i++;
            const key = scalar("]");
            need(text.startsWith("]=", i));
            i += 2;
            value.push([key, scalar(" )")]);
          }
        }
      }
      need(text[i] === "\n");
      i++;
      vars.set(name, { flags, value });
    }
    return { vars, cut: longer };      // the slice may end right after an entry and still have dropped the rest
  } catch {
    return { vars, cut: true };
  }
}

const same = (a, b) => Array.isArray(a) && Array.isArray(b)
  ? a.length === b.length && a.every(([k, v], j) => k === b[j][0] && v === b[j][1])
  : a === b;

/** The rows of the Variables table. all = false: names not in base, or with another value than in base, and not in
 *  HIDDEN. all = true: every name. Never a name that starts with "__dbg". Sorted by name in code-point order.
 *  -> [{ name, flags, value, local }]   local: the name is in locals (the stopped function's `local` listing) */
export function shown(vars, base, locals, all) {
  const rows = [];
  for (const [name, { flags, value }] of vars) {
    if (name.startsWith("__dbg")) continue;
    if (!all && (HIDDEN.has(name) || (base?.has(name) && same(base.get(name).value, value)))) continue;
    rows.push({ name, flags, value, local: !!locals?.has(name) });
  }
  return rows.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** Who called whom, innermost first, from the dump's FUNCNAME, BASH_SOURCE, BASH_LINENO (index 0 is the hook).
 *  Frame i ≥ 1: fn FUNCNAME[i] ("main" = the top of the script, "source" = the top of a sourced file),
 *  file BASH_SOURCE[i], line = the stop's line for i = 1, else BASH_LINENO[i - 1].  -> [{ fn, file, line }]
 *  The stack ends at the first frame that is not whole. */
export function callStack(vars, line) {
  const list = (n) => { const v = vars.get(n)?.value; return new Map(Array.isArray(v) ? v : []); };
  const fn = list("FUNCNAME"), file = list("BASH_SOURCE"), from = list("BASH_LINENO"), out = [];
  for (let i = 1; fn.has(`${i}`) && file.has(`${i}`); i++) {
    const at = i === 1 ? line : from.get(`${i - 1}`);
    if (i > 1 && !/^[0-9]{1,9}$/.test(at ?? "")) break;
    out.push({ fn: fn.get(`${i}`), file: file.get(`${i}`), line: Number(at) });
  }
  return out;
}

const LIMIT = 200;

/** A value as the table shows it: digits (or flags with i) bare; other strings in "…" with \n and \t written out,
 *  longer than 200 characters cut to 200 + "… (N characters)"; null "(no value)"; an array "(N elements)" or "(empty)".
 *  Bare values are cut the same way: a string of 100,000 digits is a string a script can make. A character is a code
 *  point, so an emoji is never split. */
export function display(value, flags = "") {
  if (value === null) return "(no value)";
  if (Array.isArray(value)) return !value.length ? "(empty)" : value.length === 1 ? "(1 element)" : `(${value.length} elements)`;
  // 2 * LIMIT units hold at least LIMIT whole code points, so a huge value costs only what is shown
  const head = [...value.slice(0, 2 * LIMIT)].slice(0, LIMIT).join("");
  let more = "";
  if (head.length < value.length) {
    let n = value.length;
    for (let j = 0; j < value.length; j++) if ((value.charCodeAt(j) & 0xfc00) === 0xdc00) n--;      // the second half of a pair
    more = `… (${n} characters)`;
  }
  if (/^[0-9]+$/.test(value) || flags.includes("i")) return head + more;
  const q = '"' + head.replaceAll("\n", "\\n").replaceAll("\t", "\\t");
  return more ? q + more : q + '"';
}
