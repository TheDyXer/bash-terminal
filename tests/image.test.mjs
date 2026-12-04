import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { distroHeader, readHeader, prefetchFor } from "../image/header.mjs";
import { fetchPinned } from "../image/download.mjs";
const MiB = 1048576;

test("distroHeader: unkernel's 128 bytes, and back", () => {
  const h = distroHeader({ size: 37392384, prefetch: 8 * MiB, name: "ubuntu", id: "ubuntu-20261204" });
  assert.equal(h.length, 128);
  assert.equal(h.toString("latin1", 0, 8), "KWDISTRO");
  assert.equal(h.readUInt32LE(8), 1);
  assert.equal(h.readUInt32LE(12), 128);
  assert.equal(h.readBigUInt64LE(16), 37392384n);
  assert.equal(h.readBigUInt64LE(24), BigInt(8 * MiB));
  assert.deepEqual(readHeader(h), { size: 37392384, prefetch: 8 * MiB, name: "ubuntu", id: "ubuntu-20261204" });
  assert.equal(readHeader(Buffer.alloc(128)), null);
  assert.throws(() => distroHeader({ size: 1, prefetch: 1, name: "x".repeat(32), id: "a" }), /too long/);
});

test("prefetchFor: whole up to 16 MiB, else the reads' end and 256 KiB, in whole MiB, never past the end", () => {
  assert.equal(prefetchFor(7217152, 2 * MiB), 7217152);
  assert.equal(prefetchFor(16 * MiB, 3 * MiB), 16 * MiB);
  assert.equal(prefetchFor(37392384, 7.3 * MiB), 8 * MiB);
  assert.equal(prefetchFor(37392384, 7 * MiB), 8 * MiB);
  assert.equal(prefetchFor(20 * MiB, 19.9 * MiB), 20 * MiB);
});

test("fetchPinned: kept only when it matches its pin, never under its name half-written or wrong", async () => {
  const body = Buffer.from("a distro's root file system\n");
  const pin = createHash("sha256").update(body).digest("hex");
  const server = http.createServer((req, res) => req.url === "/slow" ? res.write("a start, never an end") : res.end(req.url === "/good" ? body : Buffer.from("something else\n")));
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${server.address().port}/`;
  const dir = mkdtempSync(join(tmpdir(), "fetch-pinned-")), file = join(dir, "root.tar.gz");
  try {
    await fetchPinned(url + "good", pin, file);
    assert.deepEqual(readFileSync(file), body);
    await fetchPinned(url + "bad", pin, file);      // there already and right: not fetched again
    rmSync(file);
    await assert.rejects(fetchPinned(url + "bad", pin, file), /differs from its pin.*owner's decision/s);
    assert.deepEqual(readdirSync(dir), []);
    writeFileSync(file, "changed on disk\n");
    await assert.rejects(fetchPinned(url + "good", pin, file), /differs from its pin/);
    assert.deepEqual(readdirSync(dir), []);
    await assert.rejects(fetchPinned(url + "good", pin, file, { maxBytes: 10 }), /more than 10 bytes/);
    await assert.rejects(fetchPinned(url + "slow", pin, file, { timeoutMs: 300 }), /not done in 0.3 s/);
    assert.deepEqual(readdirSync(dir), []);
  } finally {
    server.closeAllConnections();
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
