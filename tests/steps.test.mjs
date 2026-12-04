import { test } from "node:test";
import assert from "node:assert/strict";
import { History, HISTORY_MAX, HISTORY_BYTES, reply, decide, bpLine, toProject, inProject, bpsOf, followBps, pruneBps } from "../src/steps.js";

const V = (o) => new Map(Object.entries(o).map(([k, v]) => [k, { flags: "--", value: v }]));

test("History: a stop keeps what changed; at(i) gives the values as they were", () => {
  const h = new History();
  h.push({ line: 2 }, V({ a: "1", b: "x" })); h.push({ line: 3 }, V({ a: "2", b: "x" })); h.push({ line: 4 }, V({ a: "2" }));
  assert.equal(h.length, 3);
  assert.deepEqual([...h.at(1).vars].map(([k, v]) => [k, v.value]), [["a", "2"], ["b", "x"]]);
  assert.deepEqual([...h.at(1).changed], ["a"]);
  assert.deepEqual([...h.at(2).vars.keys()], ["a"]);
  assert.deepEqual([...h.at(0).changed].sort(), ["a", "b"]);
  assert.equal(h.at(2).stop.line, 4);
});

test("History: at most HISTORY_MAX stops and HISTORY_BYTES of kept values; the oldest go first", () => {
  const h = new History();
  for (let i = 0; i < HISTORY_MAX + 5; i++) h.push({ line: i }, V({ i: String(i) }));
  assert.equal(h.length, HISTORY_MAX);
  assert.equal(h.dropped, 5);
  assert.equal(h.at(0).stop.line, 5);
  assert.equal(h.at(0).vars.get("i").value, "5");
  const big = new History(), huge = "x".repeat(HISTORY_BYTES / 4);
  for (let i = 0; i < 6; i++) big.push({ line: i }, V({ s: huge + i }));
  assert.ok(big.length <= 4 && big.dropped >= 2, `kept ${big.length}`);
  assert.equal(big.at(big.length - 1).vars.get("s").value, huge + 5);
});

test("reply: the mode and every breakpoint line, once, in order", () => {
  const bps = new Map([["t.sh", new Set([11, 3])], ["lib.sh", new Set([3])]]);
  assert.equal(reply("c", bps), "c 3 11");
  assert.equal(reply("s", new Map()), "s");
  assert.equal(reply("x", bps), "x");
});

test("decide: what the page shows and what it sends on", () => {
  const S = (o) => ({ sess: 7, pid: 9, line: 5, src: "t.sh", path: "t.sh", depth: 1, sub: 0, status: 0, cmd: "echo", ...o });
  const bps = new Map([["t.sh", new Set([11])], ["lib.sh", new Set([3])]]);
  const call = S({ line: 13, cmd: 'greet "$1"' }), I = (mode, from = call) => ({ sess: 7, mode, from, bps });
  assert.equal(decide(S({ line: 3, depth: 2, cmd: 'greet "$1"' }), call, I("s")), "s 3 11");      // entering greet
  assert.equal(decide(S({ line: 4, depth: 2, cmd: "local who=$1" }), call, I("s")), null);
  assert.equal(decide(S({ line: 3, path: "t.sh" }), call, I("c")), "c 3 11");                     // line 3 is lib.sh's
  assert.equal(decide(S({ line: 3, path: "lib.sh" }), call, I("c")), null);
  assert.equal(decide(S({ line: 11, path: "lib.sh", depth: 2 }), call, I("n")), "n 3 11");
  assert.equal(decide(S({ line: 14, depth: 1 }), call, I("n")), null);
  const inside = S({ depth: 2 });
  assert.equal(decide(S({ line: 3, depth: 2 }), inside, I("o", inside)), "o 3 11");
  assert.equal(decide(S({ line: 14, depth: 1 }), inside, I("o", inside)), null);
  assert.equal(decide(S({}), call, I("x")), "x");
  assert.equal(decide(S({ sess: 8 }), call, I("s")), "x");                                         // a debug inside
  assert.equal(decide(S({ path: null, line: 11 }), call, I("c")), "c 3 11");                       // outside ~/project
});

