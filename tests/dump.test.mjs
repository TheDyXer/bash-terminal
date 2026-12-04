import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDeclare, shown, callStack, display, DUMP_MAX, HIDDEN } from "../src/dump.js";

// bash 5.2.37 (Debian 13) and bash 5.3.9 print exactly this (the debugger spike's facts.out and facts53.out)
const FORMATS = String.raw`declare -- s="plain"
declare -- q="with \"quotes\" and \\ and \$dollar and \`tick\`"
declare -- nl=$'two\nlines'
declare -- u=$'\305\221 \303\274 \346\274\242'
declare -- empty=""
declare -i n="42"
declare -x ex="exported"
declare -a arr=([0]="apple" [1]="two words" [2]="" [3]=$'x\ny')
declare -a sparse=([3]="three" [10]="ten")
declare -a none=()
declare -A m=(["q\"k"]="1" ["two words"]="x y" [key]="v" [$'n\nl']="2" )
declare -n ref="s"
declare -- unset_but_declared
declare -ai ints=([0]="1" [1]="2")
`;

test("parseDeclare: every form bash prints", () => {
  const { vars, cut } = parseDeclare(FORMATS), v = (n) => vars.get(n).value;
  assert.equal(cut, false);
  assert.equal(v("s"), "plain");
  assert.equal(v("q"), 'with "quotes" and \\ and $dollar and `tick`');
  assert.equal(v("nl"), "two\nlines");
  assert.equal(v("u"), "ő ü 漢");
  assert.equal(v("empty"), "");
  assert.deepEqual(vars.get("n"), { flags: "-i", value: "42" });
  assert.equal(vars.get("ex").flags, "-x");
  assert.deepEqual(v("arr"), [["0", "apple"], ["1", "two words"], ["2", ""], ["3", "x\ny"]]);
  assert.deepEqual(v("sparse"), [["3", "three"], ["10", "ten"]]);
  assert.deepEqual(v("none"), []);
  assert.deepEqual(v("m"), [['q"k', "1"], ["two words", "x y"], ["key", "v"], ["n\nl", "2"]]);
  assert.equal(v("ref"), "s");
  assert.equal(v("unset_but_declared"), null);
  assert.deepEqual(vars.get("ints"), { flags: "-ai", value: [["0", "1"], ["1", "2"]] });
  assert.equal(parseDeclare('declare -- u="ő"\n').vars.get("u").value, "ő");      // the terminal's UTF-8 locale
});

test("parseDeclare: a dump cut at DUMP_MAX keeps the whole entries before the cut", () => {
  const whole = 'declare -- a="1"\ndeclare -a big=([0]="x" [1]="y" [2]="z")\n';
  const r = parseDeclare(whole.slice(0, whole.indexOf("[2]")));
  assert.equal(r.cut, true);
  assert.deepEqual([...r.vars.keys()], ["a"]);
  assert.equal(DUMP_MAX, 1048576);
});

test("shown: what the script made or changed, locals marked; all: everything but the hook's", () => {
  const base = parseDeclare(String.raw`declare -x PATH="/usr/bin"
declare -- HOME="/home/user"
declare -i RANDOM="5"
`).vars;
  const now = parseDeclare(String.raw`declare -x PATH="/usr/bin:/opt/x"
declare -- HOME="/home/user"
declare -i RANDOM="77"
declare -a FUNCNAME=([0]="__dbg" [1]="show" [2]="main")
declare -- who="Anna"
declare -- count="0"
declare -a __dbg_a=([0]="Anna")
declare -- __dbg_m="s"
`).vars;
  const locals = parseDeclare('declare -- who="Anna"\n').vars;
  assert.deepEqual(shown(now, base, locals, false).map((r) => [r.name, r.local]), [["PATH", false], ["count", false], ["who", true]]);
  assert.deepEqual(shown(now, base, locals, true).map((r) => r.name), ["FUNCNAME", "HOME", "PATH", "RANDOM", "count", "who"]);
  for (const n of ["RANDOM", "BASH_COMMAND", "COLUMNS", "PIPESTATUS"]) assert.ok(HIDDEN.has(n), n);
});

