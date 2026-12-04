import { test } from "node:test";
import assert from "node:assert/strict";
import { okPath, isText, kept, compare, fromV1, intoFromV1, MAX_FILE, MAX_ALL } from "../src/project.js";

test("okPath: plain names in at most 8 folders, nothing that could be an option or leave the folder", () => {
  for (const ok of ["count.sh", "lib/colors.sh", "a/b/c/d/e/f/g/h.txt", "Makefile", "_x.sh"]) assert.ok(okPath(ok), ok);
  for (const bad of ["", "-n", ".bashrc", "lib/.hidden", "../x.sh", "a b.txt", "a//b", "/abs", "a/b/c/d/e/f/g/h/i.txt", "x\ny", "a/", "$(id).sh"]) assert.ok(!okPath(bad), JSON.stringify(bad));
});

test("isText: UTF-8 without a NUL byte", () => {
  assert.ok(isText(new TextEncoder().encode("echo \"ő\"\n")));
  assert.ok(isText(new Uint8Array(0)));
  assert.ok(!isText(new Uint8Array([0x61, 0x00, 0x62])));
  assert.ok(!isText(new Uint8Array([0xff, 0xfe, 0x41])));
});

test("kept: names, sizes, and 5 MB in all, in path order", () => {
  const k = kept([
    { path: "a.sh", dir: false, size: 10 },
    { path: "big.bin", dir: false, size: MAX_FILE + 1 },
    { path: "edge.txt", dir: false, size: MAX_FILE },
    { path: "my file.txt", dir: false, size: 3 },
    { path: ".env", dir: false, size: 3 },
    { path: "lib", dir: true, size: 0 },
    { path: "lib/colors.sh", dir: false, size: 20 },
    { path: "odd dir", dir: true, size: 0 },
    { path: "odd dir/x.sh", dir: false, size: 5 },
  ]);
  assert.deepEqual(Object.fromEntries(k), { "a.sh": "", "big.bin": "size", "edge.txt": "", "my file.txt": "name", ".env": "name",
    "lib": "", "lib/colors.sh": "", "odd dir": "name", "odd dir/x.sh": "name" });
  const many = Array.from({ length: 7 }, (_, i) => ({ path: `f${i}.txt`, dir: false, size: MAX_FILE }));
  assert.deepEqual([...kept(many).values()], ["", "", "", "", "", "full", "full"]);      // five fit into MAX_ALL
});

test("kept: the first file in path order that does not fit, and every file after it, is full", () => {
  const k = kept([                                                  // not in path order on purpose
    { path: "c.txt", dir: false, size: 100 },
    { path: "b.txt", dir: false, size: MAX_FILE },
    ...[1, 2, 3, 4].map((i) => ({ path: `a${i}.txt`, dir: false, size: MAX_FILE })),
    { path: "a5.txt", dir: false, size: MAX_FILE / 2 },           // 4.5 MB so far: b.txt does not fit
  ]);
  assert.deepEqual(Object.fromEntries(k), { "a1.txt": "", "a2.txt": "", "a3.txt": "", "a4.txt": "", "a5.txt": "",
    "b.txt": "full", "c.txt": "full" });
});

test("kept: files that are not text count nothing; files kept already are charged first", () => {
  const bins = [1, 2, 3, 4, 5, 6].map((i) => ({ path: `a${i}.dat`, dir: false, size: 900000 }));
  const have = new Set(["script.sh"]), script = { path: "script.sh", dir: false, size: 40 };
  // six binaries, known as such: the script stays kept, and so do they (they are grey for being binary, not for the budget)
  const k1 = kept([script, ...bins], have, new Set(bins.map((b) => b.path)));
  assert.equal(k1.get("script.sh"), "");
  assert.ok(bins.every((b) => k1.get(b.path) === ""));
  // the same six on the look before they are read: still the script first
  assert.equal(kept([script, ...bins], have).get("script.sh"), "");
  // six text files of 900 KB arrive after the script: it stays kept, the late ones in path order until 5 MB, then full
  const k2 = kept([script, ...bins.map((b) => ({ ...b, path: b.path.replace(".dat", ".txt") }))], have);
  assert.deepEqual(Object.fromEntries(k2), { "script.sh": "", "a1.txt": "", "a2.txt": "", "a3.txt": "", "a4.txt": "", "a5.txt": "", "a6.txt": "full" });
});