test("bpLine: a line without a command moves the breakpoint to the next one that has one", () => {
  const text = "#!/bin/bash\n# count\n\nfor n in 1 2; do\n  echo $n\ndone\n}\nfi\necho end\n";
  assert.equal(bpLine(text, 1), 4);
  assert.equal(bpLine(text, 5), 5);
  assert.equal(bpLine(text, 6), 9);
  assert.equal(bpLine("echo a\n\n", 2), null);
});

test("toProject: where bash's name of a file is in ~/project", () => {
  const P = "/home/user/project";
  assert.equal(toProject("t.sh", P), "t.sh");
  assert.equal(toProject("./lib/a.sh", P), "lib/a.sh");
  assert.equal(toProject(P + "/lib/a.sh", "/tmp"), "lib/a.sh");
  assert.equal(toProject("a.sh", P + "/lib"), "lib/a.sh");
  for (const out of ["../x.sh", "/usr/local/lib/bash-debug/hook.sh", "a b.sh", "/tmp/x.sh"]) assert.equal(toProject(out, P), null, out);
});

// ---- edge cases: look-back after drops, odd indices and names, breakpoints in two files, odd paths ----

// The look-back a History must equal: every stop's whole state, kept as it came.
const model = (pushes) => pushes.map(([stop, vars]) => ({ stop, vars: new Map(vars) }));
const plain = (m) => [...m].map(([k, v]) => [k, v.flags, v.value]).sort((a, b) => (a[0] < b[0] ? -1 : 1));

test("History: after dropping past HISTORY_MAX, every kept stop still rebuilds to its own state", () => {
  const h = new History(), pushes = [];
  for (let i = 0; i < HISTORY_MAX + 250; i++) {
    const o = { n: String(i % 7), keep: "same" };
    if (i % 3 === 0) o["t" + (i % 5)] = String(i);      // names that come and go
    const vars = V(o);
    if (i % 11 === 0) vars.set("arr", { flags: "-a", value: [["0", String(i)], ["1", "b"]] });
    pushes.push([{ line: i }, vars]);
    h.push({ line: i }, vars);
  }
  const want = model(pushes).slice(-HISTORY_MAX);
  assert.equal(h.length, HISTORY_MAX);
  assert.equal(h.dropped, 250);
  for (let i = 0; i < h.length; i++) {
    const got = h.at(i);
    assert.equal(got.stop.line, want[i].stop.line);
    assert.deepEqual(plain(got.vars), plain(want[i].vars), `stop ${i}`);
  }
  // changed at every kept stop, the first included, is against the stop before it, dropped or not
  for (let i = 0; i < h.length; i++) {
    const now = pushes[h.dropped + i][1], before = pushes[h.dropped + i - 1][1];
    const diff = [...new Set([...now.keys(), ...before.keys()])].filter((k) => JSON.stringify(now.get(k)) !== JSON.stringify(before.get(k)));
    assert.deepEqual([...h.at(i).changed].sort(), diff.sort(), `changed at ${i}`);
  }
});

test("History: an index the page held after a drop: dropped + i is the stop's number for good", () => {
  const h = new History();
  for (let i = 0; i < HISTORY_MAX; i++) h.push({ line: i }, V({ i: String(i) }));
  const held = h.dropped + 10;                      // the page looks back at the 11th stop
  for (let i = 0; i < 20; i++) h.push({ line: HISTORY_MAX + i }, V({ i: "x" }));
  assert.equal(h.dropped, 20);
  assert.equal(held - h.dropped, -10);              // that stop is gone: at() says so, it does not show another
  assert.equal(h.at(held - h.dropped), null);
  assert.equal(h.at(35 - h.dropped).stop.line, 35);      // a stop still kept is found by the same number
});