test("callStack: functions, sourced files, the top (probe6.out)", () => {
  const d = (fn, src, ln) => parseDeclare(`declare -a FUNCNAME=(${fn})\ndeclare -a BASH_SOURCE=(${src})\ndeclare -a BASH_LINENO=(${ln})\n`).vars;
  const H = '[0]="/usr/local/lib/bash-debug/hook.sh"';
  const deep = d('[0]="__dbg" [1]="g" [2]="source" [3]="f" [4]="main"', `${H} [1]="lib4.sh" [2]="lib4.sh" [3]="stack.sh" [4]="stack.sh"`, '[0]="1" [1]="2" [2]="3" [3]="7" [4]="0"');
  assert.deepEqual(callStack(deep, 1), [{ fn: "g", file: "lib4.sh", line: 1 }, { fn: "source", file: "lib4.sh", line: 2 },
    { fn: "f", file: "stack.sh", line: 3 }, { fn: "main", file: "stack.sh", line: 7 }]);
  assert.deepEqual(callStack(d('[0]="__dbg" [1]="main"', `${H} [1]="stack.sh"`, '[0]="5" [1]="0"'), 5), [{ fn: "main", file: "stack.sh", line: 5 }]);
  assert.deepEqual(callStack(new Map(), 3), []);
});

test("display: how a value reads in the table", () => {
  assert.equal(display("4", "--"), "4");
  assert.equal(display("007", "-i"), "007");
  assert.equal(display("names.txt", "--"), '"names.txt"');
  assert.equal(display("a\nb\tc", "--"), '"a\\nb\\tc"');
  assert.equal(display("x".repeat(250), "--"), '"' + "x".repeat(200) + '… (250 characters)');
  assert.equal(display(null, "--"), "(no value)");
  assert.equal(display([["0", "a"], ["1", "b"]], "-a"), "(2 elements)");
  assert.equal(display([], "-A"), "(empty)");
});

// Odd and hostile dumps: the dump is written where the visitor's script can write too, so any text may arrive.

test("parseDeclare: cut at every place of FORMATS, it keeps exactly the whole entries and never another value", () => {
  const full = parseDeclare(FORMATS).vars, names = [...full.keys()];
  for (let k = 0; k <= FORMATS.length; k++) {
    const { vars, cut } = parseDeclare(FORMATS.slice(0, k));
    const ends = k === 0 || FORMATS[k - 1] === "\n";      // FORMATS has a raw newline only at the end of an entry
    assert.equal(cut, !ends, `at ${k}`);
    const want = FORMATS.slice(0, k).split("\n").length - 1;
    assert.deepEqual([...vars.keys()], names.slice(0, want), `at ${k}`);
    for (const [n, e] of vars) assert.deepEqual(e, full.get(n), `${n} at ${k}`);
  }
});

test("parseDeclare: text that is not bash's stops the reading there, the entries before it kept", () => {
  const bad = ["", "\n", "garbage", "declare", "declare -- ", "declare --", "declare -- =\"x\"\n", "declare -- 1x=\"1\"\n",
    "declare -- a-b=\"1\"\n", "declare -- a=\"1\"x\n", "declare -- a=\"1\" \n", "declare -- a=\"1\"\r\n", "declare x a=\"1\"\n",
    "declare -a a=([0]\"x\")\n", "declare -a a=(x)\n", "declare -a a=\"x\"\n", "declare -a a=([0]=\"x\"\n", "declare -- a=$'x",
    "declare -- a=$'x\\", "declare -- a=$'\\c", "declare -- a=\"x\\", "\0\uFFFF\uD800", "declare -A m=([\"k]=\"v\")\n"];
  for (const t of bad) {
    const r = parseDeclare(t);
    assert.equal(r.vars.size, 0, JSON.stringify(t));
    assert.equal(r.cut, t !== "" && t !== "\n", JSON.stringify(t));
  }
  const mid = parseDeclare('declare -- a="1"\nrubbish\ndeclare -- b="2"\n');
  assert.deepEqual([...mid.vars.keys()], ["a"]);
  assert.equal(mid.cut, true);
});

test("parseDeclare: the other escapes of $'…', and \"…\" keeps a backslash bash did not add", () => {
  const v = (q) => parseDeclare(`declare -- x=${q}\n`).vars.get("x").value;
  assert.equal(v(String.raw`$'\a\b\f\v\r\t\e\E\\\'\"\?'`), "\x07\b\f\v\r\t\x1b\x1b\\'\"?");
  assert.equal(v(String.raw`$'\x41\x4a\xé'`), "AJ\\xé");
  assert.equal(v(String.raw`$'\u00e9\u263A\u'`), "é☺\\u");
  assert.equal(v(String.raw`$'\cA\c?\0\101\1011'`), "\x01\x7f\0A" + "A1");
  assert.equal(v(String.raw`$'\q\303'`), "\\q\uFFFD");                         // unknown escape kept; a lone UTF-8 lead byte
  assert.equal(v(String.raw`$'\377\376'`), "\uFFFD\uFFFD");
  assert.equal(v(String.raw`$'\357\273\277x'`), "\uFEFFx");                    // a value that starts with a BOM keeps it
  assert.equal(v(String.raw`"a\nb\'c"`), String.raw`a\nb\'c`);
  assert.equal(v('"two\nlines"'), "two\nlines");                              // not bash's way, but read as written
  assert.equal(v("bare"), "bare");
});

