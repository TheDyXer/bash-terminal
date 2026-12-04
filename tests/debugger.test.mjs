// The debugger's Linux side on the real images: node --test tests/debugger.test.mjs (needs out/*.erofs: npm run get-image)
// Debug never changes what a script does: every fixture is run with bash and under debug, and must print the same,
// end with the same status and leave the same files. The fixtures marked EXPECTED TO DIFFER say why in their text.
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { createKernel } from "unkernel";
import { Shell, PROJECT } from "../src/shell.js";
import { Debugger, parseEvent, HOOK_PATH, CMD_PATH } from "../src/debugger.js";
import { images } from "./images.mjs";

const src = (f) => readFileSync(new URL("../src/" + f, import.meta.url), "utf8");
const FILES = { hook: src("debug-hook.sh"), cmd: src("debug-cmd.sh") };
const FX = new URL("./fixtures/debug/", import.meta.url);
const FIXTURES = readdirSync(FX, { recursive: true }).map((p) => p.replaceAll("\\", "/")).filter((p) => p.endsWith(".sh"))
  .map((path) => ({ path, text: readFileSync(new URL(path, FX), "utf8") }));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const clean = (s) => s.replace(/\x1b\[[0-9;?]*[a-zA-Z]|\x1b\][^\x07]*\x07|\r/g, "");
const seq = (stops) => stops.map((s) => s.path + ":" + s.line + (s.sub ? "*" : "")).join(" ");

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

after(() => { setTimeout(() => process.exit(0), 200).unref(); });      // the kernel's worker threads keep Node alive otherwise

for (const image of images()) describe(image.name, () => {
  let vm, shell, dbg, pty, seen = "", n = 0;
  let policy = () => "s", stops = [], starts = [], ends = [];
  const until = async (what, ms = 60000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(25)) if (what()) return;
    throw new Error("timed out; the terminal showed:\n" + clean(seen).slice(-1500));
  };
  /** types `cmd; echo M<n>K=$?` -> { out, status }: what came between the typed line and the marker */
  async function typed(cmd, ms) {
    const mark = `M${++n}K`, re = new RegExp(`${mark}=(\\d+)`);
    seen = "";
    await pty.write(`${cmd}; echo ${mark}=$?\n`);
    await until(() => re.test(clean(seen)), ms);
    const text = clean(seen), from = text.indexOf("\n", text.indexOf(`echo ${mark}=$?`)) + 1, m = re.exec(text.slice(from));
    return { out: text.slice(from, from + m.index), status: +m[1] };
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
    assert.match((await typed("type debug")).out, /debug is \/usr\/local\/bin\/debug/);
    await dbg.install();
    assert.equal(await sh("ls -A /tmp/.dbg | tr '\\n' ' '"), "chan.pid ev ");
    assert.equal((await vm.exec("cat", [HOOK_PATH])).stdout, FILES.hook);
    assert.equal((await vm.exec("cat", [CMD_PATH])).stdout, FILES.cmd);
    assert.equal(await sh(`stat -c %a ${CMD_PATH}; cat ${HOOK_PATH} ${CMD_PATH} | tr -cd '\\r' | wc -c`), "755\n0\n");
  });

  test("step sequences (probe1.out), and the ones the design asks for: set -e, an EXIT trap, reading the keyboard", async () => {
    const T = "t.sh world two";
    assert.equal(seq((await session(`debug ${T}`, () => "s")).stops),
      "t.sh:2 t.sh:7 t.sh:8 t.sh:9 t.sh:10 t.sh:11 t.sh:10 t.sh:11 t.sh:13 t.sh:3 t.sh:4 t.sh:5 lib.sh:1 lib.sh:2 t.sh:14 t.sh:14* t.sh:15* t.sh:14* t.sh:15* t.sh:14* t.sh:17 t.sh:17* t.sh:17* t.sh:18 t.sh:19 t.sh:20");
    assert.equal(seq((await session(`debug ${T}`, () => "n")).stops),
      "t.sh:2 t.sh:7 t.sh:8 t.sh:9 t.sh:10 t.sh:11 t.sh:10 t.sh:11 t.sh:13 t.sh:14 t.sh:15* t.sh:14* t.sh:15* t.sh:14* t.sh:17 t.sh:18 t.sh:19 t.sh:20");
    assert.match(seq((await session(`debug ${T}`, (s) => (s.path === "lib.sh" ? "o" : "s"))).stops), / t\.sh:5 lib\.sh:1 t\.sh:14 /);
    assert.equal(seq((await session(`debug ${T}`, () => "c 11 15")).stops), "t.sh:2 t.sh:11 t.sh:11 t.sh:15* t.sh:15*");
    // the hook knows breakpoint lines, not files: line 2 stops in lib.sh too (probe8.out); decide() of steps.js sends such a stop on
    assert.equal(seq((await session(`debug ${T}`, () => "c 2")).stops), "t.sh:2 lib.sh:2");
    assert.equal(seq((await session(`debug ${T}`, () => "x")).stops), "t.sh:2");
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
      for (const pol of ["s", "c 99"]) {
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
      assert.equal(d.out.split("\n").filter((l) => !/^\{ .*__dbg_x/.test(l)).join("\n"), plainV.out, `verbose.sh [${pol}]`);
    }
    const stepped = await session("debug introspect.sh", () => "s");
    assert.match(stepped.out, /^flags=hBT\ntrap -- '\{ __dbg_q/);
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
    // big.sh: 271 KB of dump (probe2.out), whole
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
});
