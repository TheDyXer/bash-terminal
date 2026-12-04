// node image/build.mjs [ID ...]   (without one: the ids of DISTROS in src/distros.js) -> out/ID.erofs, out/ID.json, image/packages/ID.txt
// The way cc-compiler's image/build.mjs makes its image, for every distro:
//   1. the distro's official tarball (if the recipe has one) is fetched to out/dl/ and its SHA-256 checked
//   2. a stock unkernel guest is the sandbox: it unpacks the tree to /build/root, installs with the distro's own
//      package manager in a chroot, adds unkernel's files (image/rootfs/), records with strace what a login shell, the
//      page's first steps and the examples read (the boot set), and writes ID.tar with the boot set first into out/stage/ID/. Nothing
//      downloaded runs here.
//   3. mkfs.erofs (image/mkfs/, in WSL on Windows) packs the tar with zstd, keeping that order, to out/ID.erofs.part
//   4. one boot of the image from a disk that notes every read; how far it reads becomes the header's prefetch
//   5. only then is it named out/ID.erofs: a build that fails or is stopped leaves no image and no out/ID.json
// Needs the internet (the distros' packages) and, on Windows, WSL with Ubuntu.
import { createKernel, fetchDistro, directBackend, policyBackend, nodeFs, F_RO } from "unkernel";
import { execFileSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, readSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { fetchPinned, sha256 } from "./download.mjs";
import { ACCOUNTS, local, packageList, printable, stagedTar } from "./guards.mjs";
import { distroHeader, prefetchFor, readHeader } from "./header.mjs";
import { BUILDERS, RECIPES } from "./recipes.mjs";
import { ABOUT, DISTROS } from "../src/distros.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const out = root + "out/", dl = out + "dl/";
const R = "/build/root";
const MiB = 1048576, mib = (n) => (n / MiB).toFixed(1);
const t0 = Date.now();
const log = (s) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0)}s] ${s}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sdkLog = (m) => console.error(printable(String(m)));      // the SDK's own messages can carry the guest's text
// an error nobody awaits, or one thrown in a worker, can hold the guest's text too (Node would print it raw)
for (const ev of ["unhandledRejection", "uncaughtException"]) process.on(ev, (e) => { console.error(printable(String(e?.stack ?? e))); process.exit(1); });

const ids = process.argv.length > 2 ? process.argv.slice(2) : DISTROS.map((d) => d.id);      // a distro taken out of DISTROS is neither built nor tested
for (const id of ids) if (!RECIPES[id]) throw new Error(`no recipe "${id}" in image/recipes.mjs (it has: ${Object.keys(RECIPES).join(", ")})`);
mkdirSync(dl, { recursive: true });

// ---- 2. stage and tar, inside the guest ----
// What a login shell, the page's first commands and the examples' tools read: these files go first in the image.
const TRACE = `env -i HOME=/home/user USER=user LOGNAME=user SHELL=/bin/bash TERM=xterm-256color LANG=C.UTF-8 PATH=/usr/local/bin:/usr/bin:/bin /bin/bash -lic '
    ls -l / >/dev/null; cat /etc/os-release >/dev/null; id >/dev/null; setsid true; sleep 0
    mkdir -p /tmp/x && cd /tmp/x && printf "a,1\\nb,2\\n" > p.txt && sh -c "cat p.txt; readlink /proc/self/cwd" >/dev/null
    bash -n /etc/profile; date +%A; uname -m; seq 1 3; sort -t, -k2 -n p.txt | uniq -c | wc -l; cut -d, -f1 p.txt | grep a; tree -L 1 /tmp/x; cd / && rm -rf /tmp/x
    bash /tmp/kw-page.sh'`;
