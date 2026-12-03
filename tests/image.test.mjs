import { test } from "node:test";
import assert from "node:assert/strict";
import { distroHeader, readHeader, prefetchFor } from "../image/header.mjs";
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
