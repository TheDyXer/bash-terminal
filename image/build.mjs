// node image/build.mjs [ID ...]   (all of image/recipes.mjs without one) -> out/ID.erofs and out/ID.json
// The way cc-compiler's image/build.mjs makes its image, for every distro:
//   1. the distro's official tarball (if the recipe has one) is fetched to out/dl/ and its SHA-256 checked
//   2. a stock unkernel guest is the sandbox: it unpacks the tree to /build/root, installs with the distro's own
//      package manager in a chroot, adds unkernel's files (image/rootfs/), records with strace what a login shell and
//      the examples read (the boot set), and writes out/ID.tar with the boot set first. Nothing downloaded runs here.
//   3. mkfs.erofs (image/mkfs/, in WSL on Windows) packs the tar with zstd, keeping that order
//   4. one boot of the image from a disk that notes every read; how far it reads becomes the header's prefetch
// Needs the internet (the distros' packages) and, on Windows, WSL with Ubuntu.
import { createKernel, fetchDistro, directBackend, nodeFs, F_RO } from "unkernel";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, createReadStream, createWriteStream, existsSync, mkdirSync, openSync, readSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { distroHeader, prefetchFor, readHeader } from "./header.mjs";
import { BUILDERS, RECIPES } from "./recipes.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const out = root + "out/", dl = out + "dl/";
const R = "/build/root";
const MiB = 1048576, mib = (n) => (n / MiB).toFixed(1);
const t0 = Date.now();
const log = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = async (file) => { const h = createHash("sha256"); for await (const c of createReadStream(file)) h.update(c); return h.digest("hex"); };

const ids = process.argv.length > 2 ? process.argv.slice(2) : Object.keys(RECIPES);
for (const id of ids) if (!RECIPES[id]) throw new Error(`no recipe "${id}" in image/recipes.mjs (it has: ${Object.keys(RECIPES).join(", ")})`);
mkdirSync(dl, { recursive: true });

// ---- 1. the official tarball, pinned ----
async function fetchSource({ url, sha256: pin, file }) {
  const f = dl + file;
  if (!existsSync(f)) {
    log(`GET ${url}`);
    const r = await fetch(url);
    if (!r.ok) throw new Error(`GET ${url}: ${r.status} ${r.statusText}`);
    await pipeline(Readable.fromWeb(r.body), createWriteStream(f + ".part"));
    renameSync(f + ".part", f);
  }
  const got = await sha256(f);
  if (got !== pin) throw new Error(`out/dl/${file}: SHA-256 is ${got}, image/recipes.mjs pins ${pin}: check the new file's signature (README) and change the pin`);
}

// ---- 2. stage and tar, inside the guest ----
// What a login shell, the page's first commands and the examples' tools read: these files go first in the image.
const TRACE = `env -i HOME=/home/user USER=user LOGNAME=user SHELL=/bin/bash TERM=xterm-256color LANG=C.UTF-8 PATH=/usr/local/bin:/usr/bin:/bin /bin/bash -lic '
    ls -l / >/dev/null; cat /etc/os-release >/dev/null; id >/dev/null; setsid true; sleep 0
    mkdir -p /tmp/x && cd /tmp/x && printf "a,1\\nb,2\\n" > p.txt && sh -c "cat p.txt; readlink /proc/self/cwd" >/dev/null
    bash -n /etc/profile; date +%A; uname -m; seq 1 3; sort -t, -k2 -n p.txt | uniq -c | wc -l; cut -d, -f1 p.txt | grep a; tree -L 1 /tmp/x; cd / && rm -rf /tmp/x' >/dev/null 2>&1 </dev/null`;
const ALWAYS = "usr/local/sbin/kw-init etc/hostname etc/passwd etc/group etc/resolv.conf usr/lib/os-release usr/lib/kw-distro usr/lib/kw-image";

