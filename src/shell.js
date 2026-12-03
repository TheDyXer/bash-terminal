// What the page asks of the Linux guest: the project's files, bash's own syntax check, the terminal's shell, Run.
// It touches nothing of the page, so the same file runs under Node in the tests (tests/shell.test.mjs).
export const PROJECT = "/home/user/project";
/** A file name is always a process argument, never part of a command's text. No "/" and no leading "-" or ".". */
export const NAME = /^[A-Za-z0-9_][\w.-]{0,63}$/;
export const isScript = (name) => /\.(sh|bash)$/i.test(name);

/** What `bash -n NAME` printed -> [{ line, msg }], one per line, the first message of each.
 *  "a.sh: line 3: syntax error near unexpected token `fi'" is followed by "a.sh: line 3: `fi'", the code itself. */
export function parseSyntax(stderr, name) {
  const out = [], seen = new Set();
  for (const row of stderr.split("\n")) {
    if (!row.startsWith(name + ": line ")) continue;
    const m = /^line (\d+): (.*)$/.exec(row.slice(name.length + 2));
    if (!m || seen.has(m[1]) || /^`.*'$/.test(m[2])) continue;
    seen.add(m[1]);
    out.push({ line: +m[1], msg: m[2] });
  }
  return out;
}

export class Shell {
  #vm;
  #written = new Map();            // name -> the text last written into the guest
  #queue = Promise.resolve();      // writes go one after the other: two syncs never cross
  #pty = null;

  /** vm: unkernel's kernel handle (exec, spawn). */
  constructor(vm) { this.#vm = vm; }

  async #sh(script, args, input) {
    const r = await this.#vm.exec("sh", ["-c", script, ...args], { input });
    if (r.exitCode !== 0) throw new Error((r.stderr || `sh ended with ${r.exitCode}`).trim());
    return r.stdout;
  }

  /** Makes ~/project hold exactly these files' texts: writes what changed, removes what the editor no longer has.
   *  Files made in the terminal are left alone. */
  sync(files) {
    const list = files.map((f) => ({ name: f.name, text: f.text }));      // as they are now, not as they are when the queue gets here
    const go = async () => {
      for (const f of list) if (!NAME.test(f.name)) throw new Error(`not a file name: ${f.name}`);
      const gone = [...this.#written.keys()].filter((n) => !list.some((f) => f.name === n));
      if (gone.length) { await this.#sh('cd "$0" && rm -f -- "$@"', [PROJECT, ...gone]); for (const n of gone) this.#written.delete(n); }
      for (const f of list) {
        if (this.#written.get(f.name) === f.text) continue;
        await this.#sh('mkdir -p "$0" && cat > "$0/$1"', [PROJECT, f.name], f.text);
        this.#written.set(f.name, f.text);
      }
    };
    return (this.#queue = this.#queue.then(go, go));
  }

  /** bash -n: what bash itself says is wrong with the file's syntax, without running it. */
  async check(name) {
    if (!NAME.test(name)) throw new Error(`not a file name: ${name}`);
    const r = await this.#vm.exec("bash", ["-n", name], { cwd: PROJECT });
    return parseSyntax(r.stderr, name);
  }

  /** The terminal's shell: a login bash on a pty of its own, in ~/project. Returns unkernel's Pty. */
  async open(cols, rows) {
    await this.#sh('mkdir -p "$0"', [PROJECT]);
    return (this.#pty = await this.#vm.spawn(undefined, undefined, { cols, rows, cwd: PROJECT }));
  }

  /** Types the command that runs the script into the terminal, as a person would.
   *  -> { busy: true } when the shell is not at its prompt (a program has the terminal): nothing is typed. */
  async run(name) {
    if (!NAME.test(name)) throw new Error(`not a file name: ${name}`);
    const pty = this.#pty;
    if (!pty) throw new Error("the terminal is not open");
    // /proc/PID/stat: "pid (comm) state ppid pgrp session tty tpgid ...". The shell has the terminal when its
    // process group is the terminal's foreground group.
    const [stat, cwd] = (await this.#sh('cat "/proc/$0/stat"; readlink "/proc/$0/cwd"', [String(pty.pid)])).split("\n");
    const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    if (f[2] !== f[5]) return { busy: true };
    // Ctrl+E Ctrl+U: clear what may be typed at the prompt already
    await pty.write("\x05\x15" + (cwd === PROJECT ? "" : "cd ~/project && ") + "bash " + name + "\n");
    return { busy: false };
  }
}