// What the page runs once the Linux is up, before it says "Ready": the same programs with the same kinds of arguments,
// as the site's user, in ~/project. Compare with src/app.js (boot: ABOUT) and src/shell.js (restore, list, open, read,
// check). The trace runs it (its files go into the boot set), and so does the boot that measures the prefetch.
const PAGE = `set -e
p=$HOME/project
[ ! -e "$p" ] || { echo "$p is in the image already"; exit 1; }
bash -c '${ABOUT}' >/dev/null
sh -c 'mkdir -p -- "$0/$1"' "$p" lib
sh -c 'mkdir -p -- "$0/$1" && { cat > "$0/$2" && echo w && stat -c "%s|%Y" -- "$0/$2"; }' "$p" . script.sh </etc/hostname >/dev/null
list() { sh -c '[ -d "$0" ] || exit 3
date +%s && stat -c %i.%W "$0" && cd "$0" || exit 1
find . -mindepth 1 ! -path "*$1*" \\( -type d -o -type f \\) -exec stat -c '"'%F|%s|%Y|%n'"' {} +
exit 0' "$p" $'\\n' >/dev/null; }
list
sh -c 'mkdir -p "$0"' "$p"
list
(cd "$p" && head -c 1048577 -- script.sh >/dev/null && bash -n -- script.sh)
rm -rf "$p"`;
const TRACED = "bash tree sort uniq cut stat find head";      // programs the trace must have run (an execve that worked), or it did not trace the examples and the page
const ALWAYS = "usr/local/sbin/kw-init etc/hostname etc/passwd etc/group etc/resolv.conf usr/lib/os-release usr/lib/kw-distro usr/lib/kw-image";

// The build guest's network: the internet, never this PC, its LAN or another local address (a package's install
// script runs as root in there). The guest's own DNS lookups go through the backend, not through this.
const publicOnly = (id) => policyBackend(directBackend(), ({ transport, host, port }) => {
  if (!local(host)) return true;
  log(`${id}: the build guest's ${transport} connection to ${host}:${port} refused: a local address`);
  return false;
}, { sniff: {} });