async function stage(id, d, image) {
  const distro = await fetchDistro(d.builder);
  const got = await sha256(distro);
  if (got !== BUILDERS[d.builder].sha256) throw new Error(`${distro}: SHA-256 is ${got}, image/recipes.mjs pins ${BUILDERS[d.builder].sha256} for the builder "${d.builder}" (${BUILDERS[d.builder].image})`);
  const vm = await createKernel({
    distro, net: directBackend(), memoryMiB: 3072,      // the new tree sits in the guest's RAM
    mounts: {
      "/out": { fs: nodeFs(out), requestTimeout: 0 },
      "/dl": { fs: nodeFs(dl), readOnly: true },
      "/rootfs": { fs: nodeFs(root + "image/rootfs"), readOnly: true },
    },
  });
  const sh = async (cmd) => {
    log("$ " + cmd.trim().split("\n")[0]);
    const r = await vm.exec("bash", ["-ec", `R=${R}\n${cmd}`], { user: "root", cwd: "/" });
    const said = (r.stdout + r.stderr).trimEnd();
    if (said) console.log(said.split("\n").slice(-15).join("\n"));
    if (r.exitCode !== 0) throw new Error(`${id}: failed (${r.exitCode}): ${cmd.trim().split("\n")[0]}`);
    return r.stdout;
  };
  try {
    if (d.builder === "alpine") {      // the build's own shell, and GNU tar and chroot (busybox's lack --xattrs and --userspec)
      const r = await vm.exec("sh", ["-c", "apk --no-cache add bash >/dev/null"], { user: "root" });
      if (r.exitCode !== 0) throw new Error(`${id}: apk add bash failed in the builder: ${r.stderr}`);
      await sh("apk --no-cache add strace tar coreutils >/dev/null; strace -V | head -1");
    } else await sh("apt-get install -y -q strace >/dev/null 2>&1; strace -V | head -1");
    await sh(`mkdir -p $R\n${d.unpack}\ndu -sh $R`);
    // the chroot's view of the world while packages install
    await sh(`for m in proc sys dev; do mkdir -p $R/$m; done
      mount -t proc proc $R/proc; mount --rbind /sys $R/sys; mount --rbind /dev $R/dev
      rm -f $R/etc/resolv.conf; cp /etc/resolv.conf $R/etc/resolv.conf`);
    await sh(d.install);
    if (d.kw) {
      // tar, not cp: a distro's directory symlinks stay (Fedora 45: /usr/local/sbin -> bin)
      await sh(`for s in /rootfs/common /rootfs/${id}; do [ -d $s ] || continue; tar -C $s -cf - --owner=0 --group=0 . | tar -C $R -xf - --keep-directory-symlink --no-overwrite-dir; done
        chmod 755 $R/usr/local/sbin/kw-init $R/usr/local/sbin/poweroff $R/usr/local/sbin/halt $R/usr/local/sbin/reboot
        chmod 440 $R/etc/sudoers.d/kw-user
        echo ${id} > $R/usr/lib/kw-distro; echo unkernel > $R/etc/hostname
        printf '127.0.0.1\\tlocalhost\\n127.0.1.1\\tunkernel\\n::1\\tlocalhost ip6-localhost ip6-loopback\\n' > $R/etc/hosts`);
    }
    // the checks: each one a failed build if it fails
    await sh(`echo ${image} > $R/usr/lib/kw-image
      chroot $R sudo -n -u user true; echo sudo works
      chroot $R bash --version | head -1; chroot $R tree --version | head -1
      for c in setsid curl; do chroot $R sh -c "command -v $c"; done`);
    // the boot set: the files the trace opened or ran, resolved inside the chroot, regular files only
    await sh(`strace -f -qq -o /tmp/boot.trace -e trace=openat,execve chroot --userspec=1000:1000 $R ${TRACE} || true
      grep -E '(openat|execve)\\(' /tmp/boot.trace | grep -v '= -1 ' | sed -n 's/^[0-9]* *[a-z]*(\\(AT_FDCWD, \\)\\{0,1\\}"\\([^"]*\\)".*/\\2/p' | awk '!s[$0]++' > /tmp/boot.paths
      for p in ${ALWAYS}; do echo /$p; done >> /tmp/boot.paths
      chroot $R sh -c 'while read -r p; do r=$(readlink -f "$p" 2>/dev/null) || continue; case "$r" in /tmp/*|/proc/*|/sys/*|/dev/*|/run/*) continue;; esac; [ -f "$r" ] && [ ! -L "$r" ] && echo ".$r"; done' < /tmp/boot.paths | awk '!s[$0]++' > /tmp/boot
      n=$(wc -l < /tmp/boot); echo "boot set: $n files"
      [ "$n" -ge 15 ] || { echo "the trace saw too little: the login shell did not run in the chroot"; exit 1; }`);
    await sh(`chroot $R gpgconf --kill all 2>/dev/null || true
      # deepest first, one by one: busybox's umount (the Alpine builder) has no -R
      grep " $R/" /proc/mounts | cut -d' ' -f2 | sort -r | while read -r m; do umount "$m" 2>/dev/null || umount -l "$m" 2>/dev/null || true; done
      if grep " $R/" /proc/mounts; then echo still mounted; exit 1; fi
      rm -rf $R/tmp/* $R/var/tmp/* $R/var/log/*.log 2>/dev/null || true; du -sh $R`);
    // The tar's order is the image's order: every directory, the boot set, then the rest by name.
    const first = +(await sh(`cd $R
      find . -mindepth 1 -type d | sort > /tmp/dirs
      find . -mindepth 1 ! -type d | sort | grep -vxFf /tmp/boot > /tmp/rest
      cat /tmp/dirs /tmp/boot /tmp/rest > /tmp/order
      rm -f /out/${id}.tar; tar -C $R --no-recursion --numeric-owner --xattrs --xattrs-include='*' -cf /out/${id}.tar -T /tmp/order
      n=0; while read -r p; do [ -s "$p" ] && n=$((n + 1)); done < /tmp/boot; echo $n`)).trim().split("\n").pop();
    if (!(first > 0)) throw new Error(`${id}: no boot set`);
    return first;
  } finally {
    vm.write("poweroff\n");
    await Promise.race([vm.exited, sleep(15000)]);
  }
}

