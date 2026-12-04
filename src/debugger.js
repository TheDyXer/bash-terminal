// What the page asks of the Linux to debug a script: the two files the debugger installs (the command `debug` and
// the hook bash loads through BASH_ENV), the channel that carries their stop events out and the page's replies in,
// and reading a stop's variables. Touches no page, so it runs under Node in the tests (tests/debugger.test.mjs).
// An event line comes from a pipe the visitor's script can write to as well: every field is checked, nothing of it
// is run, and a file it names reaches the page only through toProject (which applies okPath).

import { parseDeclare, DUMP_MAX } from "./dump.js";
import { toProject } from "./steps.js";

export const DBG = "/tmp/.dbg", HOOK_PATH = "/usr/local/lib/bash-debug/hook.sh", CMD_PATH = "/usr/local/bin/debug";
/** The channel: events of every session come out of the pipe ev on stdout; a line "PID SESS REPLY" on stdin goes into
 *  that stop's reply pipe, and only when it is one (a pid nobody waits on makes no file and blocks nothing). */
export const CHANNEL = 'D=/tmp/.dbg; mkdir -p -m 700 $D && rm -f $D/ev && mkfifo $D/ev && echo $$ > $D/chan.pid && exec 3<>$D/ev && { cat <&3 & } && while read -r pid s rest; do f="$D/s.$s/r.$pid"; [ -p "$f" ] && printf "%s\\n" "$rest" 1<>"$f"; done';

const NUM = /^[0-9]{1,9}$/;      // pids, lines, depths and statuses: digits, and few enough to stay an exact number
const LINE_MAX = 1 << 16;        // an event is at most about 8 KB; a longer line is no event
const REPLY = /^(x|[snoc]( [1-9][0-9]{0,8})*)$/;

/** One line of the channel -> { kind: "start" | "stop" | "end", ...fields } or null when it is not one of ours.
 *  start SESS CWD SCRIPT PGID (PGID > 1: a group 0 or 1 would reach the terminal's shell) · stop SESS PID LINE SRC
 *  DEPTH SUBSHELL STATUS CMD · end SESS STATUS. Exactly that many tab-separated fields; the number fields digits. */
export function parseEvent(line) {
  const f = line.split("\t"), nums = (...i) => i.every((k) => NUM.test(f[k]));
  if (f[0] === "start" && f.length === 5 && nums(1, 4) && +f[4] > 1)
    return { kind: "start", sess: +f[1], cwd: f[2], script: f[3], pgid: +f[4] };
  if (f[0] === "stop" && f.length === 9 && nums(1, 2, 3, 5, 6, 7))
    return { kind: "stop", sess: +f[1], pid: +f[2], line: +f[3], src: f[4], depth: +f[5], sub: +f[6], status: +f[7], cmd: f[8] };
  if (f[0] === "end" && f.length === 3 && nums(1, 2)) return { kind: "end", sess: +f[1], status: +f[2] };
  return null;
}

const utf8 = new TextDecoder();      // not fatal: a script's bytes need not be UTF-8

export class Debugger {
  #vm; #files; #on; #installed = null; #in = null;
  #cwd = new Map();      // sess -> the directory it started in, to name the files of its stops

  /** vm: unkernel's handle. files: { hook, cmd }: the texts of src/debug-hook.sh and src/debug-cmd.sh.
   *  on: { start({ sess, cwd, script, path, pgid }), stop(stop), end({ sess, status }) }
   *  stop: { sess, pid, line, src, path, depth, sub, status, cmd }, path = toProject(src, that session's cwd) */
  constructor(vm, files, on) { this.#vm = vm; this.#files = files; this.#on = on; }

  /** Writes the two files as root and starts the channel. A second call does nothing. */
  install() { return (this.#installed ??= this.#install().catch((e) => { this.#installed = null; throw e; })); }

  async #install() {
    const root = async (cmd, input) => {
      const r = await this.#vm.exec("sh", ["-c", cmd, HOOK_PATH, CMD_PATH], { user: "root", input });
      if (r.exitCode !== 0) throw new Error((r.stderr || `sh ended with ${r.exitCode}`).trim());
    };
    await root('mkdir -p "${0%/*}" && cat > "$0"', this.#files.hook);
    await root('cat > "$1" && chmod 755 "$1"', this.#files.cmd);
    const chan = await this.#vm.spawn("sh", ["-c", CHANNEL], { pty: false });
    this.#in = chan.stdin.getWriter();
    chan.stderr.cancel().catch(() => {});
    let buf = "", skip = false;
    chan.stdout.pipeTo(new WritableStream({ write: (bytes) => {
      buf += utf8.decode(bytes, { stream: true });
      for (let nl; (nl = buf.indexOf("\n")) >= 0; ) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (skip) skip = false; else this.#event(line);
      }
      if (buf.length > LINE_MAX) { buf = ""; skip = true; }      // the rest of that line is dropped too
    } })).catch(() => {});
  }

  #event(line) {
    const ev = parseEvent(line);
    if (!ev) return;
    const { kind, ...e } = ev;
    if (kind === "start") { this.#cwd.set(e.sess, e.cwd); e.path = toProject(e.script, e.cwd); }
    if (kind === "stop") e.path = toProject(e.src, this.#cwd.get(e.sess));
    if (kind === "end") this.#cwd.delete(e.sess);
    const fn = this.#on?.[kind];
    if (fn) queueMicrotask(() => fn(e));      // a handler that throws is reported, and the channel goes on
  }

  /** text: reply(…) of src/steps.js. Writes `${stop.pid} ${stop.sess} ${text}\n` to the channel. */
  resume(stop, text) {
    if (!this.#in) throw new Error("the debugger is not installed");
    if (!Number.isSafeInteger(stop?.pid) || !Number.isSafeInteger(stop?.sess) || !REPLY.test(text)) throw new Error(`not a reply: ${text}`);
    return this.#in.write(`${stop.pid} ${stop.sess} ${text}\n`);
  }

  /** -> { vars, locals, cut }: the variables at the stop (a Map of parseDeclare), the stopped function's local names
   *  (an array, or null outside a function), cut: the dump was not whole. Read while the stop is held. */
  async read(stop) {
    if (!Number.isSafeInteger(stop?.pid) || !Number.isSafeInteger(stop?.sess)) throw new Error("not a stop");
    const r = await this.#vm.exec("sh", ["-c", 'cd "$0" && head -c "$2" "v.$1"; printf "\\036"; head -c "$2" "l.$1"',
      `${DBG}/s.${stop.sess}`, String(stop.pid), String(DUMP_MAX + 1)], { encoding: "buffer" });
    const out = r.stdout, sep = out.indexOf(0x1e);
    const v = sep < 0 ? out : out.subarray(0, sep), l = utf8.decode(sep < 0 ? new Uint8Array() : out.subarray(sep + 1));
    const dump = parseDeclare(utf8.decode(v));
    // the hook writes "-" for the file of `local` outside a function
    const locals = l === "-\n" ? null : [...parseDeclare(l).vars.keys()];
    return { vars: dump.vars, locals, cut: dump.cut || v.length > DUMP_MAX };
  }

  /** -> Map: the variables before the script's first line */
  async base(sess) {
    if (!Number.isSafeInteger(sess)) throw new Error("not a session");
    const r = await this.#vm.exec("head", ["-c", String(DUMP_MAX + 1), `${DBG}/s.${sess}/base`], { encoding: "buffer" });
    return parseDeclare(utf8.decode(r.stdout)).vars;
  }
}
