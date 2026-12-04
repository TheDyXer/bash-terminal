// The debugger's Linux side on the real images: node --test tests/debugger.test.mjs (boots every out/*.erofs: npm run images makes them)
// Debug never changes what a script does: every fixture is run with bash and under debug, and must print the same,
// end with the same status and leave the same files. The fixtures marked EXPECTED TO DIFFER say why in their text.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createKernel } from "unkernel";
import { Shell, PROJECT } from "../src/shell.js";
import { Debugger, parseEvent, HOOK_PATH, CMD_PATH, START_MS } from "../src/debugger.js";
import { decide, reply, bpLine } from "../src/steps.js";
import { images } from "./images.mjs";
import { EXPECT } from "./expect.mjs";
import { EXAMPLES } from "../src/examples.js";

const src = (f) => readFileSync(new URL("../src/" + f, import.meta.url), "utf8");
const FILES = { hook: src("debug-hook.sh"), cmd: src("debug-cmd.sh") };
const FX = new URL("./fixtures/debug/", import.meta.url);
const FIXTURES = readdirSync(FX, { recursive: true }).map((p) => p.replaceAll("\\", "/")).filter((p) => p.endsWith(".sh"))
  .map((path) => ({ path, text: readFileSync(new URL(path, FX), "utf8") }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// an OSC ends with BEL or with ESC \ (Arch's prompt sends systemd's OSC 3008 marks that way)
const clean = (s) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\r/g, "");
const seq = (stops) => stops.map((s) => s.path + ":" + s.line + (s.sub ? "*" : "")).join(" ");
/** a real breakpoint list for "NAME args": "c" and up to three lines of the fixture that hold a command */
function bpsOf(cmd) {
  const text = FIXTURES.find((f) => f.path === cmd.split(" ")[0]).text.split("\n");
  const lines = text.flatMap((t, i) => (i > 0 && bpLine(text.join("\n"), i + 1) === i + 1 ? [i + 1] : []));
  return "c " + [...new Set([lines[1], lines[lines.length >> 1], lines.at(-1)])].filter(Boolean).join(" ");
}

test("the shell files have Unix line ends (a carriage return would break the installed hook)", () => {
  for (const f of [FILES.hook, FILES.cmd, ...FIXTURES.map((x) => x.text)]) assert.ok(!f.includes("\r"));
});

test("parseEvent keeps only whole events with digits where numbers go", () => {
  assert.deepEqual(parseEvent("start\t7\t/home/user/project\tt.sh\t7"), { kind: "start", sess: 7, cwd: "/home/user/project", script: "t.sh", pgid: 7 });
  assert.deepEqual(parseEvent("stop\t7\t9\t3\t/p/t.sh\t1\t0\t1\techo a\tb"), null, "10 fields");
  assert.deepEqual(parseEvent("stop\t7\t9\t3\t/p/t.sh\t1\t0\t1\techo a").cmd, "echo a");
  assert.deepEqual(parseEvent("end\t7\t130"), { kind: "end", sess: 7, status: 130 });
  for (const bad of ["start\t7\t/p\tt.sh\t1", "start\t7\t/p\tt.sh\t0", "start\t7\t/p\ta\tb.sh\t7", "start\t7\t/p\tt.sh\t-7",
    "stop\t7\tx\t3\ts\t1\t0\t0\tc", "stop\t7\t9\t3\ts\t1\t0\t0", "stop\t7\t9\t1e3\ts\t1\t0\t0\tc", "stop\t7\t9\t3\ts\t1\t0\t9999999999\tc",
    "end\t7", "end\t7\t1\t2", "end\t../7\t0", "bogus\t1\t2", ""]) assert.equal(parseEvent(bad), null, JSON.stringify(bad));
});

test("Stop reports one end: an end event that comes after Stop stopped waiting for it is dropped", async () => {
  // a Linux of its own: the scan finds the session in front; its end comes while the kill phase runs, after the 1000 ms
  const enc = new TextEncoder();
  let out;
  const vm = {
    exec: async (cmd, args) => {
      if (cmd === "bash" && args[2] === "scan") return { exitCode: 0, stdout: "fg\n4242:100\n", stderr: "" };
      if (cmd === "bash" && args[2] === "kill") { out.enqueue(enc.encode("end\t4242\t143\n")); await sleep(50); }
      return { exitCode: 0, stdout: "", stderr: "" };
    },
    spawn: async () => ({ stdin: new WritableStream(), stdout: new ReadableStream({ start: (c) => { out = c; c.enqueue(enc.encode("ready\n")); } }), stderr: new ReadableStream() }),
  };
  const got = [];
  const dbg = new Debugger(vm, { hook: "", cmd: "" }, { end: (e) => got.push(e) });
  await dbg.install();
  out.enqueue(enc.encode("start\t4242\t/home/user/project\tt.sh\t4242\n"));
  assert.deepEqual(await dbg.stop({ pid: 7, write: async () => {} }, 4242), { ended: false });
  await sleep(100);
  assert.deepEqual(got, [{ sess: 4242, status: null }]);
});

test("Stop still ends the session's processes when letting them go on after Ctrl+C fails", async () => {
  const phases = [];
  const vm = {
    exec: async (cmd, args) => {
      if (cmd === "bash") phases.push(args[2]);
      if (cmd === "bash" && args[2] === "scan") return { exitCode: 0, stdout: "fg\n4242:100\n4243:101\n", stderr: "" };
      if (cmd === "bash" && args[2] === "cont") throw new Error("the Linux is failing");
      return { exitCode: 0, stdout: "", stderr: "" };
    },
    spawn: async () => ({ stdin: new WritableStream(), stdout: new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode("ready\n")) }), stderr: new ReadableStream() }),
  };
  const dbg = new Debugger(vm, { hook: "", cmd: "" }, {});
  await dbg.install();
  await assert.rejects(dbg.stop({ pid: 7, write: async () => {} }, 4242), /failing/);
  assert.deepEqual(phases, ["scan", "cont", "kill"]);
});

// a Linux whose channel says ready (or never does) and whose check of the channel always fails
const fakeVm = (ready = true) => {
  const vm = { spawns: 0,
    exec: async (cmd, args) => ({ exitCode: cmd === "sh" && args[1].includes("kill -0") ? 1 : 0, stdout: "", stderr: "" }),
    spawn: async () => (vm.spawns++, { stdin: new WritableStream(), stdout: new ReadableStream({ start: (c) => ready && c.enqueue(new TextEncoder().encode("ready\n")) }), stderr: new ReadableStream(), close: async () => {} }),
  };
  return vm;
};