test("History: out-of-range and odd indices give null, never another stop", () => {
  const h = new History();
  assert.equal(h.at(0), null);
  h.push({ line: 1 }, V({ a: "1" }));
  for (const i of [-1, 1, 0.5, NaN, Infinity, "0", null, undefined]) assert.equal(h.at(i), null, String(i));
  assert.equal(h.at(0).stop.line, 1);
});

test("History: a flags-only change is a change (export, readonly)", () => {
  const h = new History();
  h.push({ line: 1 }, V({ a: "1" }));
  h.push({ line: 2 }, new Map([["a", { flags: "-x", value: "1" }]]));
  assert.deepEqual([...h.at(1).changed], ["a"]);
  assert.equal(h.at(1).vars.get("a").flags, "-x");
  assert.equal(h.at(0).vars.get("a").flags, "--");
});

test("History: a name that is gone is in changed and not in vars", () => {
  const h = new History();
  h.push({ line: 1 }, V({ a: "1", b: "2" }));
  h.push({ line: 2 }, V({ a: "1" }));
  assert.deepEqual([...h.at(1).changed], ["b"]);
  assert.ok(!h.at(1).vars.has("b"));
});

test("History: cut is kept per stop, and survives the fold", () => {
  const h = new History();
  h.push({ line: 1 }, V({ a: "1" }), true);
  h.push({ line: 2 }, V({ a: "2" }));
  assert.equal(h.at(0).cut, true);
  assert.equal(h.at(1).cut, false);
  for (let i = 0; i < HISTORY_MAX; i++) h.push({ line: 3 + i }, V({ a: "x" }), i === HISTORY_MAX - 1);
  assert.equal(h.at(0).cut, false);
  assert.equal(h.at(h.length - 1).cut, true);
});

test("History: the byte cap drops old stops and the rest rebuild right; one stop over the cap is kept", () => {
  const h = new History(), huge = "y".repeat(HISTORY_BYTES / 3), pushes = [];
  for (let i = 0; i < 8; i++) {
    const vars = V(i % 2 ? { big: huge + i, n: String(i) } : { n: String(i) });      // big comes and goes
    pushes.push([{ line: i }, vars]);
    h.push({ line: i }, vars);
  }
  assert.ok(h.dropped > 0 && h.length + h.dropped === 8);
  const want = model(pushes).slice(-h.length);
  for (let i = 0; i < h.length; i++) assert.deepEqual(plain(h.at(i).vars), plain(want[i].vars), `stop ${i}`);
  const one = new History();
  one.push({ line: 1 }, V({ s: "z".repeat(HISTORY_BYTES + 10) }));
  assert.equal(one.length, 1);
  assert.equal(one.dropped, 0);
});

test("History: a variable named __proto__ or constructor is kept like any other", () => {
  const h = new History();
  h.push({ line: 1 }, new Map([["__proto__", { flags: "--", value: "p" }], ["constructor", { flags: "--", value: "c" }]]));
  h.push({ line: 2 }, V({ constructor: "d" }));
  assert.deepEqual(plain(h.at(1).vars), [["constructor", "--", "d"]]);
  assert.deepEqual([...h.at(1).changed].sort(), ["__proto__", "constructor"]);
});

test("reply: only whole positive line numbers reach the wire; numbers sort as numbers", () => {
  const bps = new Map([["a.sh", new Set([100, 20, 0, -1, 1.5, NaN, "3\nx 9 s", Infinity])]]);
  assert.equal(reply("n", bps), "n 20 100");
  assert.equal(reply("o", undefined), "o");
  assert.equal(reply("c", new Map([["a.sh", new Set()]])), "c");
});

