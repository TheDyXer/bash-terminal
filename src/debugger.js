// What the page asks of the Linux to debug a script: the two files the debugger installs (the command `debug` and
// the hook bash loads through BASH_ENV), the channel that carries their stop events out and the page's replies in,
// and reading a stop's variables. Touches no page, so it runs under Node in the tests (tests/debugger.test.mjs).
// An event line comes from a pipe the visitor's script can write to as well: every field is checked, nothing of it
// is run, and a file it names reaches the page only through toProject (which applies okPath).

import { parseDeclare, DUMP_MAX } from "./dump.js";
import { toProject } from "./steps.js";

export const DBG = "/tmp/.dbg", HOOK_PATH = "/usr/local/lib/bash-debug/hook.sh", CMD_PATH = "/usr/local/bin/debug";
export const START_MS = 10000;      // a set-up that takes longer has failed (the page says so; Debug tries again)
/** The channel: events of every session come out of the pipe ev on stdout; a line "PID SESS REPLY" on stdin goes into
 *  that stop's reply pipe, and only when it is one (a pid nobody waits on makes no file and blocks nothing).
 *  Its cat ends with it (killed, hung up, or its stdin at an end), so its output ends and the page knows (on.lost).
 *  Its first line is "ready": from then on `debug` finds the pipe and the channel's pid. */
export const CHANNEL = 'D=/tmp/.dbg; mkdir -p -m 700 $D && rm -f $D/ev && mkfifo $D/ev && echo $$ > $D/chan.pid && exec 3<>$D/ev && { cat <&3 & } && trap \'kill $! 2>/dev/null\' EXIT && trap \'exit 1\' TERM HUP INT && echo ready && while read -r pid s rest; do f="$D/s.$s/r.$pid"; [ -p "$f" ] && printf "%s\\n" "$rest" 1<>"$f"; done';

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
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** Stop's work in the Linux. bash -c STOP_SH scan SESS SHELL | cont SESS [PID:START ...] | kill SESS [PID:START ...].
 *  The session's family is its `debug` process and every process below it, found through the parent pids in
 *  /proc/PID/stat; a member is known by pid and start time, so a pid used again by another process is not one. Never
 *  the terminal's shell or anything else of the visitor's: they are not below `debug`, and a process group is
 *  signalled only when all of it is family. `debug` itself is never frozen: the terminal's shell, which waits for it,
 *  would report the job stopped and take its prompt back (and `debug` starts nothing while the script runs).
 *  scan: freezes the family (SIGSTOP until no new member appears), prints "fg" when Ctrl+C would reach the session
 *  (its group has the terminal and it does not ignore SIGINT, as a job put in the background without job control
 *  does), else "bg"; then the family, one PID:START a line. It runs before Ctrl+C, so what Ctrl+C leaves behind
 *  (children that ignore SIGINT) is still known afterwards, and frozen, nothing can start a program in between.
 *  cont: after Ctrl+C, once the script has it pending, continues the family.
 *  kill: the given family and what is below it: frozen, TERM, CONT, up to 0.3 s, frozen again and KILL; then the
 *  session's folder. */