test("parseDeclare: names that are words of JavaScript, other flags, an array declared without a value", () => {
  const { vars, cut } = parseDeclare('declare -- __proto__="p"\ndeclare -- constructor="c"\ndeclare -r ro="fixed"\n' +
    'declare -l low="abc"\ndeclare -A em=()\ndeclare -a decl\ndeclare -x OLDPWD\n');
  assert.equal(cut, false);
  assert.deepEqual([...vars.keys()], ["__proto__", "constructor", "ro", "low", "em", "decl", "OLDPWD"]);
  assert.equal(vars.get("__proto__").value, "p");
  assert.deepEqual(vars.get("em"), { flags: "-A", value: [] });
  assert.deepEqual(vars.get("decl"), { flags: "-a", value: null });
  assert.equal(shown(vars, new Map(), null, false).length, 7);
});

test("parseDeclare: huge variables are read whole; more than DUMP_MAX is cut", () => {
  const items = Array.from({ length: 10000 }, (_, i) => `[${i}]="item ${i}"`).join(" ");
  const big = `declare -a big=(${items})\ndeclare -- s="${"y".repeat(108 * 1024)}"\n`;
  const t = Date.now(), r = parseDeclare(big);
  assert.ok(Date.now() - t < 1000, "quick");
  assert.equal(r.cut, false);
  assert.equal(r.vars.get("big").value.length, 10000);
  assert.deepEqual(r.vars.get("big").value[9999], ["9999", "item 9999"]);
  assert.equal(r.vars.get("s").value.length, 108 * 1024);
  const over = parseDeclare(`declare -- a="1"\ndeclare -- s="${"z".repeat(DUMP_MAX)}"\n`);
  assert.equal(over.cut, true);
  assert.deepEqual([...over.vars.keys()], ["a"]);
  const edge = parseDeclare('declare -- a="1"\n' + "\n".repeat(DUMP_MAX - 17) + 'declare -- b="2"\n');      // the slice ends on a newline
  assert.equal(edge.cut, true);
  assert.deepEqual([...edge.vars.keys()], ["a"]);
});

test("shown: arrays compare by their elements; no base and no locals", () => {
  const base = parseDeclare('declare -a a=([0]="1")\ndeclare -a b=([0]="1")\n').vars;
  const now = parseDeclare('declare -a a=([0]="1")\ndeclare -a b=([0]="1" [1]="2")\ndeclare -- c\n').vars;
  assert.deepEqual(shown(now, base, new Map(), false).map((r) => r.name), ["b", "c"]);
  assert.deepEqual(shown(now, null, null, false)[2], { name: "c", flags: "--", value: null, local: false });
});

test("callStack: a frame bash did not write whole ends the stack there", () => {
  const vars = parseDeclare('declare -a FUNCNAME=([0]="__dbg" [1]="f" [2]="main")\n' +
    'declare -a BASH_SOURCE=([0]="hook" [1]="a.sh" [2]="a.sh")\ndeclare -a BASH_LINENO=([0]="4" [1]="x" [2]="0")\n').vars;
  assert.deepEqual(callStack(vars, 4), [{ fn: "f", file: "a.sh", line: 4 }]);
  const flat = parseDeclare('declare -- FUNCNAME="f"\ndeclare -- BASH_SOURCE="a.sh"\n').vars;
  assert.deepEqual(callStack(flat, 1), []);
});

test("display: one element, quotes as they are, a huge string costs only what is shown", () => {
  assert.equal(display([["0", "a"]], "-a"), "(1 element)");
  assert.equal(display('say "hi"', "--"), '"say "hi""');
  assert.equal(display("", "--"), '""');
  assert.equal(display("x"), '"x"');
  assert.equal(display("-5", "--"), '"-5"');
  assert.equal(display("😀".repeat(201), "--"), '"' + "😀".repeat(200) + "… (201 characters)");
  assert.equal(display("\n".repeat(DUMP_MAX), "--"), '"' + "\\n".repeat(200) + `… (${DUMP_MAX} characters)`);
});
