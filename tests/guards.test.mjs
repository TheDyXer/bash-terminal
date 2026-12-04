// image/guards.mjs: what the build takes from its guest, tried with what a hostile install script could leave there
import { test } from "node:test";
import assert from "node:assert/strict";
import { linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { local, packageList, printable, stagedTar } from "../image/guards.mjs";

test("local: this PC, the LAN and anything that is not a dotted quad are refused; the internet is not", () => {
  for (const ip of ["0.0.0.0", "10.1.2.3", "127.0.0.1", "169.254.169.254", "172.16.0.1", "172.31.255.255", "192.168.1.1", "100.64.0.1",
    "100.127.255.255", "198.18.0.1", "198.19.255.255", "224.0.0.1", "255.255.255.255", "::1", "fe80::1", "fc00::1", "::ffff:192.168.1.1",
    "example.com", "192.168.1.1:80", "010.0.0.1", "012.0.0.1", "1.2.3.4 ", "1.2.3.4\n", "", "x8.8.8.8",
    // what inet_aton reads as 127.0.0.1, and quads that are not canonical
    "0177.0.0.1", "0x7f.0.0.1", "127.1", "8.8.8.08", "8.8.8.256", "8.8.8.1000",
    // a leading zero or a value over 255 in a middle octet (inet_aton reads 192.0250.1.1 as 192.168.1.1)
    "8.010.8.8", "192.0250.1.1", "8.256.8.8"]) assert.equal(local(ip), true, JSON.stringify(ip));
  for (const ip of ["172.15.255.255", "172.32.0.1", "192.167.1.1", "100.63.255.255", "100.128.0.1", "198.17.0.1", "198.20.0.1", "8.8.8.8", "93.184.216.34",
    "8.8.0.8", "8.8.8.255"])
    assert.equal(local(ip), false, ip);
});

test("packageList: dpkg, pacman, apk and rpm lists pass; anything else fails the build", () => {
  for (const list of [
    "libc6:arm64\t2.43-2ubuntu2.3\nxz-utils\t1:5.4.1-0.2\nlibssl3\t3.0.11-1~deb12u2\ng++\t4:12.2.0-3\n",
    "gcc-libs 14.1.1+r58+gfc9fa-1\nvulkan-headers 1:1.3.285-1\n",
    "musl-1.2.5-r0\nncurses-terminfo-base-6.4_p20240420-r0\n",
    "bash 5.2.26-3.fc40.aarch64\nlibstdc++ 14.0.1-0.15.fc40.aarch64\n",
  ]) assert.equal(packageList("x", list), list);
  assert.equal(packageList("x", "a 1"), "a 1\n");
  const fails = (text, why) => assert.throws(() => packageList("x", text), (e) => e.message.startsWith("x: the package list is not a list of packages") && e.message.includes(why), JSON.stringify(text).slice(0, 80));
  for (const l of ["gitdir: somewhere", "ref: refs/heads/main", "-----BEGIN 1", "../etc/passwd 1", "a 1;rm -rf", "a 1|b", "a 1/b", "a 1=", "a 1%",
    "a\t1\tz", "a 1 ", "a  1", "a b 1", "a 1\r", "a 1\u0000", "a 1\b", "a 1\x1b[2J", "foo\t", "foo rc1-1", "gpg-pubkey-e99d6ad1-d8f2a1c3", "foo (none):1.0-1",
    "a 1;2", "a-1;2", "a-1 x", "a/b-1"])
    fails(`ok 1\n${l}\nok 2\n`, JSON.stringify(l).slice(1, 6));
  fails("", "it is empty");
  fails(" \n\n", "it is empty");
  fails("a 1\n".repeat(20001), "20001 lines");
  fails("a 1\n" + `b ${"1".repeat(1048576)}\n`, "bytes");
  fails(`a ${"1".repeat(255)}\n`, "a 111");
  fails("a 1\r\nb 2\r\n", "a 1\\r");
  // the message reaches the build's terminal: no escape sequence of the guest's in it, C1 (\x9b is CSI) included
  assert.throws(() => packageList("x", "a 1\x9b2J\x1b[2J\x9d0;t\x07\n"), (e) => e.message.startsWith("x: the package list") && !/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(e.message));
});

test("stagedTar: ID.tar alone as a plain file, of at most the cap; a link, a hard link, a second entry or a folder fail", () => {
  const top = mkdtempSync(join(tmpdir(), "guards-"));
  let n = 0;
  const stage = (make) => { const d = join(top, `s${n++}`) + "/"; mkdirSync(d); make(d); return d; };
  const fails = (d, why, max) => assert.throws(() => stagedTar("x", d, max), (e) => e.message.startsWith("x: the stage folder must hold x.tar alone") && e.message.includes(why), why);
  try {
    writeFileSync(join(top, "secret"), "of this PC");
    const ok = stage((d) => writeFileSync(d + "x.tar", "tar"));
    assert.equal(stagedTar("x", ok), ok + "x.tar");
    fails(ok, "x.tar is 3 bytes, more than 2", 2);
    assert.equal(stagedTar("x", ok, 3), ok + "x.tar");      // the cap itself is allowed
    // the default cap, 4 GiB, on a file that only claims the size (sparse, or allocated and never written)
    const big = stage((d) => { writeFileSync(d + "x.tar", ""); truncateSync(d + "x.tar", 4 * 1024 ** 3); });
    assert.equal(stagedTar("x", big), big + "x.tar");
    truncateSync(big + "x.tar", 4 * 1024 ** 3 + 1);
    fails(big, "x.tar is 4294967297 bytes, more than 4294967296");
    fails(stage(() => {}), "x.tar is missing");
    fails(stage((d) => { writeFileSync(d + "x.tar", "tar"); writeFileSync(d + "packages.txt", "a 1\n"); }), '"packages.txt"');
    fails(stage((d) => linkSync(join(top, "secret"), d + "x.tar")), "x.tar is a file with 2 names (a hard link)");
    fails(stage((d) => mkdirSync(d + "x.tar")), "x.tar is not a file");
    // a name the guest chose reaches the build's terminal without its escape sequences
    const named = stage((d) => { writeFileSync(d + "x.tar", "tar"); writeFileSync(d + "\x9b2J\x9d0;t", ""); });
    assert.throws(() => stagedTar("x", named), (e) => e.message.startsWith("x: the stage folder must hold x.tar alone") && !/[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(e.message));
    // a file link needs rights Windows does not give by default; a junction (a folder link) needs none
    fails(stage((d) => { try { symlinkSync(join(top, "secret"), d + "x.tar"); } catch { symlinkSync(top, d + "x.tar", "junction"); } }), "x.tar is a link");
  } finally {
    rmSync(top, { recursive: true, force: true });
  }
});

test("printable: the guest's text loses its control characters, keeps lines, tabs and other text", () => {
  assert.equal(printable("a\tb\nc ⇒ é"), "a\tb\nc ⇒ é");
  assert.equal(printable("\x1b]0;title\x07\x1b[2J\rx\x00\x7f\x9b31m"), "]0;title[2Jx31m");
  // every control code, C0, DEL and C1, but tab and newline
  for (let c = 0; c <= 0x9f; c++) if ((c < 0x20 || c >= 0x7f) && c !== 9 && c !== 10) assert.equal(printable("a" + String.fromCharCode(c) + "b"), "ab", `code 0x${c.toString(16)}`);
});