test("decide: the same line number is a breakpoint in one file and not in another, both ways", () => {
  const S = (o) => ({ sess: 1, pid: 2, line: 11, src: "t.sh", path: "t.sh", depth: 1, sub: 0, status: 0, cmd: "x", ...o });
  const bps = new Map([["t.sh", new Set([11])], ["lib.sh", new Set([3])]]);
  const from = S({ line: 1 }), I = (mode) => ({ sess: 1, mode, from, bps });
  assert.equal(decide(S({ line: 11, path: "t.sh" }), from, I("c")), null);
  assert.equal(decide(S({ line: 11, path: "lib.sh" }), from, I("c")), "c 3 11");
  assert.equal(decide(S({ line: 3, path: "lib.sh", depth: 2 }), from, I("n")), null);      // a breakpoint inside a function stops Next line
  assert.equal(decide(S({ line: 3, path: "t.sh", depth: 2 }), from, I("n")), "n 3 11");
  const inside = S({ depth: 2 });
  assert.equal(decide(S({ line: 3, path: "lib.sh", depth: 3 }), inside, { sess: 1, mode: "o", from: inside, bps }), null);
});

test("decide: nothing missing makes it throw; it shows the stop instead", () => {
  const S = (o) => ({ sess: 1, pid: 2, line: 5, src: "t.sh", path: "t.sh", depth: 3, sub: 0, status: 0, cmd: "x", ...o });
  assert.equal(decide(S({}), null, { sess: 1, mode: "s", from: null, bps: new Map() }), null);       // the first stop
  assert.equal(decide(S({}), null, { sess: 1, mode: "n", from: null, bps: undefined }), null);
  assert.equal(decide(S({}), null, { sess: 1, mode: "o", from: null }), null);
  assert.equal(decide(S({}), null, { sess: 1, mode: "c", from: null }), "c");
  // step into: a subshell (another pid) with the same command is a new stop, not a function's entry
  const prev = S({ depth: 1, cmd: "f" });
  assert.equal(decide(S({ pid: 3, depth: 2, cmd: "f" }), prev, { sess: 1, mode: "s", from: prev, bps: new Map() }), null);
  assert.equal(decide(S({ depth: 2, cmd: "g" }), prev, { sess: 1, mode: "s", from: prev, bps: new Map() }), null);
});

test("bpLine: the words that are no command, comments, CRLF, and odd line numbers", () => {
  const text = "case $1 in\n  a) echo a\n  ;;\nesac\nif x; then\nthen\nelse\n  do\n{\n  # note\n\r\n  done < in.txt\nfi;\n";
  assert.equal(bpLine(text, 3), 5);
  assert.equal(bpLine(text, 6), 12);       // then else do { a comment, a CR-only line; "done < in.txt" has a redirect, so it counts
  assert.equal(bpLine(text, 13), 13);      // "fi;" is not only "fi"
  assert.equal(bpLine("echo a\r\n\r\n#x\r\necho b\r\n", 2), 4);
  for (const n of [0, -1, 1.5, NaN, 99, "1"]) assert.equal(bpLine("echo a\n", n), null, String(n));
});

test("toProject: paths a script can make", () => {
  const P = "/home/user/project";
  assert.equal(toProject("lib/../t.sh", P), "t.sh");
  assert.equal(toProject("/../../home/user/./project//t.sh", "/x"), "t.sh");
  assert.equal(toProject("../project/t.sh", P), "t.sh");
  for (const out of ["a\tb.sh", "a\nb.sh", ".hidden.sh", "-x.sh", "", ".", "/home/user/projectx/a.sh",
    P, "a/b/c/d/e/f/g/h/i.sh", "lib/../../x.sh", "t.sh\n", "~/project/t.sh"]) assert.equal(toProject(out, P), null, JSON.stringify(out));
  assert.equal(toProject("lib/", P), null);      // a source that ends in / is a folder, never a file to open
  assert.equal(toProject("t.sh", "relative/dir"), null);         // a cwd that is not absolute says nothing
  assert.equal(toProject("t.sh", undefined), null);
  assert.equal(toProject(undefined, P), null);
  assert.equal(toProject("x".repeat(70) + ".sh", P), null);       // a part longer than okPath allows
});

// ---- look-back: what a stop's text, locals and array elements cost; the entry skip and the reply ----