const STOP_SH = `
declare -A par grp beg tpg fam
look() {
  par=() grp=() beg=() tpg=()
  local p s f
  for p in /proc/[0-9]*; do
    s=; read -r -d '' s 2>/dev/null < "$p/stat"
    [[ $s ]] || continue
    s=\${s##*) }; f=($s); p=\${p#/proc/}
    par[$p]=\${f[1]}; grp[$p]=\${f[2]}; tpg[$p]=\${f[5]}; beg[$p]=\${f[19]}
  done
}
grow() {
  local p again=1
  for p in "\${!fam[@]}"; do [[ \${beg[$p]} == "\${fam[$p]}" ]] || unset "fam[$p]"; done
  while ((again)); do
    again=0
    for p in "\${!par[@]}"; do [[ -v fam[$p] || ! -v fam[\${par[$p]}] ]] || { fam[$p]=\${beg[$p]}; again=1; }; done
  done
}
send() {
  local p g; local -A whole=(); local -a them=()
  for p in "\${!fam[@]}"; do whole[\${grp[$p]}]=1; [[ $1 == STOP && $p == "$S" ]] || them+=("$p"); done
  for p in "\${!grp[@]}"; do [[ -v fam[$p] ]] || unset "whole[\${grp[$p]}]"; done
  [[ $1 == STOP ]] || for g in "\${!whole[@]}"; do ((g > 1)) && kill -s "$1" -- "-$g"; done
  ((\${#them[@]})) && kill -s "$1" -- "\${them[@]}"
} 2>/dev/null
# STOP until no new member appears: a frozen process cannot start another
freeze() { local i n; for i in 1 2 3 4 5 6 7 8; do n=\${#fam[@]}; send STOP; look; grow; ((\${#fam[@]} == n)) && break; done; }
S=$1
if [[ $0 == scan ]]; then
  look
  # SESS comes from an event, which any program of the visitor's can write: it counts only as a \`debug\` below
  # the terminal's shell ($2), where the page typed it
  c=; read -r c 2>/dev/null < "/proc/$S/comm"
  for ((p = S; p > 1 && p != $2; p = \${par[$p]:-0})); do :; done
  [[ $c == debug && $p == "$2" && -v beg[$S] ]] && fam[$S]=\${beg[$S]}
  # frozen from here until cont or kill: what it would start between this list and Ctrl+C would not be on it
  grow; freeze
  ign=0; [[ -v fam[$S] ]] && while read -r k v; do [[ $k == SigIgn: ]] && ign=$v; done < "/proc/$S/status"
  [[ -v fam[$S] && \${grp[$S]} == "\${tpg[$S]}" ]] && ! ((16#$ign & 2)) && echo fg || echo bg
  # \`debug\` first, then its script (cont looks only at those two), then the rest
  [[ -v fam[$S] ]] && echo "$S:\${fam[$S]}"
  for p in "\${!fam[@]}"; do [[ \${par[$p]} == "$S" ]] && echo "$p:\${fam[$p]}"; done
  for p in "\${!fam[@]}"; do [[ $p == "$S" || \${par[$p]} == "$S" ]] || echo "$p:\${fam[$p]}"; done
  exit 0
fi
if [[ $0 == cont ]]; then
  # the Ctrl+C just typed waits in the frozen script as a pending SIGINT; continued, it ends before it can start
  # anything. Waited for up to 0.2 s (a script that ignores SIGINT never has it pending). No pass over /proc: the
  # list is a few hundred ms old, and a CONT does nothing to a process that is not stopped
  pending() { local k v; while read -r k v; do [[ $k == ShdPnd: || $k == SigPnd: ]] && ((16#$v & 2)) && return 0; done 2>/dev/null < "/proc/$1/status"; return 1; }
  w=("\${@:2}"); w=("\${w[@]%%:*}")
  for i in {1..20}; do [[ \${w[1]} ]] && pending "\${w[1]}" && break; sleep 0.01; done
  kill -s CONT -- "\${w[@]}" 2>/dev/null
  exit 0
fi
look
for w in "\${@:2}"; do fam[\${w%%:*}]=\${w#*:}; done
grow
# all get TERM while frozen: a script whose child dies first would start the next one before its own TERM came
freeze; send TERM; send CONT
for i in 1 2 3 4 5 6; do sleep 0.05; look; grow; ((\${#fam[@]})) || break; done
freeze; send KILL
rm -rf "/tmp/.dbg/s.$S"
exit 0`;

export class Debugger {
  #vm; #files; #on; #installed = null; #ensuring = null; #in = null; #chan = null;
  #cwd = new Map();      // sess -> the directory it started in, to name the files of its stops
  #ended = new Set();    // sessions whose end the handlers have had
  #stopping = new Map(); // sess -> { killed, done, result }: a session Stop is ending

