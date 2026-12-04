// unkernel's distro header (its js/core/distro.ts), in the first 128 of the 1024 bytes erofs leaves free:
// "KWDISTRO", u32 version 1, u32 header length 128, u64 image size, u64 prefetch, the distro's name (32 bytes) and
// the image's id (64 bytes), little-endian, NUL-padded. The SDK fetches the first `prefetch` bytes in one request.
const MiB = 1048576;

export function distroHeader({ size, prefetch, name, id }) {
  const h = Buffer.alloc(128);
  h.write("KWDISTRO", 0, "latin1");
  h.writeUInt32LE(1, 8);
  h.writeUInt32LE(128, 12);
  h.writeBigUInt64LE(BigInt(size), 16);
  h.writeBigUInt64LE(BigInt(prefetch), 24);
  for (const [s, at, room] of [[name, 32, 32], [id, 64, 64]]) {
    const b = Buffer.from(s, "utf8");
    if (b.length >= room) throw new Error(`${JSON.stringify(s)} is too long for the header (at most ${room - 1} bytes)`);
    b.copy(h, at);
  }
  return h;
}

export function readHeader(bytes) {
  if (bytes.length < 128 || bytes.toString("latin1", 0, 8) !== "KWDISTRO" || bytes.readUInt32LE(8) !== 1 || bytes.readUInt32LE(12) < 128) return null;
  const str = (at, end) => { const b = bytes.subarray(at, end), z = b.indexOf(0); return b.subarray(0, z < 0 ? b.length : z).toString("utf8"); };
  return { size: Number(bytes.readBigUInt64LE(16)), prefetch: Number(bytes.readBigUInt64LE(24)), name: str(32, 64), id: str(64, 128) };
}

/** whole when size <= 16 MiB (unkernel fetches such images whole); else readEnd + 256 KiB, rounded up to 1 MiB, never past size */
export function prefetchFor(size, readEnd) {
  return size <= 16 * MiB ? size : Math.min(size, Math.ceil((readEnd + 262144) / MiB) * MiB);
}