// ---- 3. pack, on Linux ----
const wsl = process.platform === "win32";
const lx = (p) => (wsl ? p.replaceAll("\\", "/").replace(/^([A-Za-z]):\//, (_, d) => `/mnt/${d.toLowerCase()}/`) : p);
const bash = (cmd) => execFileSync(wsl ? "wsl" : "bash", wsl ? ["-d", "Ubuntu", "--", "bash", "-lc", cmd] : ["-lc", cmd], { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
let mkfs;
function pack(id, first) {
  const img = out + id + ".erofs", tar = out + id + ".tar";
  mkfs ??= bash(`bash '${lx(root)}image/mkfs/build-mkfs.sh' '${lx(out)}tools'`).split("\n").pop();
  // zstd: the only compression this kernel reads. 128 KiB clusters + fragments: unkernel's own choice for its images.
  // --sort=tar: data in the tar's order; --nofrag-first: the boot set keeps its tails with it; --MZ-front: every inode
  // and directory before the data, in as many blocks as mkfs says it needs when 1 is not enough (unkernel's two passes).
  const run = (front) => bash(`'${mkfs}' --quiet --tar=f -zzstd,level=15 -C131072 -Efragments --sort=tar --nofrag-first=${first} --MZ --MZ-front=${front} -L kwroot '${lx(img)}' '${lx(tar)}'`);
  rmSync(img, { force: true });
  try { run(1); }
  catch (e) {
    const need = /the metazone needs (\d+) blocks/.exec(String(e.stderr));
    if (!need) throw new Error(`${id}: mkfs.erofs failed: ` + String(e.stderr).slice(-600));
    rmSync(img, { force: true });
    run(need[1]);
  }
}

// ---- 4. how far does a boot read? ----
async function measure(id, image) {
  const img = out + id + ".erofs";
  const fd = openSync(img, "r+"), size = statSync(img).size;
  try {
    const reads = [];
    const disk = {
      size, readOnly: true, flags: F_RO,
      read(off, views) { let at = off; for (const v of views) { readSync(fd, v, 0, v.length, at); at += v.length; } reads.push([off, at - off]); },
      write() { throw new Error("the image is read-only"); },
    };
    const vm = await createKernel({ distro: disk, memoryMiB: 512 });
    let seen = "", bootRead = 0;
    try {
      const pty = await vm.spawn(undefined, undefined, { cols: 100, rows: 30 });
      const dec = new TextDecoder();
      pty.output.pipeTo(new WritableStream({ write: (b) => { seen += dec.decode(b, { stream: true }); } })).catch(() => {});
      const prompt = () => /[⇒$#]\s*$/.test(seen.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ""));
      for (const end = Date.now() + 120000; Date.now() < end && !prompt(); ) await sleep(20);
      if (!prompt()) throw new Error(`out/${id}.erofs: no prompt within 120 s; the console showed:\n${seen.slice(-600)}`);
      bootRead = reads.reduce((n, r) => n + r[1], 0);      // up to the prompt
      await vm.exec("sh", ["-c", 'mkdir -p "$0" && cat > "$0/a.sh"', "/home/user/project"], { input: "echo hi\n" });
      const n = await vm.exec("bash", ["-n", "a.sh"], { cwd: "/home/user/project" });
      if (n.exitCode !== 0) throw new Error(`out/${id}.erofs: bash -n failed: ${n.stderr}`);
    } finally {
      vm.write("poweroff\n");
      await Promise.race([vm.exited, sleep(8000)]);
    }
    // How far the reads go from the image's start without a gap of 2 MiB: the boot set lies there. A read beyond
    // that (a file the trace missed, the kernel's probe of the device's end) is fetched by itself later.
    let readEnd = 0;
    for (const [off, len] of reads.slice().sort((a, b) => a[0] - b[0])) if (off <= readEnd + 2 * MiB) readEnd = Math.max(readEnd, off + len);
    const prefetch = prefetchFor(size, readEnd);
    const start = Buffer.alloc(1024);
    readSync(fd, start, 0, 1024, 0);
    if (start.some((b) => b)) throw new Error(`out/${id}.erofs: the first 1024 bytes are not free for the header`);
    const head = distroHeader({ size, prefetch, name: id, id: image });
    writeSync(fd, head, 0, head.length, 0);
    readSync(fd, start, 0, 128, 0);
    if (readHeader(start)?.id !== image) throw new Error(`out/${id}.erofs: the header did not read back`);
    return { size, prefetch, bootRead };
  } finally {
    closeSync(fd);
  }
}

const day = new Date().toISOString().slice(0, 10).replaceAll("-", "");
for (const id of ids) {
  const d = RECIPES[id], image = `${id}-${day}`;
  log(`${id}: ${image}, built in unkernel's ${d.builder} (${BUILDERS[d.builder].image})`);
  if (d.source) await fetchSource(d.source);
  const first = await stage(id, d, image);
  log(`${id}: out/${id}.tar ${mib(statSync(out + id + ".tar").size)} MiB, ${first} boot files with data first; packing`);
  pack(id, first);
  const m = await measure(id, image);
  writeFileSync(out + id + ".json", JSON.stringify({ id, image, ...m, built: new Date().toISOString() }, null, 2) + "\n");
  rmSync(out + id + ".tar");
  log(`out/${id}.erofs ${mib(m.size)} MiB, a boot reads ${mib(m.bootRead)} MiB, prefetch ${mib(m.prefetch)} MiB`);
}
process.exit(0);      // the kernel's worker threads keep Node alive otherwise