  /** vm: unkernel's handle. files: { hook, cmd }: the texts of src/debug-hook.sh and src/debug-cmd.sh.
   *  on: { start({ sess, cwd, script, path, pgid }), stop(stop), end({ sess, status }), lost() }
   *  stop: { sess, pid, line, src, path, depth, sub, status, cmd }, path = toProject(src, that session's cwd)
   *  lost: the channel's output ended (its process was killed, the Linux is ending): install() runs again from here */
  constructor(vm, files, on) { this.#vm = vm; this.#files = files; this.#on = on; }

  /** Writes the two files as root and starts the channel. A second call does nothing. */
  install() { return (this.#installed ??= this.#install().catch((e) => { this.#installed = null; throw e; })); }

  /** As install, and installs again when the channel's pipe or process is gone (`rm -rf /tmp/.dbg`, a kill).
   *  Two at once share one: each alone would start a channel. */
  ensure() { return (this.#ensuring ??= this.#ensure().finally(() => { this.#ensuring = null; })); }

  async #ensure() {
    await this.install();
    const r = await this.#vm.exec("sh", ["-c", `[ -p ${DBG}/ev ] && kill -0 "$(cat ${DBG}/chan.pid)"`]).catch(() => null);
    if (r?.exitCode === 0) return;
    this.#installed = null;
    return this.install();
  }

  async #install() {
    // a channel before this one ends, and its cat with it (SIGHUP to its group); its end is not a loss
    const old = this.#chan;
    this.#chan = this.#in = null;
    old?.close().catch(() => {});
    const root = async (cmd, input) => {
      const r = await this.#vm.exec("sh", ["-c", cmd, HOOK_PATH, CMD_PATH], { user: "root", input });
      if (r.exitCode !== 0) throw new Error((r.stderr || `sh ended with ${r.exitCode}`).trim());
    };
    await root('mkdir -p "${0%/*}" && cat > "$0"', this.#files.hook);
    await root('cat > "$1" && chmod 755 "$1"', this.#files.cmd);
    const chan = this.#chan = await this.#vm.spawn("sh", ["-c", CHANNEL], { pty: false });
    this.#in = chan.stdin.getWriter();
    chan.stderr.cancel().catch(() => {});
    let buf = "", skip = false, up = false, said;
    const ready = new Promise((ok, no) => (said = { ok, no }));
    chan.stdout.pipeTo(new WritableStream({ write: (bytes) => {
      buf += utf8.decode(bytes, { stream: true });
      for (let nl; (nl = buf.indexOf("\n")) >= 0; ) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (!up) { up = line === "ready"; if (up) said.ok(); } else if (skip) skip = false; else this.#event(line);
      }
      if (buf.length > LINE_MAX) { buf = ""; skip = true; }      // the rest of that line is dropped too
    } })).catch(() => {}).then(() => {
      said.no(new Error("the debugger's channel did not start"));
      // only a channel that worked is a loss: one that never started is install()'s error, not a reason to try again
      if (this.#chan !== chan || !up) return;
      this.#chan = this.#in = this.#installed = null;
      const fn = this.#on?.lost;
      if (fn) queueMicrotask(fn);
    });
    const late = setTimeout(() => said.no(new Error("the debugger's channel did not start")), START_MS);
    try { await ready; } finally { clearTimeout(late); }
  }

  #event(line) {
    const ev = parseEvent(line);
    if (!ev) return;
    const { kind, ...e } = ev;
    const st = this.#stopping.get(e.sess);
    // a session being stopped runs free from every stop (its EXIT trap's commands stop too), and the page sees none
    if (kind === "stop" && st) return void this.resume(e, "x").catch(() => {});
    if (kind === "end") {
      if (st?.killed) return;      // too late: Stop has reported this end
      this.#over(e.sess); st?.done();
    }
    if (kind === "start") {
      this.#ended.delete(e.sess); this.#cwd.delete(e.sess); this.#cwd.set(e.sess, e.cwd);
      // forged starts never end: the oldest go (a stop's src is absolute, so without its cwd it still finds its file)
      if (this.#cwd.size > 256) this.#cwd.delete(this.#cwd.keys().next().value);
      e.path = toProject(e.script, e.cwd);
    }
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

  /** Ends a session and everything it started, and nothing else. From now on each of its stops is answered "x"
   *  (an EXIT trap still runs). Its processes are frozen; when the session has the terminal, Ctrl+C
   *  (pty.write("\x03")), as a person would, then they go on and get it, and up to 1000 ms for its end; at a prompt
   *  nothing is typed, so a half-typed line stays. Then what is left of
   *  its family (STOP_SH) is killed and its folder removed. Without an end event, on.end({ sess, status: null }).
   *  -> { ended }: true when the session ended by itself after Ctrl+C, or had already ended. */
  async stop(pty, sess) {
    if (!Number.isSafeInteger(sess) || sess < 2) throw new Error("not a session");
    if (this.#stopping.has(sess)) return this.#stopping.get(sess).result;      // Stop pressed twice
    const st = { killed: false, done: null, result: null }, ended = new Promise((ok) => (st.done = ok));
    this.#stopping.set(sess, st);
    return (st.result = this.#stop(pty, sess, st, ended));
  }

  async #stop(pty, sess, st, ended) {
    try {
      const sh = (phase, words) => this.#vm.exec("bash", ["-c", STOP_SH, phase, String(sess), ...words]);
      const [where, ...family] = (await sh("scan", [String(pty.pid)])).stdout.split("\n").filter(Boolean);
      // over and reported: nothing to do (an end event alone is not enough: any program can write one)
      if (!family.length && this.#ended.has(sess)) return { ended: true };
      let got = false;
      try {      // the scan froze the family: whatever fails here, the kill below continues or ends it
        if (where === "fg") { await pty.write("\x03"); await sh("cont", family); }
        // no family: `debug` is gone already, and its end may still be on the way
        got = (where === "fg" || !family.length) && await Promise.race([ended.then(() => true), sleep(1000)]);
      } finally {
        st.killed = !got;
        await sh("kill", family);      // also after an end: background children ignore Ctrl+C, as with Run
      }
      if (got) return { ended: true };
      this.#over(sess); this.#cwd.delete(sess);
      const fn = this.#on?.end;
      if (fn) queueMicrotask(() => fn({ sess, status: null }));
      return { ended: false };
    } finally { this.#stopping.delete(sess); }
  }

  /** a session ended; the oldest are forgotten, so forged end events cannot fill the memory */
  #over(sess) {
    this.#ended.delete(sess); this.#ended.add(sess);
    if (this.#ended.size > 1000) this.#ended.delete(this.#ended.values().next().value);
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
