// The guest side of the page, on the real image: node --test tests/shell.test.mjs (needs out/debian.erofs: npm run images debian; IMAGE=out/alpine.erofs for another image)
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { createKernel } from "unkernel";
import { Shell, parseSyntax, PROJECT } from "../src/shell.js";
import { EXAMPLES } from "../src/examples.js";
import { MAX_FILE } from "../src/project.js";

test("parseSyntax: bash's messages, one per line, without the echoed code", () => {
  const said = "a.sh: line 3: syntax error near unexpected token `fi'\na.sh: line 3: `fi'\n";
  assert.deepEqual(parseSyntax(said, "a.sh"), [{ line: 3, msg: "syntax error near unexpected token `fi'" }]);
  const eof = "a.sh: line 2: unexpected EOF while looking for matching `\"'\na.sh: line 5: syntax error: unexpected end of file\n";
  assert.deepEqual(parseSyntax(eof, "a.sh").map((d) => d.line), [2, 5]);
  assert.deepEqual(parseSyntax("", "a.sh"), []);
  assert.deepEqual(parseSyntax("b.sh: line 1: nope\nbash: warning: x\n", "a.sh"), []);
});

let vm, shell, pty, seen = "";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (what()) return;
  throw new Error("timed out; the terminal showed:\n" + seen.slice(-800));
};

before(async () => {
  vm = await createKernel({ distro: process.env.IMAGE || fileURLToPath(new URL("../out/debian.erofs", import.meta.url)), memoryMiB: 512 });
  shell = new Shell(vm);
});
after(async () => {
  vm.write("poweroff\n");
  await Promise.race([vm.exited, sleep(10000)]);
  setTimeout(() => process.exit(0), 200).unref();      // the kernel's worker threads keep Node alive otherwise
});

test("write, list, read: folders are made, sizes and times come from the Linux", async () => {
  const w = await shell.write("lib/colors.sh", "RED=1\n");
  assert.equal(w.size, 6);
  const { now, entries } = await shell.list();
  assert.ok(Math.abs(now - w.mtime) < 5);
  assert.equal(entries.find((e) => e.path === "lib").dir, true);
  assert.deepEqual(entries.find((e) => e.path === "lib/colors.sh"), { path: "lib/colors.sh", dir: false, size: 6, mtime: w.mtime });
  assert.equal(new TextDecoder().decode(await shell.read("lib/colors.sh")), "RED=1\n");
});

test("list survives names the page does not handle, and never runs them as options", async () => {
  try {
    await vm.exec("sh", ["-c", `cd "$0" && touch -- '-n' 'a b.txt' '.env' "$(printf 'x\\ny')" "$(printf 'c\\rr')" && echo hi > made.txt`, PROJECT]);
    const paths = (await shell.list()).entries.map((e) => e.path);
    for (const p of ["-n", "a b.txt", ".env", "made.txt", "c\rr"]) assert.ok(paths.includes(p), JSON.stringify(p));
    assert.ok(!paths.includes("x"));
    for (const bad of ["-n", "a b.txt", ".env", "../x"]) await assert.rejects(shell.read(bad), /not a file name/);
  } finally {
    await vm.exec("sh", ["-c", `cd "$0" && rm -f -- '-n' 'a b.txt' '.env' x* c*`, PROJECT]);
  }
});

test("read gives bytes, so a file that is not text is seen as such", async () => {
  await vm.exec("sh", ["-c", `printf 'a\\000b' > "$0/bin.dat"`, PROJECT]);
  assert.deepEqual([...await shell.read("bin.dat")], [0x61, 0, 0x62]);
});

test("read stops one byte past what is kept, so a file that grew is seen as too big", async () => {
  await vm.exec("sh", ["-c", `cd "$0" && head -c 2000000 /dev/zero > big.bin && head -c ${MAX_FILE} /dev/zero > exact.bin`, PROJECT]);
  try {
    assert.equal((await shell.read("big.bin")).length, MAX_FILE + 1);
    assert.equal((await shell.read("exact.bin")).length, MAX_FILE);
    assert.deepEqual([...await shell.read("bin.dat")], [0x61, 0, 0x62]);
    await assert.rejects(shell.read("nope.txt"), /No such file/);
  } finally {
    await vm.exec("sh", ["-c", 'cd "$0" && rm -f big.bin exact.bin', PROJECT]);
  }
});