test("ensure: two at once (a double click) share one install: one channel", async () => {
  const vm = fakeVm(), dbg = new Debugger(vm, { hook: "", cmd: "" }, {});
  await dbg.install();
  vm.spawns = 0;
  await Promise.all([dbg.ensure(), dbg.ensure()]);
  assert.equal(vm.spawns, 1);
});

test("install gives up when the channel never says ready: after START_MS", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const vm = fakeVm(false), dbg = new Debugger(vm, { hook: "", cmd: "" }, {});
  let err = null;
  dbg.install().catch((e) => (err = e));
  const turns = async () => { for (let i = 0; i < 50; i++) await new Promise(setImmediate); };
  await turns();      // the files written, the channel started: it waits for ready
  assert.equal(vm.spawns, 1);
  t.mock.timers.tick(START_MS);
  await turns();
  assert.match(String(err?.message), /did not start/);
});

after(() => { setTimeout(() => process.exit(0), 200).unref(); });      // the kernel's worker threads keep Node alive otherwise

for (const image of images()) describe(image.name, () => {
  let vm, shell, dbg, pty, seen = "", n = 0;
  let policy = () => "s", stops = [], starts = [], ends = [], losts = 0;
  const until = async (what, ms = 60000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) if (what()) return;
    throw new Error("timed out; the terminal showed:\n" + clean(seen).slice(-1500));
  };
  /** types `cmd; echo M<n>K=$?` -> { out, status }: what came between the typed line and the marker.
   *  A line typed before the shell is back at its prompt is shown twice: by the terminal as it comes, then again by
   *  readline. So the output starts after the LAST showing of the line before the marker (the line itself has `=$?`,
   *  the marker digits, so the two are never mixed up). */
  async function typed(cmd, ms) {
    const mark = `M${++n}K`, re = new RegExp(`${mark}=(\\d+)`);
    seen = "";
    await pty.write(`${cmd}; echo ${mark}=$?\n`);
    await until(() => re.test(clean(seen)), ms);
    const text = clean(seen), m = re.exec(text), from = text.indexOf("\n", text.lastIndexOf(`echo ${mark}=$?`, m.index)) + 1;
    return { out: text.slice(from, m.index), status: +m[1] };
  }
  /** a debug session to its end: the stops it made (each answered by pol), and its end event */
  async function session(cmd, pol) {
    policy = pol; stops = [];
    const e0 = ends.length, r = await typed(cmd);
    await until(() => ends.length > e0, 10000);      // the end comes through the channel, the marker through the terminal
    return { ...r, stops: [...stops], end: ends.at(-1) };
  }
  const sh = async (cmd) => (await vm.exec("sh", ["-c", cmd], { cwd: PROJECT })).stdout;

  before(async () => {
    vm = await createKernel({ distro: image.path, memoryMiB: 512 });
    shell = new Shell(vm);
    dbg = new Debugger(vm, FILES, {
      start: (e) => starts.push(e),
      stop: (s) => { stops.push(s); const r = policy(s); if (r !== null) dbg.resume(s, r); },
      end: (e) => ends.push(e),
      lost: () => { losts++; dbg.install().catch(() => {}); },
    });
    await dbg.install();
    await shell.restore(FIXTURES);
    pty = await shell.open(120, 40);
    const dec = new TextDecoder();
    pty.output.pipeTo(new WritableStream({ write: (b) => { seen += dec.decode(b, { stream: true }); } })).catch(() => {});
    await typed("true");
  });
  after(async () => {
    vm.write("poweroff\n");
    await Promise.race([vm.exited, sleep(10000)]);
  });

  test("install: `debug` is our command, the files are the ones in src/, and a second install changes nothing", async () => {
    // Fedora's /usr/local/sbin, first in PATH, is a link to bin: the same file by another name
    assert.equal((await typed('readlink -f "$(type -P debug)"')).out, CMD_PATH + "\n");
    await dbg.install();
    assert.equal(await sh("ls -A /tmp/.dbg | tr '\\n' ' '"), "chan.pid ev ");
    assert.equal((await vm.exec("cat", [HOOK_PATH])).stdout, FILES.hook);
    assert.equal((await vm.exec("cat", [CMD_PATH])).stdout, FILES.cmd);
    assert.equal(await sh(`stat -c %a ${CMD_PATH}; cat ${HOOK_PATH} ${CMD_PATH} | tr -cd '\\r' | wc -c`), "755\n0\n");
  });

  test("step sequences as every image's bash makes them, and the ones the design asks for: set -e, an EXIT trap, reading the keyboard", async () => {
    const T = "t.sh world two";
    assert.equal(seq((await session(`debug ${T}`, () => "s")).stops),
      "t.sh:2 t.sh:7 t.sh:8 t.sh:9 t.sh:10 t.sh:11 t.sh:10 t.sh:11 t.sh:13 t.sh:3 t.sh:4 t.sh:5 lib.sh:1 lib.sh:2 t.sh:14 t.sh:14* t.sh:15* t.sh:14* t.sh:15* t.sh:14* t.sh:17 t.sh:17* t.sh:17* t.sh:18 t.sh:19 t.sh:20");
    assert.equal(seq((await session(`debug ${T}`, () => "n")).stops),
      "t.sh:2 t.sh:7 t.sh:8 t.sh:9 t.sh:10 t.sh:11 t.sh:10 t.sh:11 t.sh:13 t.sh:14 t.sh:15* t.sh:14* t.sh:15* t.sh:14* t.sh:17 t.sh:18 t.sh:19 t.sh:20");
    assert.match(seq((await session(`debug ${T}`, (s) => (s.path === "lib.sh" ? "o" : "s"))).stops), / t\.sh:5 lib\.sh:1 t\.sh:14 /);
    assert.equal(seq((await session(`debug ${T}`, () => "c 11 15")).stops), "t.sh:2 t.sh:11 t.sh:11 t.sh:15* t.sh:15*");
    // the hook knows breakpoint lines, not files: line 2 stops in lib.sh too (every image's bash does); decide() of steps.js sends such a stop on
    assert.equal(seq((await session(`debug ${T}`, () => "c 2")).stops), "t.sh:2 lib.sh:2");
    assert.equal(seq((await session(`debug ${T}`, () => "x")).stops), "t.sh:2");
    // Step out stops at a breakpoint still inside the function it leaves (line 5 of greet), not only after it
    assert.match(seq((await session(`debug ${T}`, (s) => (s.line === 4 ? "o 5" : s.line === 5 ? "x" : "s"))).stops), / t\.sh:4 t\.sh:5$/);
    // a stop carries $? as it was before the command (line 19 is `false`), in each trap text
    for (const pol of ["s", "n", "c 20"]) assert.equal((await session(`debug ${T}`, () => pol)).stops.find((s) => s.line === 20)?.status, 1, pol);
    assert.equal(seq((await session("debug main2.sh", () => "s")).stops), "main2.sh:2 main2.sh:3 lib2.sh:1 lib2.sh:2 lib2.sh:3 main2.sh:4");
    assert.equal(seq((await session("debug main2.sh", () => "n")).stops), "main2.sh:2 main2.sh:3 main2.sh:4");
    assert.equal(seq((await session("debug sete.sh", () => "s")).stops), "sete.sh:2 sete.sh:3 sete.sh:4 sete.sh:4 sete.sh:5");
    assert.equal(seq((await session("debug traps.sh", () => "s")).stops),
      "traps.sh:2 traps.sh:3 traps.sh:4 traps.sh:5 traps.sh:5 traps.sh:6 traps.sh:7* traps.sh:7 traps.sh:8 traps.sh:1");
    assert.equal(seq((await session("debug reads.sh <<< Anna", () => "s")).stops), "reads.sh:2 reads.sh:3");
    // a script's own IFS does not change how the reply is split: the breakpoint after IFS=$'\n' still counts
    assert.equal(seq((await session("debug ifs.sh", () => "s 7")).stops), "ifs.sh:3 ifs.sh:4 ifs.sh:5 ifs.sh:6 ifs.sh:7 ifs.sh:8");
    assert.equal(seq((await session("debug ifs.sh", () => "c 5 7")).stops), "ifs.sh:3 ifs.sh:5 ifs.sh:7");
  });

  test("Next line: a breakpoint inside the function it passes over, a later command of the same line with a breakpoint, the caller's command on the line a function was on", async () => {
    const cmds = (stops) => stops.map((s) => `${s.line}:${s.cmd}`).join(" | ");
    assert.match(seq((await session("debug t.sh x", () => "n 4")).stops), / t\.sh:13 t\.sh:4 t\.sh:5 t\.sh:14 /);
    assert.equal(cmds((await session("debug sameline.sh", () => "n 3")).stops), "2:f | 3:echo a | 3:echo b | 4:echo end");
    // Next line in f, which is all on line 2: back in the caller, `echo after` on that same line 2 is another place
    assert.equal(cmds((await session("debug sameline.sh", (s) => (s.cmd === "f" ? "s" : "n"))).stops),
      "2:f | 2:f | 2:echo in | 2:echo after | 3:echo a | 4:echo end");
  });

  test("a file sourced by a relative name after a cd is named by where it is", async () => {
    const { stops: got } = await session("debug lib/cdsrc.sh", () => "s");
    const inHelper = got.filter((s) => s.path === "lib/helper.sh");
    assert.equal(inHelper.map((s) => s.line).join(" "), "1 2");
    assert.equal(inHelper[0].src, `${PROJECT}/lib/./helper.sh`);
    assert.equal(got[0].path, "lib/cdsrc.sh");
  });

  test("the same output, exit code and files as bash, stepping every command and continuing; the visitor's shell untouched", async () => {
    const made = () => sh('for f in $(find made -type f 2>/dev/null | sort); do echo "== $f"; cat "$f"; done');
    for (const [cmd, input] of [["t.sh world two"], ["sete.sh"], ["exit5.sh"], ["traps.sh"], ["owndebug.sh"], ["reads.sh", "Anna"],
      ["syntax.sh"], ["execs.sh"], ["main2.sh"], ["vars.sh Anna"], ["big.sh"], ["stack.sh"], ["byeexit.sh"], ["lib/cdsrc.sh"],
      ["lastarg.sh"], ["xtrace.sh"], ["extdebug.sh"], ["ifs.sh"], ["env.sh"], ["files.sh x 'y z'"]]) {
      const tail = input ? ` <<< ${input}` : "";
      const plain = await typed(`bash ${cmd}${tail}`), plainFiles = await made();
      for (const pol of ["s", "n", "o", bpsOf(cmd), "c 99"]) {
        const d = await session(`debug ${cmd}${tail}`, () => pol);
        assert.equal(d.out, plain.out, `${cmd} [${pol}]`);
        assert.equal(d.status, plain.status, `${cmd} [${pol}]`);
        assert.equal(await made(), plainFiles, `${cmd} [${pol}]: files`);
        assert.ok(d.stops.length > 0, `${cmd} [${pol}]: no stop`);
        assert.equal(d.end.status, plain.status, `${cmd} [${pol}]: end event`);
      }
    }
    assert.match(await made(), /== made\/a\.txt\none\nline 1\nline 2\nline 3\n[\s\S]*== made\/args\.txt\nx\ny z\n/);
    // run free from the first stop: a script that looks for the hook finds nothing, and $_ is still right
    for (const cmd of ["introspect.sh", "lastarg.sh", "xtrace.sh", "extdebug.sh"]) {
      const free = await session(`debug ${cmd}`, () => "x"), plain = await typed(`bash ${cmd}`);
      assert.equal(free.out, plain.out, `${cmd} [x]`);
    }
    const shell = (await typed('trap -p; echo "BASH_ENV=[$BASH_ENV] flags=$-"; declare -F | grep -c __dbg; ls -A /tmp/.dbg | tr "\\n" " "')).out;
    assert.match(shell, /^BASH_ENV=\[\] flags=[^T\n]*\n0\nchan\.pid ev $/);
  });

  test("expected to differ, and only as their fixtures say: $PPID, set -v, a script that looks for the trap while stepped", async () => {
    assert.equal((await typed("bash ppid.sh")).out, "parent=bash\n");
    assert.equal((await session("debug ppid.sh", () => "s")).out, "parent=debug\n");
    const plainV = await typed("bash verbose.sh");
    for (const pol of ["s", "c 99"]) {
      const d = await session("debug verbose.sh", () => pol);
      assert.notEqual(d.out, plainV.out);
      assert.equal(d.out.split("\n").filter((l) => !/^\{ .*__dbg_[xy]/.test(l)).join("\n"), plainV.out, `verbose.sh [${pol}]`);
    }
    const stepped = await session("debug introspect.sh", () => "s");
    assert.match(stepped.out, /^flags=hBT\ntrap -- '\{ __dbg_q/);
    // set -a exports the hook's own names too; a trace sent to another fd (BASH_XTRACEFD) shows the hook's commands
    assert.equal((await typed("bash allexport.sh")).out, "0\n");
    assert.match((await session("debug allexport.sh", () => "s")).out, /^[1-9]\d*\n$/);
    const plainX = (await typed("bash xtracefd.sh")).out.split("\n"), traced = (await session("debug xtracefd.sh", () => "s")).out.split("\n");
    assert.ok(traced.length > plainX.length);
    let i = 0;
    for (const l of traced) if (l === plainX[i]) i++;
    assert.equal(i, plainX.length, "every line of Run's, in its order");
  });

  test("a background block still held at a stop when the script ends runs on to its end, as under bash: the same lines, none of it left, also with set -e and an ERR trap", async (t) => {
    for (const name of ["bgblock.sh", "bgerr.sh"]) await t.test(name, async () => {
      const lines = () => (clean(seen).match(/\b(?:m|bg)\d\b|ERR-fired/g) || []).sort().join(" ");
      const left = async () => (await sh("ps -eo args")).split("\n").filter((a) => a.includes(name));
      const settled = async (what) => {
        for (const end = Date.now() + 15000; Date.now() < end; await sleep(100)) if (lines().includes("bg3") && !(await left()).length) return lines();
        assert.fail(`${name}, ${what}: the block did not run to its end; the terminal showed ${JSON.stringify(lines())}, still running: ${JSON.stringify(await left())}`);
      };
      await typed(`bash ${name}`);
      const plain = await settled("bash");
      // as the page does it: the script's own stops get Next line; a stop of the block waits its turn, which does not
      // come before the end (the page answers no stop of a session that is over)
      // The script's last stop waits (up to 5 s) until the block is held at one: else, on a quick image, the script can
      // end before the block's first command, and the block runs free without ever stopping
      let main = null, held;
      const blockHeld = new Promise((ok) => (held = ok));
      const d = await session(`debug ${name}`, (s) => {
        if ((main ??= s.pid) !== s.pid) return held(), null;
        if (s.cmd !== "echo m2") return "n";
        Promise.race([blockHeld, sleep(5000)]).then(() => dbg.resume(s, "n"));
        return null;
      });
      assert.ok(d.stops.some((s) => s.pid !== main), "the block never stopped");
      assert.equal(await settled("debug, Next line"), plain);
    });
  });

  test("stdout, stderr and the exit status each the same as bash, in every mode; a script's functions and aliases named like the hook's builtins stay the script's", async (t) => {
    const run = async (cmd, input) => {
      const r = await Promise.race([vm.exec("bash", ["-c", cmd], { cwd: PROJECT, input }), sleep(20000).then(() => null)]);
      return r && { out: r.stdout, err: r.stderr, status: r.exitCode };      // null: it hung
    };
    const list = [["t.sh world two"], ["sete.sh"], ["exit5.sh"], ["traps.sh"], ["reads.sh", "Anna\n"], ["syntax.sh"], ["execs.sh"],
      ["lastarg.sh"], ["xtrace.sh"], ["extdebug.sh"], ["ifs.sh"], ["noclobber.sh"], ["tmout.sh"], ["same/main.sh"],
      ...FIXTURES.filter((f) => f.path.startsWith("shadow/")).map((f) => [f.path])];
    for (const [cmd, input] of list) await t.test(cmd, async () => {
      const plain = await run(`bash ${cmd}`, input);
      for (const pol of ["s", "n", "o", bpsOf(cmd), "c 99", "x"]) {
        policy = () => pol;
        assert.deepEqual(await run(`debug ${cmd}`, input), plain, `${cmd} [${pol}]`);
      }
    });
    // and the variables: at the last line (top level) the dump is whole and there are no locals
    for (const { path } of FIXTURES.filter((f) => f.path.startsWith("shadow/"))) await t.test(path + ": variables", async () => {
      const last = +bpsOf(path).split(" ").at(-1);
      const at = new Promise((ok) => { policy = (s) => (s.line === last ? (ok(s), null) : "s"); });
      const done = run(`debug ${path}`);
      const s = await Promise.race([at, sleep(20000).then(() => null)]);
      assert.ok(s, "no stop at the last line");
      try {
        const r = await dbg.read(s);
        assert.ok(r.vars.has("PATH") && r.locals === null, `${[...r.vars.keys()].slice(0, 3)} / ${r.locals}`);
      } finally { dbg.resume(s, "x"); await done; }
    });
  });

  test("two files sourced by the same name from two folders are each themselves, also to a breakpoint", async () => {
    assert.equal(seq((await session("debug same/main.sh", () => "s")).stops),
      "same/main.sh:3 same/main.sh:4 same/d1/x.sh:1 same/d1/x.sh:2 same/main.sh:5 same/main.sh:6 same/d2/x.sh:1 same/d2/x.sh:2 same/main.sh:7");
    // Continue from the first stop, as the page does it (decide): the hook stops on line 2 of both files, the page
    // shows only the one the breakpoint is in
    for (const file of ["same/d2/x.sh", "same/d1/x.sh"]) {
      const bps = new Map([[file, new Set([2])]]), shown = [];
      let intent = null, prev = null;
      const d = await session("debug same/main.sh", (s) => {
        intent ??= { sess: s.sess, mode: "c", from: s, bps };
        const r = prev ? decide(s, prev, intent) : null;      // the first stop is where Continue was pressed
        prev = s;
        if (r !== null) return r;
        shown.push(s);
        return reply("c", bps);
      });
      assert.equal(seq(d.stops), "same/main.sh:3 same/d1/x.sh:2 same/d2/x.sh:2");
      assert.equal(seq(shown), `same/main.sh:3 ${file}:2`);
    }
  });

  test("the variables under set -C; a stop held longer than the script's TMOUT; the dump files of finished stops are emptied", async () => {
    const at7 = new Promise((ok) => { policy = (s) => (s.line === 7 ? (ok(s), null) : "s"); });
    const runC = typed("debug noclobber.sh"), s7 = await at7;
    try { assert.equal((await dbg.read(s7)).vars.get("x")?.value, "3"); } finally { dbg.resume(s7, "x"); await runC; }

    const d = await session("debug tmout.sh", (s) => (s.line === 4 ? (setTimeout(() => dbg.resume(s, "s"), 2500), null) : "s"));
    assert.equal(seq(d.stops), "tmout.sh:3 tmout.sh:4 tmout.sh:5 tmout.sh:6");

    // t.sh at line 18: its pipeline and $( ) copies have stopped and ended; their dumps are empty files now
    const at18 = new Promise((ok) => { policy = (s) => (s.line === 18 ? (ok(s), null) : "s"); });
    const runT = typed("debug t.sh x"), s18 = await at18;
    const dir = `/tmp/.dbg/s.${s18.sess}`;
    try {
      assert.ok(+(await sh(`ls ${dir} | grep -c '^v\\.'`)) > 1, "copies stopped");
      assert.equal(await sh(`cd ${dir} && find . -size +0 \\( -name 'v.*' -o -name 'l.*' \\) | sort`), `./l.${s18.pid}\n./v.${s18.pid}\n`);
    } finally { dbg.resume(s18, "x"); await runT; }
  });

  test("one event stays under the 4096 bytes a pipe writes whole: a long path or command is cut, counted in bytes", async () => {
    // folders of two-byte letters: one path under 3000 bytes, one over
    const seg = "é".repeat(100), mk = (n) => `${PROJECT}/deep/${Array(n).fill(seg).join("/")}`;
    for (const [dir, whole] of [[mk(14), true], [mk(16), false]]) {
      await vm.exec("sh", ["-c", 'mkdir -p "$0" && printf "echo %s\\n" "$1" > "$0/s.sh"', dir, "ü".repeat(600)]);
      const n0 = stops.length, e0 = ends.length;
      policy = () => "s";
      await vm.exec("bash", ["-c", 'LC_ALL=C.UTF-8 debug "$0"', `${dir}/s.sh`], { cwd: PROJECT });
      await until(() => ends.length > e0, 10000);
      const s = stops[n0];
      assert.equal(s.src, whole ? `${dir}/s.sh` : "(path too long)");
      assert.ok(Buffer.byteLength(s.cmd) <= 502, "the command: 500 bytes and at most one cut letter");
      assert.equal(starts.find((e) => e.sess === s.sess)?.script, "(path too long)", "the start event's path: over 2000 bytes");
    }
    await sh("rm -rf deep");
  });

  test("a script named with a tab is stepped to its end; forged event lines are dropped", async () => {
    await sh("cp main2.sh \"$(printf 'a\\tb.sh')\"");
    const plain = await typed("bash a?b.sh"), d = await session("debug a?b.sh", () => "s");
    assert.equal(d.out, plain.out);
    assert.equal(d.stops.length, 6);
    assert.ok(d.stops.every((s) => !s.src.includes("\t")) && d.stops[0].src === `${PROJECT}/a b.sh` && d.stops[0].path === null);
    assert.equal(starts.at(-1).script, "a b.sh");
    assert.equal(starts.at(-1).path, null);
    await sh("rm -f a?b.sh");

    const counts = [starts.length, stops.length, ends.length];
    await sh("mkdir -p /tmp/.dbg/s.424242");      // a session folder without the pipe the forged stop names
    policy = () => "s";
    const forged = ["start\t5\t/p\ta\tb.sh\t5", "start\t5\t/p\tt.sh\t1", "start\t5\t/p\tt.sh\t0", "stop\t5\t9\t3\ts\t1\t0\t0\tc\td",
      "stop\t5\tx\t3\ts\t1\t0\t0\tc", "end\t5", "end\tx\t0", "x".repeat(70000) + "\tend\t5\t0", "stop\t424242\t4242\t1\t/p/t.sh\t1\t0\t0\tc"];
    await vm.exec("sh", ["-c", 'cat > /tmp/.dbg/ev'], { input: forged.join("\n") + "\nend\t999999\t0\n" });
    await until(() => ends.some((e) => e.sess === 999999), 10000);
    assert.deepEqual([starts.length, stops.length, ends.length], [counts[0], counts[1] + 1, counts[2] + 1]);
    assert.equal(stops.at(-1).pid, 4242);
    await sleep(500);      // the channel had the reply for the invented pid: it must have made nothing
    assert.equal(await sh("ls -A /tmp/.dbg/s.424242 | wc -l; rm -rf /tmp/.dbg/s.424242"), "0\n");
  });

  test("sudo debug is refused, not left waiting", async () => {
    const r = await typed("sudo debug reads.sh", 20000);
    assert.equal(r.status, 2);
    assert.match(r.out, /debug: run it without sudo/);
  });

  test("a stop's variables: locals, arrays, arguments, UTF-8, a 10,000-element array, a dump over DUMP_MAX", async () => {
    // a stop's files are read while it is held (line 10: inside show, after s was changed)
    const held = new Promise((ok) => { policy = (s) => (s.line === 10 ? (ok(s), null) : "s"); });
    const run = typed("debug vars.sh Anna");
    const s10 = await held, r = await dbg.read(s10), base = await dbg.base(s10.sess);
    assert.deepEqual([...r.locals].sort(), ["count", "parts", "who"]);
    assert.equal(r.cut, false);
    assert.equal(r.vars.get("s").value, "changed in show");
    assert.deepEqual(r.vars.get("ages").value.find(([k]) => k === "ben b"), ["ben b", "27"]);
    assert.equal(r.vars.get("u").value, "ő ü 漢");
    assert.deepEqual(r.vars.get("__dbg_a").value, [["0", "Anna"]]);
    assert.ok(!base.has("who") && base.has("PATH"));
    dbg.resume(s10, "x"); await run;
    // outside a function there are no locals: null, not an empty list
    const top = new Promise((ok) => { policy = (s) => (ok(s), null); });
    const runTop = typed("debug vars.sh Anna");
    const s2 = await top;
    assert.equal((await dbg.read(s2)).locals, null);
    dbg.resume(s2, "x"); await runTop;
    // big.sh: 271 KB of dump, read whole
    const last = new Promise((ok) => { policy = (s) => (s.line === 5 ? (ok(s), null) : "s"); });
    const runBig = typed("debug big.sh");
    const s5 = await last, b = await dbg.read(s5);
    assert.equal(b.cut, false);
    assert.equal(b.vars.get("big").value.length, 10000);
    dbg.resume(s5, "x"); await runBig;
    // huge.sh: 1.2 MB in one variable: cut, and what came before it is kept
    const over = new Promise((ok) => { policy = (s) => (s.line === 4 ? (ok(s), null) : "s"); });
    const runHuge = typed("debug huge.sh");
    const s4 = await over, h = await dbg.read(s4);
    assert.equal(h.cut, true);
    assert.ok(h.vars.has("PATH"));
    dbg.resume(s4, "x"); await runHuge;
    await assert.rejects(dbg.read({ pid: 1, sess: "../x" }), /not a stop/);
    assert.throws(() => dbg.resume(s4, "s; rm -rf ~"), /not a reply/);
  });

  test("Shell.debug types the command like Run, and not into a busy terminal", async () => {
    const hold = new Promise((ok) => { policy = (s) => (ok(s), null); });
    seen = "";
    assert.deepEqual(await shell.debug("reads.sh"), { busy: false });
    const first = await hold;
    assert.deepEqual(await shell.debug("reads.sh"), { busy: true });
    dbg.resume(first, "x");
    await until(() => seen.includes("Name: "));
    await pty.write("Ben\n");
    await until(() => seen.includes("Hello, Ben"));
    await assert.rejects(shell.debug("-c"), /not a file name/);
  });

  // Stop. What may be left: the processes the visitor started outside the session (keep), the terminal's shells.
  const keep = new Set();
  let heldStop = null;
  const hold = (line) => (s) => (line === undefined || s.line === line ? ((heldStop = s), null) : "s");
  /** -> [[pid, comm, cmdline]] of every `sleep`, `debug` and `bash X.sh` but keep, and but the image's boot script's
   *  own `sleep 1` (its parent is a kw-init that is not pid 1; an orphan's parent is pid 1, also named kw-init), and
   *  but a dead one that pid 1 has not reaped yet (Alpine's: a killed `sleep` stays a zombie for up to some 300 ms) */
  const procs = async () => (await sh(`for p in /proc/[0-9]*; do [ "$(cut -d' ' -f3 $p/stat)" = Z ] && continue; u=$(cut -d' ' -f4 $p/stat); printf '%s\\t%s\\t%s\\t%s\\n' "\${p#/proc/}" "$(cat $p/comm)" "$(tr '\\0' ' ' < $p/cmdline)" "$u $(cat /proc/$u/comm)"; done 2>/dev/null; true`))
    .split("\n").map((l) => l.split("\t")).filter(([pid, c, a, up]) => !keep.has(+pid) && !(up?.endsWith(" kw-init") && up !== "1 kw-init") && (c === "sleep" || c === "debug" || /^bash \S+\.sh/.test(a ?? "")))
    .map((p) => p.slice(0, 3));
  const sleeping = async (n) => { while ((await procs()).filter(([, c]) => c === "sleep").length < n) await sleep(25); };
  /** what Stop must leave: the session's end reported once, none of its stops shown after Stop, nothing of it left */
  async function afterStop(sess, stopsBefore, status, what) {
    assert.deepEqual(ends.filter((e) => e.sess === sess).map((e) => e.status), [status], `${what}: its end`);
    assert.equal(stops.filter((s) => s.sess === sess).length, stopsBefore, `${what}: a stop shown after Stop`);
    assert.deepEqual(await procs(), [], `${what}: left behind`);
    assert.equal(await sh("ls -A /tmp/.dbg | tr '\\n' ' '"), "chan.pid ev ", `${what}: the folders`);
    for (const p of keep) assert.equal(await sh(`[ -d /proc/${p} ] && echo alive`), "alive\n", `${what}: the visitor's own program`);
  }
  const mine = (sess) => stops.filter((s) => s.sess === sess).length;

  test("Stop: held at a stop, in a pipeline's copy, running free and under the trap, with children, in a read, catching INT, with an EXIT trap; job control on and off", async (t) => {
    keep.add(+/keep=(\d+)/.exec((await typed("sleep 7777 & echo keep=$!")).out)[1]);
    const started = () => seen.includes("started");
    const cases = [      // command, its answers, ready to be stopped, sleeps it has by then, ends by Ctrl+C
      ["t.sh x", hold(11), () => heldStop, 0, true],
      ["t.sh x", hold(15), () => heldStop?.sub > 0, 0, true],
      ["busy.sh", () => "x", started, 1, true],
      ["busy.sh", () => "c 99", started, 1, true],
      ["child.sh", () => "x", started, 2, true],
      ["reads.sh", () => "x", () => seen.includes("Name: "), 0, true],
      ["trapint.sh", () => "x", started, 0, false],
      ["trapint.sh", () => "s", started, 0, false],      // stepped: after Ctrl+C its INT trap's commands stop, Stop answers them
      ["trapall.sh", () => "x", started, 0, false],      // TERM caught too: only KILL ends it
      ["byeexit.sh", hold(5), () => heldStop, 0, true],
      ["selfstop.sh", () => "x", started, 0, true],      // stopped itself (kill -STOP $$): goes on, gets the Ctrl+C
    ];
    for (const prefix of ["", "set +m; "]) for (const [cmd, pol, ready, sleeps, byCtrlC] of cases) await t.test(prefix + cmd, async () => {
      const what = prefix + cmd, n0 = starts.length;
      policy = pol; heldStop = null; seen = "";
      await pty.write(`${prefix}debug ${cmd}\n`);
      await until(() => starts.length > n0 && ready());      // a start newer than n0: this case's session, not the one before
      await sleeping(sleeps);
      const { sess } = starts.at(-1), before = mine(sess);
      assert.deepEqual(await dbg.stop(pty, sess), { ended: byCtrlC }, what);
      await afterStop(sess, before, byCtrlC ? 130 : null, what);
      if (cmd === "byeexit.sh") {      // its EXIT trap ran to its end, its stops answered by Stop
        assert.match(clean(seen), /bye from EXIT/);
        assert.equal(await sh("ls made-by-script.txt 2>&1 >/dev/null | wc -l"), "1\n");
      }
      assert.match((await typed("echo alive-$((6*7))")).out, /alive-42/, `the terminal after ${what}`);
    });
    await typed("set -m");
    // a second debug of the same script, as the page starts it, runs as before
    const plain = await typed("bash t.sh"), e0 = ends.length;
    policy = () => "s"; stops = []; seen = "";
    assert.deepEqual(await shell.debug("t.sh"), { busy: false });
    await until(() => ends.length > e0);
    assert.equal(ends.at(-1).status, plain.status);
    assert.equal(stops.length, 26);
  });

  test("Stop with job control off in a nested bash: the script and its background child end, both shells live", async () => {
    const outer = (await typed("echo $$")).out;
    const prompt = async (line) => { seen = ""; await pty.write(line); await until(() => /⇒ $/.test(clean(seen))); };
    await prompt("bash\n");      // typed before the prompt, a line would be shown twice
    const inner = (await typed("set +m; echo $$")).out;
    assert.notEqual(inner, outer);
    // a program of the visitor's in the inner shell's own group, which is also the session's group
    const own = +/own=(\d+)/.exec((await typed("sleep 8888 & echo own=$!")).out)[1];
    keep.add(own);
    for (const [cmd, sleeps, byCtrlC] of [["busy.sh", 1, true], ["trapall.sh", 0, false]]) {
      const n0 = starts.length;
      policy = () => "x"; seen = "";
      await pty.write(`debug ${cmd}\n`);
      await until(() => starts.length > n0 && seen.includes("started"));
      await sleeping(sleeps);
      const { sess } = starts.at(-1), before = mine(sess);
      assert.deepEqual(await dbg.stop(pty, sess), { ended: byCtrlC }, cmd);
      await afterStop(sess, before, byCtrlC ? 130 : null, `nested ${cmd}`);
      assert.equal((await typed("echo $$")).out, inner);
    }
    await sh(`kill ${own}`);
    keep.delete(own);
    await prompt("exit\n");
    assert.equal((await typed("echo $$")).out, outer);
  });

  test("Stop of a debug in the background types nothing: a half-typed line stays", async () => {
    for (const [prefix, pol, ready] of [["", () => "x", () => seen.includes("started")], ["set +m; ", hold(), () => heldStop]]) {
      const n0 = starts.length;
      policy = pol; heldStop = null; seen = "";
      await pty.write(`${prefix}debug busy.sh &\n`);
      await until(() => starts.length > n0 && ready());
      await sleeping(prefix ? 0 : 1);
      await pty.write("echo ty");
      const { sess } = starts.at(-1), before = mine(sess);
      assert.deepEqual(await dbg.stop(pty, sess), { ended: false }, prefix);
      await afterStop(sess, before, null, `${prefix}debug busy.sh &`);
      seen = "";
      await pty.write("ped-$((6*7))\n");
      await until(() => clean(seen).includes("typed-42"));
    }
    await typed("set -m");
  });

  test("after Stop or Ctrl+C the terminal is as after Run: its settings back, a new line, nothing more of the typed line", async () => {
    const tty = async () => (await typed("stty -a | grep -o -E -- '-?(echo|icanon) ' | tr -d '\\n'")).out;
    const got = {};
    for (const how of ["bash", "debug, Ctrl+C", "debug, Stop"]) {
      const n0 = starts.length, e0 = ends.length;
      policy = () => "x"; seen = "";
      await pty.write(`${how.split(",")[0]} sttynoecho.sh; echo AFTER-$((6*7))\n`);
      await until(() => clean(seen).includes("started") && (how === "bash" || starts.length > n0));
      if (how === "debug, Stop") assert.deepEqual(await dbg.stop(pty, starts.at(-1).sess), { ended: true });
      else await pty.write("\x03");
      await until(() => /\n[^\n]*⇒ $/.test(clean(seen)) && (how === "bash" || ends.length > e0));
      const screen = clean(seen);
      got[how] = { after: screen.includes("AFTER-42"), newLine: !/\^C[^\n]/.test(screen), tty: await tty() };
      if (how !== "bash") {
        assert.deepEqual(ends.slice(e0).map((e) => e.status), [130], how);
        assert.equal(await sh("ls -A /tmp/.dbg | tr '\\n' ' '"), "chan.pid ev ", how);
      }
      await typed("stty sane");
    }
    assert.deepEqual(got.bash, { after: false, newLine: true, tty: "icanon echo " });
    assert.deepEqual(got["debug, Ctrl+C"], got.bash);
    assert.deepEqual(got["debug, Stop"], got.bash);
  });

  test("Ctrl+C to a script that catches it and exits 0: the typed line goes on, as after bash", async () => {
    for (const how of ["bash", "debug"]) {
      const n0 = starts.length, e0 = ends.length;
      policy = () => "x"; seen = "";
      await pty.write(`${how} trapexit0.sh; echo AFTER-$((6*7))\n`);
      await until(() => clean(seen).includes("started") && (how === "bash" || starts.length > n0));
      await pty.write("\x03");
      await until(() => /\n[^\n]*⇒ $/.test(clean(seen)) && (how === "bash" || ends.length > e0));
      assert.ok(clean(seen).includes("AFTER-42"), how);
      if (how === "debug") assert.deepEqual(ends.slice(e0).map((e) => e.status), [0]);
    }
  });

  test("Stop of a script that starts a program every few milliseconds leaves none, five times, job control on and off", async () => {
    for (const prefix of ["", "set +m; "]) for (let i = 1; i <= 5; i++) {
      const n0 = starts.length;
      policy = () => "x"; seen = "";
      await pty.write(`${prefix}debug forkloop.sh\n`);
      await until(() => starts.length > n0 && seen.includes("started"));
      await sleeping(3);
      const { sess } = starts.at(-1), before = mine(sess);
      // Ctrl+C may not end it: bash goes on when the command it waited for ended normally (here the 0.02 s sleep,
      // which can end between the freeze and the Ctrl+C); then it is killed. Either way nothing may be left.
      const { ended } = await dbg.stop(pty, sess);
      await afterStop(sess, before, ended ? 130 : null, `${prefix}forkloop.sh, run ${i}`);
    }
    await typed("set -m");
  });

  test("Stop after Ctrl+Z (the job stopped, the prompt back) ends it and types nothing", async () => {
    const n0 = starts.length;
    policy = () => "x"; seen = "";
    await pty.write("debug busy.sh\n");
    await until(() => starts.length > n0 && seen.includes("started"));
    await sleeping(1);
    await pty.write("\x1a");
    await until(() => /Stopped[\s\S]*⇒ $/.test(clean(seen)));
    await pty.write("echo ty");
    const { sess } = starts.at(-1), before = mine(sess);
    assert.deepEqual(await dbg.stop(pty, sess), { ended: false });
    await afterStop(sess, before, null, "after Ctrl+Z");
    seen = "";
    await pty.write("ped-$((6*7))\n");
    await until(() => clean(seen).includes("typed-42"));
  });

  test("Stop after the end changes nothing: no second end, nothing typed", async () => {
    const n0 = starts.length;
    policy = () => "x";
    await typed("debug t.sh x");      // the end event may be here already or still on its way
    const { sess } = starts[n0];
    await pty.write("echo ty");
    assert.deepEqual(await dbg.stop(pty, sess), { ended: true });
    assert.deepEqual(ends.filter((e) => e.sess === sess).map((e) => e.status), [0]);
    assert.deepEqual(await dbg.stop(pty, sess), { ended: true });
    seen = "";
    await pty.write("ped-$((6*7))\n");
    await until(() => clean(seen).includes("typed-42"));
    await assert.rejects(dbg.stop(pty, 1), /not a session/);
  });

  test("Stop pressed twice ends once; a forged end does not make Stop skip a running session", async () => {
    const n0 = starts.length;
    policy = () => "x"; seen = "";
    await pty.write("debug busy.sh\n");
    await until(() => starts.length > n0 && seen.includes("started"));
    await sleeping(1);
    const { sess } = starts.at(-1);
    await vm.exec("sh", ["-c", 'printf "end\\t%s\\t0\\n" "$0" > /tmp/.dbg/ev', String(sess)]);
    await until(() => ends.some((e) => e.sess === sess));
    const [a, b] = await Promise.all([dbg.stop(pty, sess), dbg.stop(pty, sess)]);
    assert.deepEqual([a, b], [{ ended: true }, { ended: true }]);
    assert.deepEqual(ends.filter((e) => e.sess === sess).map((e) => e.status), [0, 130]);
    assert.deepEqual(await procs(), []);
    assert.match((await typed("echo alive-$((6*7))")).out, /alive-42/);
    await sh(`kill ${[...keep].join(" ")}`);
    keep.clear();
  });

  test("Stop of a forged session ends nothing: a program named debug that the terminal did not start lives", async () => {
    // a copy of bash waiting on a pipe, not of sleep: Alpine's and Ubuntu's sleep are one program for many names, which refuses the name debug
    const fake = +(await sh('mkdir -p /tmp/fake && cp "$(command -v bash)" /tmp/fake/debug && mkfifo /tmp/fake/p && { /tmp/fake/debug -c "read x <> /tmp/fake/p" </dev/null >/dev/null 2>&1 & echo $!; }'));
    await vm.exec("sh", ["-c", 'printf "start\\t%s\\t/tmp\\tt.sh\\t%s\\n" "$0" "$0" > /tmp/.dbg/ev', String(fake)]);
    await until(() => starts.some((e) => e.sess === fake));
    assert.deepEqual(await dbg.stop(pty, fake), { ended: false });
    assert.equal(await sh(`cat /proc/${fake}/comm`), "debug\n");
    assert.deepEqual(ends.filter((e) => e.sess === fake).map((e) => e.status), [null]);
    await sh(`kill ${fake}; rm -rf /tmp/fake`);
  });

  test("the channel removed or killed: it is installed again, and one channel runs", async () => {
    const one = async (what) => {
      assert.equal(seq((await session("debug t.sh x", () => "x")).stops), "t.sh:2", what);
      assert.equal(await sh("ls -A /tmp/.dbg | tr '\\n' ' '; ps -eo args | grep -c '[c]han.pid && exec'; ps -eo args | grep -cx cat"), "chan.pid ev 1\n1\n", what);
    };
    await sh("rm -rf /tmp/.dbg");
    await dbg.ensure();
    await one("removed");
    // killed: its cat ends with it, its output ends, and the page hears of it at once
    const l0 = losts;
    await sh('kill "$(cat /tmp/.dbg/chan.pid)"');
    await until(() => losts > l0, 10000);
    await dbg.install();
    await one("killed");
    await dbg.ensure();
    await one("ensure on a channel that runs changes nothing");
  });

  test("every example prints the same under Debug, stepped command by command, as under Run", async () => {
    for (const x of EXAMPLES) {
      if (x.id === "net") continue;                          // needs the relay; tests/gonogo.test.mjs runs it for real
      await shell.restore(x.files.map((f) => ({ path: f.name ?? f.path, text: f.text })));
      const want = EXPECT[x.id] ?? { file: x.files[0].name ?? x.files[0].path };      // "bug": bash's own syntax message
      const cmd = [want.file, ...(want.args || []).map((a) => `'${a}'`)].join(" ") + (want.input ? ` <<< '${want.input.trim()}'` : "");
      const mask = (t) => t.replace(/\d\d:\d\d:\d\d/g, "hh:mm:ss");     // "lib" prints the time
      const plain = await typed(`bash ${cmd}`), dbgd = await session(`debug ${cmd}`, () => "s");
      assert.equal(mask(dbgd.out), mask(plain.out), x.id);
      assert.equal(dbgd.status, plain.status, x.id);
      assert.ok(dbgd.stops.length > 0, `${x.id} never stopped`);
    }
    await shell.restore(FIXTURES);
  });

  // a number for the report, not a limit: Continue with a breakpoint never reached, over 20,000 turns of a loop
  test("the time of Continue with breakpoints over a long loop, against Run", async (t) => {
    const time = async (go) => { const t0 = Date.now(); await go(); return Date.now() - t0; };
    const plain = await time(() => typed("bash loop.sh", 120000)), cont = await time(() => session("debug loop.sh", (s) => (s.line === 2 ? "c 99" : "x")));
    t.diagnostic(`${image.name}: Run ${plain} ms, Continue with a breakpoint ${cont} ms (${(cont / plain).toFixed(1)} times)`);
  });
});