async function stage(id, d, image, dir) {
  const distro = await fetchDistro(d.builder);
  const got = await sha256(distro);
  if (got !== BUILDERS[d.builder].sha256) throw new Error(`${distro}: SHA-256 is ${got}, image/recipes.mjs pins ${BUILDERS[d.builder].sha256} for the builder "${d.builder}" (${BUILDERS[d.builder].image})`);
  const vm = await createKernel({
    distro, net: publicOnly(id), memoryMiB: 3072, log: sdkLog,      // the new tree sits in the guest's RAM
    mounts: {
      // root in the chroot can write wherever /out leads: only this build's empty folder, never out/tools (mkfs runs in WSL), out/dl or an image
      "/out": { fs: nodeFs(dir), requestTimeout: 0 },
      "/dl": { fs: nodeFs(dl), readOnly: true },
      "/rootfs": { fs: nodeFs(root + "image/rootfs"), readOnly: true },
    },
  });
  const sh = async (cmd, { quiet } = {}) => {
    log("$ " + cmd.trim().split("\n")[0]);
    const r = await vm.exec("bash", ["-eo", "pipefail", "-c", `R=${R}\n${cmd}`], { user: "root", cwd: "/" });
    const said = (quiet ? r.stderr : r.stdout + r.stderr).trimEnd();
    if (said) console.log(printable(said.split("\n").slice(-15).join("\n")));
    if (r.exitCode !== 0) throw new Error(`${id}: failed (${r.exitCode}): ${cmd.trim().split("\n")[0]}`);
    return r.stdout;
  };
  let failed;
  try {
    if (d.builder === "alpine") {      // the build's own shell, and GNU tar and chroot (busybox's lack --xattrs and --userspec)
      const r = await vm.exec("sh", ["-c", "apk --no-cache add bash >/dev/null"], { user: "root" });
      if (r.exitCode !== 0) throw new Error(`${id}: apk add bash failed in the builder: ${printable(r.stderr)}`);
      await sh("apk --no-cache add strace tar coreutils >/dev/null; strace -V | sed -n 1p");
    } else await sh("apt-get install -y -q strace >/dev/null 2>&1; strace -V | sed -n 1p");
    await sh(`echo "/out: [$(ls -A /out)]"; [ -z "$(ls -A /out)" ] || { echo "/out is not this build's empty folder"; exit 1; }
      mkdir -p $R\n${d.unpack}\ndu -sh $R`);
    // the chroot's view of the world while packages install
    await sh(`for m in proc sys dev; do mkdir -p $R/$m; done
      mount -t proc proc $R/proc; mount --rbind /sys $R/sys; mount --rbind /dev $R/dev
      rm -f $R/etc/resolv.conf; cp /etc/resolv.conf $R/etc/resolv.conf`);
    await sh(d.install);
    if (d.kw) {
      // tar, not cp: a distro's directory symlinks stay (Fedora 45: /usr/local/sbin -> bin)
      // the checkout's modes say nothing (nodeFs on Windows gives every file 0777): no file of ours is writable by all,
      // each is 0644, and the few below get their own mode
      await sh(`for s in /rootfs/common /rootfs/${id}; do [ -d $s ] || continue; tar -C $s -cf - --owner=0 --group=0 --mode=go-w . | tar -C $R -xf - --keep-directory-symlink --no-overwrite-dir
          (cd $s && find . -type f) | while read -r f; do chmod 644 "$R/$f"; done; done
        chmod 755 $R/usr/local/sbin/kw-init $R/usr/local/sbin/poweroff $R/usr/local/sbin/halt $R/usr/local/sbin/reboot
        chmod 440 $R/etc/sudoers.d/kw-user
        echo ${id} > $R/usr/lib/kw-distro; echo unkernel > $R/etc/hostname
        printf '127.0.0.1\\tlocalhost\\n127.0.1.1\\tunkernel\\n::1\\tlocalhost ip6-localhost ip6-loopback\\n' > $R/etc/hosts`);
    }
    // the checks, each one a failed build if it fails; and what the image holds, for image/packages/ID.txt
    await sh(ACCOUNTS);
    await sh(`echo ${image} > $R/usr/lib/kw-image
      chroot --userspec=1000:1000 $R sudo -n true; echo "sudo -n works for uid 1000"
      rm -f $R/home/user/.sudo_as_admin_successful      # Debian's and Ubuntu's sudo notes that first use in the home
      chroot $R bash --version | sed -n 1p; chroot $R tree --version
      for c in setsid curl; do chroot $R sh -c "command -v $c"; done`);
    const packages = packageList(id, await sh(d.packages, { quiet: true }));      // its stdout: no file the host would read
    // the boot set: the files the trace opened or ran, resolved inside the chroot, regular files only
    // (-ff: a file per process, so no call is split into "unfinished" and "resumed" lines by another process's)
    await sh(`cat > $R/tmp/kw-page.sh <<'KWPAGE'
${PAGE}
KWPAGE
      if ! strace -ff -qq -o /tmp/boot.trace -e trace=openat,execve chroot --userspec=1000:1000 $R ${TRACE} >/tmp/trace.said 2>&1 </dev/null; then
        echo "the boot trace failed:"; tail -20 /tmp/trace.said; exit 1
      fi
      cat /tmp/boot.trace.* > /tmp/boot.all
      grep -E '(openat|execve)\\(' /tmp/boot.all | grep -v '= -1 ' | sed -n 's/^[0-9]* *[a-z]*(\\(AT_FDCWD, \\)\\{0,1\\}"\\([^"]*\\)".*/\\2/p' | awk '!s[$0]++' > /tmp/boot.paths
      for p in ${TRACED}; do [ -n "$(grep -E '^execve\\("[^"]*/'"$p"'",' /tmp/boot.all | grep -v '= -1 ' || true)" ] || { echo "the trace never ran $p (no execve of it that worked)"; exit 1; }; done
      for p in ${ALWAYS}; do echo /$p; done >> /tmp/boot.paths
      chroot $R sh -c 'while read -r p; do r=$(readlink -f "$p" 2>/dev/null) || continue; case "$r" in /tmp/*|/proc/*|/sys/*|/dev/*|/run/*) continue;; esac; [ -f "$r" ] && [ ! -L "$r" ] && echo ".$r"; done; true' < /tmp/boot.paths | awk '!s[$0]++' > /tmp/boot
      n=$(wc -l < /tmp/boot); echo "boot set: $n files"
      [ "$n" -ge 15 ] || { echo "the trace saw too little: the login shell did not run in the chroot"; exit 1; }`);
    await sh(`chroot $R gpgconf --kill all 2>/dev/null || true
      # deepest first, one by one: busybox's umount (the Alpine builder) has no -R
      { grep " $R/" /proc/mounts || true; } | cut -d' ' -f2 | sort -r | while read -r m; do umount "$m" 2>/dev/null || umount -l "$m" 2>/dev/null || true; done
      if grep " $R/" /proc/mounts; then echo still mounted; exit 1; fi
      rm -rf $R/tmp/* $R/var/tmp/* 2>/dev/null || true; find $R/var/log -type f -delete 2>/dev/null || true`);
    // nothing in the image that any user may write: no file, and no directory without the sticky bit (one of our
    // files laid early and not again keeps the checkout's 0777); the names on the last line, which the log keeps.
    // A step of its own, so a failure names this find.
    await sh(`w=$(find $R -xdev \\( -type f -o -type d ! -perm -1000 \\) -perm -o+w | sed "s|^$R||")
      [ -z "$w" ] || { echo "$(echo "$w" | wc -l) files or directories any user may write: $(echo "$w" | sed -n 1,10p | tr '\\n' ' ')"; exit 1; }
      du -sh $R`);
    // The tar's order is the image's order: every directory, the boot set, then the rest by name.
    const first = +(await sh(`cd $R
      find . -mindepth 1 -type d | sort > /tmp/dirs
      find . -mindepth 1 ! -type d | sort | grep -vxFf /tmp/boot > /tmp/rest
      cat /tmp/dirs /tmp/boot /tmp/rest > /tmp/order
      tar -C $R --no-recursion --numeric-owner --xattrs --xattrs-include='*' -cf /out/${id}.tar -T /tmp/order
      n=0; while read -r p; do [ -s "$p" ] && n=$((n + 1)); done < /tmp/boot; echo $n`)).trim().split("\n").pop();
    if (!(first > 0)) throw new Error(`${id}: no boot set`);
    return { first, packages };
  } catch (e) {
    failed = e;
    throw e;
  } finally {
    // the guest must be gone before the host looks at what it wrote: a running one could still change it
    try {
      const gone = (ms) => Promise.race([vm.exited.then(() => true), sleep(ms).then(() => false)]);
      vm.write("poweroff\n");
      if (!(await gone(15000))) { log(`${id}: the build guest did not power off in 15 s; stopping it`); vm.stop({ reason: "the build guest did not power off" }).catch(() => {}); }
      if (!(await gone(15000))) throw new Error(`${id}: the build guest is still running; nothing it wrote is used`);
    } catch (e) {
      if (!failed) throw e;
      failed.message += `\n(and then: ${e.message})`;      // the build's own failure is the one to read
    }
  }
}