test("clear empties ~/project whatever the names in it, and leaves the folder", async () => {
  await vm.exec("sh", ["-c", `cd "$0" && touch -- .env 'a b.txt' -n plain.txt && mkdir -p sub && echo x > sub/in.txt`, PROJECT]);
  await shell.clear();
  assert.deepEqual((await shell.list()).entries, []);
  assert.equal((await vm.exec("ls", ["-A", PROJECT])).stdout, "");
  await shell.write("after.txt", "1\n");
  assert.deepEqual((await shell.list()).entries.map((e) => e.path), ["after.txt"]);
  await shell.remove("after.txt");
});

test("list: a part it cannot read makes it throw, not shrink; a missing folder says so; a folder made again has a new id", async () => {
  const { id } = await shell.list();
  await vm.exec("sh", ["-c", 'mkdir -p "$0/locked" && echo 1 > "$0/locked/in.txt" && chmod 000 "$0/locked"', PROJECT]);
  try {
    const e = await shell.list().then(() => null, (x) => x);
    assert.ok(e && !e.missing && /Permission denied/.test(e.message), "an unreadable folder was listed: " + e);
  } finally { await vm.exec("chmod", ["755", PROJECT + "/locked"]); }
  assert.ok((await shell.list()).entries.some((x) => x.path === "locked/in.txt"));
  await shell.remove("locked");
  await vm.exec("sh", ["-c", 'mv "$0" "$0.away"', PROJECT]);
  try {
    await assert.rejects(shell.list(), (x) => x.missing === true);
    await vm.exec("mkdir", [PROJECT]);
    assert.notEqual((await shell.list()).id, id, "a folder made again has the old one's id");
  } finally { await vm.exec("sh", ["-c", 'rmdir "$0" && mv "$0.away" "$0"', PROJECT]); }
  assert.equal((await shell.list()).id, id);
});

test("rename, mkdir, remove", async () => {
  await shell.write("made.txt", "hi\n");
  await shell.mkdir("notes");
  await shell.write("old.txt", "1\n");
  await shell.rename("old.txt", "notes/new.txt");
  await assert.rejects(shell.rename("made.txt", "notes/new.txt"), /there already/);
  await assert.rejects(shell.rename("nope.txt", "newdir/x.txt"), /not there/);
  await shell.remove("notes");
  const paths = (await shell.list()).entries.map((e) => e.path);
  assert.ok(!paths.includes("notes") && !paths.includes("old.txt") && paths.includes("made.txt"));
  assert.ok(!paths.includes("newdir"), "a rename that failed left its folder behind");
});

test("write and restore want text: nothing is written, nothing is emptied", async () => {
  await shell.write("keep.txt", "mine\n");
  await assert.rejects(shell.write("keep.txt", undefined), /not text: keep\.txt/);
  await assert.rejects(shell.restore([{ path: "keep.txt", text: "" }, { path: "other.txt", text: 5 }]), /not text: other\.txt/);
  assert.equal(new TextDecoder().decode(await shell.read("keep.txt")), "mine\n");
  await shell.remove("keep.txt");
});

test("a write that fails does not stop the one queued behind it", async () => {
  await shell.write("plain", "a file, not a folder\n");
  const [bad, good] = await Promise.allSettled([shell.write("plain/x.txt", "1\n"), shell.write("after.txt", "2\n")]);
  assert.equal(bad.status, "rejected");
  assert.equal(good.status, "fulfilled");
  assert.equal(new TextDecoder().decode(await shell.read("after.txt")), "2\n");
  await shell.remove("plain");
  await shell.remove("after.txt");
});

test("restore: a fresh folder gets folders and files", async () => {
  await vm.exec("sh", ["-c", 'rm -rf "$0" && mkdir -p "$0"', PROJECT]);
  await shell.restore([{ path: "empty", text: null }, { path: "lib/a.sh", text: "echo a\n" }, { path: "b.txt", text: "ő\n" }]);
  assert.deepEqual((await shell.list()).entries.map((e) => e.path).sort(), ["b.txt", "empty", "lib", "lib/a.sh"]);
  assert.equal(new TextDecoder().decode(await shell.read("b.txt")), "ő\n");
});