test("compare: what to read, what is gone, what clashes", () => {
  const known = new Map([
    ["same.sh", { size: 5, mtime: 100, seen: 200 }],
    ["grew.sh", { size: 5, mtime: 100, seen: 200 }],
    ["touched.sh", { size: 5, mtime: 100, seen: 200 }],
    ["fresh.sh", { size: 5, mtime: 200, seen: 200 }],        // written in the second of the last look
    ["typed.sh", { size: 5, mtime: 100, seen: 200 }],
    ["typed-same.sh", { size: 5, mtime: 100, seen: 200 }],
    ["deleted.sh", { size: 5, mtime: 100, seen: 200 }],
    ["typed-deleted.sh", { size: 5, mtime: 100, seen: 200 }],
  ]);
  const listing = [
    { path: "same.sh", size: 5, mtime: 100 }, { path: "grew.sh", size: 9, mtime: 100 }, { path: "touched.sh", size: 5, mtime: 150 },
    { path: "fresh.sh", size: 5, mtime: 200 }, { path: "typed.sh", size: 7, mtime: 190 }, { path: "typed-same.sh", size: 5, mtime: 100 },
    { path: "new.txt", size: 1, mtime: 199 },
  ];
  const r = compare(listing, known, new Set(["typed.sh", "typed-same.sh", "typed-deleted.sh"]));
  assert.deepEqual(r.read.sort(), ["fresh.sh", "grew.sh", "new.txt", "touched.sh"]);
  assert.deepEqual(r.clash, ["typed.sh"]);
  assert.deepEqual(r.gone, ["deleted.sh"]);
});

test("fromV1: version 1's tabs become the project's files", () => {
  assert.deepEqual(fromV1({ files: [{ name: "script.sh", text: "echo 1\n" }, { name: "names.txt", text: "a\n" }], cur: 1, bottom: 300 }),
    { files: [{ path: "script.sh", text: "echo 1\n" }, { path: "names.txt", text: "a\n" }], cur: "names.txt" });
  assert.equal(fromV1({ files: [{ name: "ok.sh", text: "" }, { name: "../x", text: "" }], cur: 0 }), null);
  for (const bad of [null, {}, { files: [] }, { files: [{ name: "../x", text: "" }] }, { files: [{ name: "a.sh" }] }, "x"]) assert.equal(fromV1(bad), null);
});

test("intoFromV1: the old tab's text never pushes the kept files past 5 MB, and what does not fit stays in bash.v1", () => {
  const full = new Map([1, 2, 3, 4, 5].map((i) => [`m${i}.txt`, "x".repeat(1000000)]));
  assert.deepEqual(intoFromV1([{ path: "script.sh", text: "y".repeat(400000) }], full), { put: [], stays: true });
  assert.deepEqual(intoFromV1([{ path: "big.txt", text: "z".repeat(MAX_FILE + 1) }], new Map([["script.sh", "echo\n"]])), { put: [], stays: true });
  // what fits goes in, the rest stays; the project's own text is not copied
  const two = intoFromV1([{ path: "a.sh", text: "y".repeat(MAX_ALL - 5000010) }, { path: "b.sh", text: "y".repeat(100) }, { path: "m1.txt", text: "x".repeat(1000000) }], full);
  assert.deepEqual(two.put.map((f) => f.path), ["from-v1/a.sh"]);
  assert.equal(two.stays, true);
  assert.deepEqual(intoFromV1([{ path: "m1.txt", text: "x".repeat(1000000) }], full), { put: [], stays: false });
});