test("History: the stop's own text counts; a 50 MB command alone trips the byte cap", () => {
  const h = new History();
  h.push({ line: 1, cmd: "echo" }, V({ a: "1" }));
  h.push({ line: 2, cmd: "x".repeat(5e7), src: "t.sh", path: "t.sh" }, new Map([["a", { flags: "--", value: "1" }]]));
  assert.equal(h.length, 1);                        // kept alone, as any single stop over the cap
  assert.equal(h.dropped, 1);
  assert.equal(h.at(0).stop.line, 2);
});

test("History: locals go in as the fourth argument, come back from at(), and count", () => {
  const h = new History();
  h.push({ line: 1 }, V({ a: "1" }), false, ["who", "n"]);
  h.push({ line: 2 }, V({ a: "1" }));
  assert.deepEqual(h.at(0).locals, ["who", "n"]);
  assert.equal(h.at(1).locals, null);
  h.push({ line: 3 }, V({ a: "1" }), false, ["x".repeat(HISTORY_BYTES)]);
  assert.equal(h.length, 1);
  assert.equal(h.at(0).locals[0].length, HISTORY_BYTES);
  h.push({ line: 4 }, V({ a: "1" }), false, "not a list");
  assert.equal(h.at(h.length - 1).locals, null);
});

test("History: each array element counts with an overhead, so a changing 10,000-element array keeps few stops", () => {
  const h = new History();
  for (let i = 0; i < 80; i++) {
    const arr = Array.from({ length: 10000 }, (_, j) => [String(j), String(i + j)]);
    h.push({ line: i }, new Map([["arr", { flags: "-a", value: arr }]]));
  }
  // by the text alone (about 210 KB a stop) about 80 stops would be kept; with 48 bytes an element about 24
  assert.ok(h.length > 1 && h.length * 10000 * 48 <= HISTORY_BYTES, `kept ${h.length}`);
  assert.equal(h.at(h.length - 1).vars.get("arr").value[0][1], "79");
});

test("History: a dropped stop's bytes leave the count; a modest history after a drop keeps all its stops", () => {
  const h = new History(), huge = "h".repeat(HISTORY_BYTES * 0.6);
  h.push({ line: 0 }, V({ s: huge + 0 }));
  h.push({ line: 1 }, V({ s: huge + 1 }));
  assert.equal(h.length, 1);
  for (let i = 2; i < 12; i++) h.push({ line: i }, V({ s: String(i) }));
  assert.equal(h.length, 11);
  assert.equal(h.dropped, 1);
});

test("decide: a function's entry is passed on only one level deeper than the stop seen before it", () => {
  const S = (o) => ({ sess: 1, pid: 2, line: 1, src: "t.sh", path: "t.sh", depth: 1, sub: 0, status: 0, cmd: "r", ...o });
  const I = (from) => ({ sess: 1, mode: "s", from, bps: new Map() });
  const caller = S({ line: 5 }), entry = S({ line: 1, depth: 2 });
  assert.equal(decide(entry, caller, I(caller)), "s");                       // r() { r; }: entering r
  assert.equal(decide(S({ line: 1, depth: 2 }), entry, I(caller)), null);   // r's first command, prev = the entry seen
  assert.equal(decide(S({ depth: 3 }), caller, I(caller)), null);            // two deeper is no entry
  const hi = S({ cmd: "echo hi" });
  assert.equal(decide(S({ cmd: "echo hi", line: 2 }), hi, I(hi)), null);    // echo hi; echo hi: same pid, depth, text
});

test("reply: a mode that is not one of the five letters gives x", () => {
  const bps = new Map([["t.sh", new Set([3, 11])]]);
  for (const m of [undefined, null, "", "c\nx", "cc", "q", 1]) assert.equal(reply(m, bps), "x", JSON.stringify(m));
});