test("restore that only adds: what is there stays as it is, what is missing is written", async () => {
  await vm.exec("sh", ["-c", 'rm -rf "$0" && mkdir -p "$0/dir.txt" && echo theirs > "$0/there.txt" && echo f > "$0/afile" && ln -s nowhere "$0/link.txt"', PROJECT]);
  const wrote = await shell.restore([
    { path: "there.txt", text: "page\n" }, { path: "dir.txt", text: "page\n" }, { path: "link.txt", text: "page\n" },
    { path: "afile", text: null }, { path: "new.txt", text: "page\n" }, { path: "sub/n.txt", text: "n\n" },
  ], true);
  assert.deepEqual(wrote.map((w) => w.path), ["new.txt", "sub/n.txt"], "the paths written are not the missing files alone");
  const read = async (p) => new TextDecoder().decode(await shell.read(p));
  assert.equal(await read("there.txt"), "theirs\n", "a file that was there was overwritten");
  assert.equal(await read("new.txt"), "page\n");
  assert.equal(await read("sub/n.txt"), "n\n");
  assert.equal(await read("afile"), "f\n");
  const { entries } = await shell.list();
  assert.ok(entries.find((e) => e.path === "dir.txt").dir, "a folder in the way was touched");
  assert.equal((await vm.exec("readlink", ["link.txt"], { cwd: PROJECT })).stdout.trim(), "nowhere", "a link in the way was touched");
  // without the second argument it overwrites, as before
  assert.deepEqual((await shell.restore([{ path: "there.txt", text: "page\n" }])).map((w) => w.path), ["there.txt"]);
  assert.equal(await read("there.txt"), "page\n");
});

test("restore says what each write left, from the Linux right after it, as write does", async () => {
  await vm.exec("sh", ["-c", 'rm -rf "$0" && mkdir -p "$0"', PROJECT]);
  const before = +(await vm.exec("date", ["+%s"])).stdout.trim();
  const wrote = await shell.restore([{ path: "d", text: null }, { path: "a.txt", text: "abc\n" }, { path: "lib/b.sh", text: "ő\n" }]);
  assert.deepEqual(wrote.map((w) => [w.path, w.size]), [["a.txt", 4], ["lib/b.sh", 3]], "not the files written with their sizes in bytes");
  const { entries } = await shell.list();
  for (const w of wrote) {
    assert.ok(Number.isInteger(w.mtime) && w.mtime >= before - 1, "no time of the write: " + JSON.stringify(w));
    assert.equal(w.mtime, entries.find((e) => e.path === w.path).mtime);
  }
});