// ---- 3. pack, on Linux ----
const wsl = process.platform === "win32";
const lx = (p) => (wsl ? p.replaceAll("\\", "/").replace(/^([A-Za-z]):\//, (_, d) => `/mnt/${d.toLowerCase()}/`) : p);
const bash = (cmd) => execFileSync(wsl ? "wsl" : "bash", wsl ? ["-d", "Ubuntu", "--", "bash", "-lc", cmd] : ["-lc", cmd], { stdio: ["ignore", "pipe", "pipe"] }).toString().trim();
let mkfs;
function pack(id, first, tar, img) {
  mkfs ??= bash(`bash '${lx(root)}image/mkfs/build-mkfs.sh' '${lx(out)}tools'`).split("\n").pop();
  // zstd: the only compression this kernel reads. 128 KiB clusters + fragments: unkernel's own choice for its images.
  // --sort=tar: data in the tar's order; --nofrag-first: the boot set keeps its tails with it; --MZ-front: every inode
  // and directory before the data, in as many blocks as mkfs says it needs when 1 is not enough (unkernel's two passes).
  const run = (front) => bash(`'${mkfs}' --quiet --tar=f -zzstd,level=15 -C131072 -Efragments --sort=tar --nofrag-first=${first} --MZ --MZ-front=${front} -L kwroot '${lx(img)}' '${lx(tar)}'`);
  // mkfs's messages can name files the guest made: printable() before they reach the terminal
  const failed = (e) => new Error(`${id}: mkfs.erofs failed: ` + printable(String(e.stderr).slice(-600)));
  rmSync(img, { force: true });
  try { run(1); }
  catch (e) {
    const need = /the metazone needs (\d+) blocks/.exec(String(e.stderr));
    if (!need) throw failed(e);
    rmSync(img, { force: true });
    try { run(need[1]); } catch (e2) { throw failed(e2); }
  }
}

// ---- 4. how far does a boot read? ----
async function measure(id, image, img) {
  const fd = openSync(img, "r+"), size = statSync(img).size;
  try {
    const reads = [];
    const disk = {
      size, readOnly: true, flags: F_RO,
      read(off, views) { let at = off; for (const v of views) { readSync(fd, v, 0, v.length, at); at += v.length; } reads.push([off, at - off]); },
      write() { throw new Error("the image is read-only"); },
    };
    const vm = await createKernel({ distro: disk, memoryMiB: 512, log: sdkLog });
    let seen = "", bootRead = 0;
    try {
      const pty = await vm.spawn(undefined, undefined, { cols: 100, rows: 30 });
      const dec = new TextDecoder();
      pty.output.pipeTo(new WritableStream({ write: (b) => { seen += dec.decode(b, { stream: true }); } })).catch(() => {});
      const prompt = () => /[⇒$#]\s*$/.test(seen.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, ""));
      for (const end = Date.now() + 120000; Date.now() < end && !prompt(); ) await sleep(20);
      if (!prompt()) throw new Error(`${id}: no prompt within 120 s; the console showed:\n${printable(seen.slice(-600))}`);
      bootRead = reads.reduce((n, r) => n + r[1], 0);      // up to the prompt
      const pg = await vm.exec("bash", ["-c", PAGE]);      // and what the page runs until "Ready": the prefetch covers it
      if (pg.exitCode !== 0) throw new Error(`${id}: the page's first steps failed: ${printable(pg.stdout + pg.stderr)}`);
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
    if (start.some((b) => b)) throw new Error(`${id}: the first 1024 bytes are not free for the header`);
    const head = distroHeader({ size, prefetch, name: id, id: image });
    writeSync(fd, head, 0, head.length, 0);
    readSync(fd, start, 0, 128, 0);
    if (readHeader(start)?.id !== image) throw new Error(`${id}: the header did not read back`);
    return { size, prefetch, bootRead };
  } finally {
    closeSync(fd);
  }
}

const day = new Date().toISOString().slice(0, 10).replaceAll("-", "");
async function build(id) {
  const d = RECIPES[id], image = `${id}-${day}`;
  const img = out + id + ".erofs", part = img + ".part", json = out + id + ".json", dir = out + "stage/" + id + "/";
  for (const f of [img, part, json]) rmSync(f, { force: true });
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  log(`${id}: ${image}, built in unkernel's ${d.builder} (${BUILDERS[d.builder].image})`);
  if (d.source) await fetchPinned(d.source.url, d.source.sha256, dl + d.source.file);
  const { first, packages } = await stage(id, d, image, dir);
  const tar = stagedTar(id, dir);
  log(`${id}: ${id}.tar ${mib(statSync(tar).size)} MiB, ${first} boot files with data first, ${packages.split("\n").length - 1} packages; packing`);
  pack(id, first, tar, part);
  const m = await measure(id, image, part);
  rmSync(dir, { recursive: true });
  renameSync(part, img);
  writeFileSync(json, JSON.stringify({ id, image, ...m, built: new Date().toISOString() }, null, 2) + "\n");
  mkdirSync(root + "image/packages", { recursive: true });
  writeFileSync(root + `image/packages/${id}.txt`, packages);
  log(`out/${id}.erofs ${mib(m.size)} MiB, a boot reads ${mib(m.bootRead)} MiB, prefetch ${mib(m.prefetch)} MiB`);
}
// an error's message can hold the guest's text (Node would print it raw)
for (const id of ids) await build(id).catch((e) => { console.error(printable(String(e?.stack ?? e))); process.exit(1); });
process.exit(0);      // the kernel's worker threads keep Node alive otherwise