test("odd input gives each function's nothing value, never a throw", () => {
  const s = { sess: 1, pid: 2, line: 3, src: "t.sh", path: "t.sh", depth: 1, sub: 0, status: 0, cmd: "x" };
  assert.equal(bpLine(null, 1), null);
  assert.equal(bpLine(undefined, 1), null);
  assert.equal(decide(null, null, { sess: 1, mode: "s", from: null, bps: new Map() }), null);
  assert.equal(decide(s, null, undefined), null);
  assert.equal(decide(s, null, { sess: 1, mode: "c", from: null, bps: { "t.sh": [3] } }), "c");
  assert.equal(decide(s, null, { sess: 1, mode: "c", from: null, bps: new Map([["t.sh", [3]]]) }), "c");
  assert.equal(reply("c", { "t.sh": [3] }), "c");
  assert.equal(reply("c", new Map([["t.sh", 3], ["u.sh", null], ["v.sh", new Set([4])]])), "c 4");
  const h = new History();
  assert.equal(h.push({ line: 1 }, null), 0);
  assert.equal(h.push(null, V({ a: "1" })), 0);
  assert.equal(h.length, 0);
});

// ---- breakpoints as kept in bash.v2: { path: [line] } ----

test("bpsOf: whole lines above 0, once each and in order; anything else stored gives nothing", () => {
  assert.deepEqual({ ...bpsOf({ "a.sh": [3, 1, 3, 0, -2, 1.5, "4"], "b.sh": "x", "c.sh": [] }) }, { "a.sh": [1, 3] });
  for (const odd of [null, undefined, "x", 4, [["a.sh", [1]]]]) assert.deepEqual({ ...bpsOf(odd) }, {}, JSON.stringify(odd));
});

test("bpsOf: a file named like an Object property is a file like any other", () => {
  const names = ["constructor", "toString", "valueOf", "hasOwnProperty", "__proto__"];
  const list = bpsOf(JSON.parse('{"__proto__": [2, 1], "constructor": [5]}'));
  assert.deepEqual(Object.keys(list).sort(), ["__proto__", "constructor"]);
  assert.deepEqual(list.__proto__, [1, 2]);
  for (const n of names.filter((n) => !Object.hasOwn(list, n))) assert.equal(list[n], undefined, n);
  assert.equal(JSON.stringify(list), '{"__proto__":[1,2],"constructor":[5]}');
});

test("followBps: a file or a folder renamed takes its breakpoints along, deleted takes them away", () => {
  const list = bpsOf({ "lib/in/a.sh": [2], "lib/b.sh": [1], "lib2.sh": [4], "t.sh": [3] });
  followBps(list, "lib", "src");
  assert.deepEqual({ ...list }, { "src/in/a.sh": [2], "src/b.sh": [1], "lib2.sh": [4], "t.sh": [3] });
  followBps(list, "src", null);
  assert.deepEqual({ ...list }, { "lib2.sh": [4], "t.sh": [3] });
  followBps(list, "t.sh", "__proto__");
  assert.ok(Object.hasOwn(list, "__proto__"));
  assert.deepEqual({ ...list }, { "lib2.sh": [4], ["__proto__"]: [3] });
});

test("pruneBps: a file that is gone loses its breakpoints, a file its lines past its end", () => {
  const list = bpsOf({ "a.sh": [1, 3, 5], "gone.sh": [1], "constructor": [2] }), text = { "a.sh": "1\n2\n3", "constructor": "x\ny" };
  assert.equal(pruneBps(list, (p) => text[p]), true);
  assert.deepEqual({ ...list }, { "a.sh": [1, 3], "constructor": [2] });
  assert.equal(pruneBps(list, (p) => text[p]), false);
});

test("inProject: a name under ~/project, also one okPath refuses; toProject gives only the ones it takes", () => {
  const P = "/home/user/project";
  assert.equal(inProject("a‮b.sh", P), "a‮b.sh");
  assert.equal(toProject("a‮b.sh", P), null);
  assert.equal(inProject("./lib/a b.sh", P), "lib/a b.sh");
  for (const out of ["../x.sh", "/tmp/x.sh", "lib/", ""]) assert.equal(inProject(out, P), null, out);
});