test("check: bash names the line of a syntax error, and nothing in good code", async () => {
  await shell.write("bad.sh", "if true; then\n  echo hi\ndone\n");
  await shell.write("good.sh", "for i in 1 2; do echo $i; done\n");
  assert.deepEqual(await shell.check("good.sh"), []);
  const d = await shell.check("bad.sh");
  assert.equal(d[0].line, 3);
  assert.match(d[0].msg, /syntax error near unexpected token `done'/);
});

// every example of the Examples list does on the real bash what its comments promise
const EXPECT = {
  hello: { file: "script.sh", input: "Anna\n", out: /^Hello, Anna!\nToday is \w+day, and this is Linux on aarch64\.\n$/ },
  loops: { file: "loops.sh", out: /^for: 1\nfor: 2\nfor: 3\nC-style for: 10\nC-style for: 20\nC-style for: 30\n5 \+ 4 \+ 3 \+ 2 \+ 1 = 15\nseq gives 1\nseq gives 2\nseq gives 3\n$/ },
  args: { file: "args.sh", args: ["apple", "two words", "42"], out: /^This script is args\.sh and got 3 argument\(s\)\.\nHello, apple!\nHello, two words!\n  42 is a number, twice it is 84\n$/ },
  arrays: { file: "arrays.sh", out: /^There are 4 fruits, the first is apple\.\n0: APPLE \(5 letters\) starts with a\n1: BANANA \(6 letters\) has 'an' in it\n2: CHERRY \(6 letters\) is something else\n3: DATE \(4 letters\) is something else\nhello bash\nhello\nAnna is 31\nBen is 27\n$/ },
  files: { file: "report.sh", out: /^Lines in people\.txt: 4\n--- sorted by age\nDani,19,Subotica\nBen,27,Budapest\nAnna,31,Szeged\nCsilla,45,Szeged\n--- from Szeged\nAnna\nCsilla\n--- line by line\nAnna \(31\) lives in Szeged\nBen \(27\) lives in Budapest\nCsilla \(45\) lives in Szeged\nDani \(19\) lives in Subotica\nAges added up: 122\n--- a new file\n +1 Budapest\n +1 Subotica\n +2 Szeged\n$/ },
  lib: { file: "main.sh", out: /^\[\d\d:\d\d:\d\d\] a script made of two files\n\[\d\d:\d\d:\d\d\] the sum of 2 and 3 is 5\n$/ },
};
test("the examples: each prints what it says it does", async () => {
  for (const x of EXAMPLES) {
    await shell.restore(x.files.map((f) => ({ path: f.name, text: f.text })));
    if (x.id === "bug") {      // bash names the first bug before running; with that fixed, the other two show at run time
      assert.equal((await shell.check("bugs.sh"))[0].line, 9);
      await shell.write("bugs.sh", x.files[0].text.replace("while [ $count -gt 0 ]\n", "while [ $count -gt 0 ]; do\n"));
      assert.deepEqual(await shell.check("bugs.sh"), []);
      const r = await vm.exec("bash", ["bugs.sh"], { cwd: PROJECT });
      assert.match(r.stderr, /ambiguous redirect/);
      assert.match(r.stdout, /count is 1\n[\s\S]*done counting\n7 is more than 10\?!\n$/);
    } else if (x.id === "net") {      // run for real in tests/proxy.test.mjs's guest; here: bash can read it
      assert.deepEqual(await shell.check("net.sh"), []);
    } else {
      const want = EXPECT[x.id];
      assert.ok(want, `no expectation for the example ${x.id}`);
      const r = await vm.exec("bash", [want.file, ...(want.args || [])], { cwd: PROJECT, input: want.input });
      assert.equal(r.exitCode, 0, `${x.id}: ${r.stderr}`);
      assert.equal(r.stderr, "", x.id);
      assert.match(r.stdout, want.out, x.id);
    }
  }
});

test("the terminal is a login bash in ~/project, and Run types the command into it", async () => {
  pty = await shell.open(100, 30);
  const dec = new TextDecoder();
  pty.output.pipeTo(new WritableStream({ write: (b) => { seen += dec.decode(b, { stream: true }); } })).catch(() => {});
  await pty.write("echo at=$PWD shell=$0\n");
  await until(() => seen.includes(`at=${PROJECT} shell=-bash`));
  await shell.write("hello.sh", 'read -p "Name: " n\necho "Hello, $n ($#)"\n');
  assert.deepEqual(await shell.run("hello.sh"), { busy: false });
  await until(() => seen.includes("Name: "));
  // the script now has the terminal: a second Run must not type into its input
  assert.deepEqual(await shell.run("hello.sh"), { busy: true });
  await pty.write("Anna\n");
  await until(() => seen.includes("Hello, Anna (0)"));
  assert.ok(seen.includes("bash hello.sh") && !seen.includes("cd ~/project"), "in ~/project the command is the plain one:\n" + seen);
});

test("Run clears a half-typed line, and goes back to ~/project when the shell is elsewhere", async () => {
  await sleep(300);
  seen = "";
  await pty.write("cd /tmp\n");
  await until(() => /\/tmp/.test(seen));
  await pty.write("echo half-typed");
  await sleep(200);
  seen = "";
  await shell.write("where.sh", "echo in=$PWD\n");
  assert.deepEqual(await shell.run("where.sh"), { busy: false });
  await until(() => seen.includes(`in=${PROJECT}`));
  assert.ok(seen.includes("cd ~/project && bash where.sh"), "from elsewhere the command goes back first:\n" + seen);
  assert.ok(!seen.includes("half-typed\r\n") && !/half-typedcd/.test(seen), "the half-typed line was run or glued to the command:\n" + seen);
  await assert.rejects(shell.run("-c"), /not a file name/);
});
