// What the page asks of the Linux guest: the folder ~/project, bash's own syntax check, the terminal's shell, Run.
// It touches nothing of the page, so the same file runs under Node in the tests (tests/shell.test.mjs).
import { okPath, MAX_FILE } from "./project.js";

export const PROJECT = "/home/user/project";
export const isScript = (name) => /\.(sh|bash)$/i.test(name);

/** A file name is always a process argument, never part of a command's text, and it passes okPath first:
 *  no leading "-" or ".", no way out of the folder. */
function ok(path) {
  if (typeof path !== "string" || !okPath(path)) throw new Error(`not a file name: ${path}`);
  return path;
}
const parent = (path) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".");

/** One line of list's stat: "directory|4096|1733220000|./lib", "regular file|6|1733220000|./lib/a.sh".
 *  "regular…" also covers "regular empty file". The name is the last field, so a "|" in it does no harm. */
const LINE = /^(directory|regular[^|]*)\|(\d+)\|(\d+)\|\.\/(.+)$/s;      // s: a name with \r or U+2028 is listed too (rows split on \n only)
function text(path, t) {
  if (typeof t !== "string") throw new Error(`not text: ${path}`);
  return t;
}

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
  #queue = Promise.resolve();      // writes go one after the other: two never cross
  #pty = null;

  /** vm: unkernel's kernel handle (exec, spawn). */
  constructor(vm) { this.#vm = vm; }

  async #sh(script, args, input) {
    const r = await this.#vm.exec("sh", ["-c", script, ...args], { input });
    if (r.exitCode !== 0) throw new Error((r.stderr || `sh ended with ${r.exitCode}`).trim());
    return r.stdout;
  }

  /** Runs go after every write asked for before it, also after one that failed. */
  #queued(go) { return (this.#queue = this.#queue.then(go, go)); }

  /** Everything under ~/project, names as they are. -> { now, id, entries: [{ path, dir, size, mtime }] }
   *  (now and mtime: the Linux's clock, in seconds; id: the folder's own, new when the folder is made again).
   *  Only options GNU and busybox both have. A path with a newline in it is left out by find ($1 is a newline),
   *  so no line can pass for another file. A file removed while find looks costs only its own line; any other
   *  complaint (a folder it cannot read) makes it throw, so a listing never shrinks quietly.
   *  No ~/project: throws an error with missing: true. */
  async list() {
    const r = await this.#vm.exec("sh", ["-c", `[ -d "$0" ] || exit 3
date +%s && stat -c %i.%W "$0" && cd "$0" || exit 1
find . -mindepth 1 ! -path "*$1*" \\( -type d -o -type f \\) -exec stat -c '%F|%s|%Y|%n' {} +
exit 0`, PROJECT, "\n"]);
    if (r.exitCode === 3) throw Object.assign(new Error(`${PROJECT} is missing`), { missing: true });
    const said = (r.stderr || "").split("\n").filter((l) => l.trim() && !l.endsWith("No such file or directory"));
    if (r.exitCode !== 0 || said.length) throw new Error(said.join("\n").trim() || `sh ended with ${r.exitCode}`);
    const [now, id, ...rows] = r.stdout.split("\n");
    const entries = [];
    for (const row of rows) {
      const m = LINE.exec(row);
      if (m) entries.push({ path: m[4], dir: m[1] === "directory", size: +m[2], mtime: +m[3] });
    }
    return { now: +now, id, entries };
  }

  /** -> Uint8Array: the file's bytes. The caller has looked at its size.
   *  At most MAX_FILE + 1 bytes: one more than is kept tells "it grew past the limit" from exactly 1 MB. */
  async read(path) {
    ok(path);
    const r = await this.#vm.exec("head", ["-c", String(MAX_FILE + 1), "--", path], { cwd: PROJECT, encoding: "buffer" });
    if (r.exitCode !== 0) throw new Error(new TextDecoder().decode(r.stderr).trim() || `head ended with ${r.exitCode}`);
    return r.stdout;
  }

  /** Empties ~/project whatever the names in it; the folder itself stays. No name is passed, so none is checked. */
  async clear() {
    return this.#queued(() => this.#sh('mkdir -p "$0" && cd "$0" && find . -mindepth 1 -maxdepth 1 -exec rm -rf -- {} +', [PROJECT]));
  }

  /** Writes the text, making the folders above it. -> { size, mtime } as the Linux has it afterwards */
  async write(path, t) {
    ok(path); text(path, t);
    return this.#queued(async () => {
      const [size, mtime] = (await this.#sh('mkdir -p -- "$0/$1" && cd "$0" && cat > "$2" && stat -c "%s|%Y" -- "$2"',
        [PROJECT, parent(path), path], t)).trim().split("|");
      return { size: +size, mtime: +mtime };
    });
  }

  /** A file, or a folder with all that is in it. */
  async remove(path) {
    ok(path);
    return this.#queued(() => this.#sh('cd "$0" && rm -rf -- "$1"', [PROJECT, path]));
  }

  /** Makes the folders above `to`; throws when `to` exists (mv would put a file into a folder of that name).
   *  Both checks come before the folders are made, so a rename that fails leaves nothing behind. */
  async rename(from, to) {
    ok(from); ok(to);
    return this.#queued(() => this.#sh(`cd "$0" || exit 1
if ! [ -e "$2" ] && ! [ -L "$2" ]; then echo "$2 is not there" >&2; exit 1; fi
if [ -e "$3" ] || [ -L "$3" ]; then echo "$3 is there already" >&2; exit 1; fi
mkdir -p -- "$1" && mv -- "$2" "$3"`, [PROJECT, parent(to), from, to]));
  }

  async mkdir(path) {
    ok(path);
    return this.#queued(() => this.#sh('mkdir -p -- "$0/$1"', [PROJECT, path]));
  }

  /** A fresh Linux gets the project: files: [{ path, text }] where text === null means a folder. Folders first.
   *  onlyNew: a path that is there when its own write runs (a file, a folder, a link) is left as it is, never
   *  truncated: the terminal may be filling the folder at the same time (a put-back).
   *  -> [{ path, size, mtime }] of the files written, as the Linux had each right after its write (as write() says) */
  async restore(files, onlyNew = false) {
    // checked and copied as they are now, not when the queue gets here
    const list = files.map((f) => ({ path: ok(f.path), text: f.text === null ? null : text(f.path, f.text) }));
    const free = (n) => (onlyNew ? `[ -e "$0/$${n}" ] || [ -L "$0/$${n}" ] || ` : "");
    // set -C: a file that appears between the test and the write makes the write fail, not truncate it
    const write = onlyNew ? '(set -C; cat > "$0/$2")' : 'cat > "$0/$2"';
    return this.#queued(async () => {
      const wrote = [];
      for (const f of list) if (f.text === null) await this.#sh(`${free(1)}mkdir -p -- "$0/$1"`, [PROJECT, f.path]);
      for (const f of list) {
        if (f.text === null) continue;
        const said = await this.#sh(`mkdir -p -- "$0/$1" && { ${free(2)}{ ${write} && echo w && stat -c "%s|%Y" -- "$0/$2"; }; }`, [PROJECT, parent(f.path), f.path], f.text);
        const [w, size, mtime] = said.trim().split(/\n|\|/);
        if (w === "w") wrote.push({ path: f.path, size: +size, mtime: +mtime });
      }
      return wrote;
    });
  }

  /** bash -n: what bash itself says is wrong with the file's syntax, without running it. */
  async check(path) {
    ok(path);
    const r = await this.#vm.exec("bash", ["-n", "--", path], { cwd: PROJECT });
    return parseSyntax(r.stderr, path);
  }

  /** The terminal's shell: a login bash on a pty of its own, in ~/project. Returns unkernel's Pty. */
  async open(cols, rows) {
    await this.#sh('mkdir -p "$0"', [PROJECT]);
    return (this.#pty = await this.#vm.spawn(undefined, undefined, { cols, rows, cwd: PROJECT }));
  }

  /** Types the command that runs the script into the terminal, as a person would.
   *  -> { busy: true } when the shell is not at its prompt (a program has the terminal): nothing is typed. */
  async run(path, how = "bash") {
    ok(path);
    const pty = this.#pty;
    if (!pty) throw new Error("the terminal is not open");
    const { busy, cwd } = await this.#where();
    if (busy) return { busy: true };
    // Ctrl+E Ctrl+U: clear what may be typed at the prompt already; okPath leaves nothing the shell would read as code
    await pty.write("\x05\x15" + (cwd === PROJECT ? "" : "cd ~/project && ") + how + " " + path + "\n");
    return { busy: false };
  }

  /** As run, typing `debug PATH`: the page's debugger stops before each command. -> { busy } */
  async debug(path) { return this.run(path, "debug"); }

  /** -> true when a program has the terminal (the shell is not at its prompt); false with no terminal open */
  async busy() { return !!this.#pty && (await this.#where()).busy; }

  // /proc/PID/stat: "pid (comm) state ppid pgrp session tty tpgid ...". The shell has the terminal when its
  // process group is the terminal's foreground group.
  async #where() {
    const [stat, cwd] = (await this.#sh('cat "/proc/$0/stat"; readlink "/proc/$0/cwd"', [String(this.#pty.pid)])).split("\n");
    const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return { busy: f[2] !== f[5], cwd };
  }
}