test("intoFromV1: what the visitor has in from-v1/ is never overwritten", () => {
  const files = new Map([["script.sh", "echo new\n"], ["from-v1", null], ["from-v1/script.sh", "echo mine\n"]]);
  assert.deepEqual(intoFromV1([{ path: "script.sh", text: "echo old\n" }], files), { put: [{ path: "from-v1/script.sh.2", text: "echo old\n" }], stays: false });
  assert.deepEqual(intoFromV1([{ path: "script.sh", text: "echo mine\n" }], files), { put: [], stays: false });      // there already
  files.set("from-v1/script.sh.2", "echo old\n");
  assert.deepEqual(intoFromV1([{ path: "script.sh", text: "echo old\n" }], files), { put: [], stays: false });
  for (let i = 2; i <= 9; i++) files.set(`from-v1/script.sh.${i}`, `echo ${i}\n`);
  assert.deepEqual(intoFromV1([{ path: "script.sh", text: "echo old\n" }], files), { put: [], stays: true });      // no free name
});

test("intoFromV1: a file named from-v1, or a folder where the copy would go, is never written over", () => {
  assert.deepEqual(intoFromV1([{ path: "script.sh", text: "echo old\n" }], new Map([["from-v1", "a file\n"]])), { put: [], stays: true });
  const files = new Map([["from-v1", null], ["from-v1/script.sh", null], ["from-v1/script.sh/a.sh", "echo a\n"]]);
  assert.deepEqual(intoFromV1([{ path: "script.sh", text: "echo old\n" }], files), { put: [{ path: "from-v1/script.sh.2", text: "echo old\n" }], stays: false });
  // a folder the store has no record of, known only by a file in it, is taken too
  assert.deepEqual(intoFromV1([{ path: "script.sh", text: "echo old\n" }], new Map([["from-v1/script.sh/a.sh", "echo a\n"]])).put.map((f) => f.path), ["from-v1/script.sh.2"]);
});

test("intoFromV1: the 1 MB of a file are bytes, not characters", () => {
  const e = "é".repeat(MAX_FILE / 2 + 1);      // over the limit in bytes, under it in characters
  assert.deepEqual(intoFromV1([{ path: "e.txt", text: e }], new Map([["script.sh", "echo\n"]])), { put: [], stays: true });
});

test("intoFromV1: a name that would be too long with its number stays in bash.v1", () => {
  const name = "n".repeat(63);      // NAME.2 would have 65 characters
  assert.deepEqual(intoFromV1([{ path: name, text: "echo old\n" }], new Map([["from-v1/" + name, "echo other\n"]])), { put: [], stays: true });
});

test("intoFromV1: two old files of one name with other texts get NAME and NAME.2", () => {
  const two = [{ path: "a.sh", text: "echo one\n" }, { path: "a.sh", text: "echo two\n" }];
  assert.deepEqual(intoFromV1(two, new Map([["script.sh", "echo\n"]])), { put: [{ path: "from-v1/a.sh", text: "echo one\n" }, { path: "from-v1/a.sh.2", text: "echo two\n" }], stays: false });
});

test("intoFromV1: with .2 to .8 taken, the text goes to .9", () => {
  const files = new Map([["from-v1/a.sh", "echo 1\n"]]);
  for (let i = 2; i <= 8; i++) files.set(`from-v1/a.sh.${i}`, `echo ${i}\n`);
  assert.deepEqual(intoFromV1([{ path: "a.sh", text: "echo old\n" }], files), { put: [{ path: "from-v1/a.sh.9", text: "echo old\n" }], stays: false });
});

import { openStore } from "../src/store.js";
test("openStore: without a usable IndexedDB the project lives in memory, and says so", async () => {
  for (const idb of [undefined, { open() { throw new Error("denied"); } }]) {
    const s = await openStore(idb);
    assert.equal(s.lasting, false);
    await s.put("a.sh", "echo\n"); await s.put("lib", null); await s.del("nothing");
    assert.deepEqual([...await s.all()], [["a.sh", "echo\n"], ["lib", null]]);
    await s.clear();
    assert.equal((await s.all()).size, 0);
  }
});

test("openStore: an open that never answers is given up after the limit, and a late answer is closed", async () => {
  let req = null, closed = false;
  const t0 = Date.now(), s = await openStore({ open() { return (req = {}); } }, 50);
  assert.equal(s.lasting, false);
  assert.ok(Date.now() - t0 < 1000);
  await s.put("a.sh", "echo\n");
  assert.deepEqual([...await s.all()], [["a.sh", "echo\n"]]);
  req.result = { close() { closed = true; } };
  req.onsuccess();
  assert.ok(closed, "the late connection stays open");
});
