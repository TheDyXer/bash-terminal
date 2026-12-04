# bash.colombus.fun

Write bash scripts and run them in a real Linux terminal, in the browser. A real Linux and the real bash run inside the
tab on [unkernel](https://github.com/pithings/unkernel) (the Linux kernel as WebAssembly): Debian (the default),
Ubuntu, Fedora, Arch Linux ARM or Alpine, as the visitor picks in the band. A switch starts the other Linux with the
project's text files in it. The page shows the folder
`~/project` of that Linux as a file tree, an editor for its files, a Run key and a terminal
([xterm.js](https://github.com/xtermjs/xterm.js)). The text files of `~/project` (up to 1 MB each, 5 MB in all) are
kept in the browser, so they are back after a reload; everything else in the Linux lives as long as the tab. Two looks:
the distro's colours (what a visitor gets first) and Tiles (Settings). Sister site of
[cc.colombus.fun](https://cc.colombus.fun/) (C and C++), from which the build and the offline cache come.

Live: https://bash.colombus.fun/ · Source: https://github.com/TheDyXer/bash-terminal

## Work on it

```
npm install --ignore-scripts
npm run images           # out/ID.erofs of every distro in src/distros.js, built by image/build.mjs in an unkernel guest: all five in about 10 minutes; needs the internet, and on Windows WSL with Ubuntu
npm run test:distros     # the go/no-go of each image (needs the internet); a pass notes in out/ID.json what a first start fetches and the image's SHA-256, a failed run takes the pass away
npm run build            # dist/site, with every distro's image (only images that passed the go/no-go)
npm test                 # Node: the guest side and every example on the real image, and the relay's limits
npm run test:debug       # Node: the debugger on every image in out/, each fixture and example against plain bash
npm run test:browser     # headless Chrome on the built site; BASH_URL=https://bash.colombus.fun/ for the live one
node tools/serve.mjs     # http://127.0.0.1:8790/ with the relay on /wisp/
```

After an image is rebuilt, the order is `npm run images`, then `npm run test:distros` (it writes the record the site
build needs), then `node build.mjs`. **When unkernel is updated, run `npm run images` and `npm run test:distros` before
anything else.**

## What is where

| File | What |
| --- | --- |
| `src/shell.js` | What the page asks of the Linux: list, read and write `~/project`, `bash -n`, the terminal's shell, Run |
| `src/project.js` | The rules of the folder, pure functions: which files are kept, what changed since the last look |
| `src/store.js` | The browser's copy of `~/project` (IndexedDB; in memory when the browser keeps nothing) |
| `src/tree.js` | The file tree: `~/project` as the last look saw it, by mouse and by keyboard |
| `src/app.js` | The page: the look at `~/project` every two seconds, editor, file tabs, Run and Stop, the terminal, the files drawer on phones |
| `src/look.js` | The look (B, or A "Tiles" from Settings) and whether the screen is a phone's, before the page is drawn |
| `src/theme.css`, `src/style.css` | The colours and fonts of both looks; the arrangement of both looks and of phones |
| `src/fonts.css`, `src/fonts-a.css`, `src/fonts/` | The site's own fonts and their licences; A's are fetched only when A is chosen |
| `src/distros.js` | The distros offered, which one starts (`bash.distro`), and what the chip and the status line say about it |
| `src/vm.js` | Boots the kernel in a worker on the chosen distro's image, with the relay as its network |
| `src/debug-cmd.sh`, `src/debug-hook.sh` | The Linux side of the debugger: the `debug` command, and the DEBUG trap bash loads through `BASH_ENV` |
| `src/debugger.js` | The page's channel to them: the events of a session, the replies, reading a stop's variables, Stop |
| `src/dump.js`, `src/steps.js` | The debugger's rules, pure functions: reading `declare -p`, which stop to show, look-back, breakpoints |
| `src/debug-page.js`, `src/inspect.js` | The debugger in the page: Debug and the step keys, the gutter's breakpoints, the panel |
| `src/examples.js` | The Examples list; `tests/shell.test.mjs` runs each one |
| `src/sw.js` | Keeps the downloads (each distro's image in 256 KiB chunks), so a second visit works offline |
| `proxy/server.mjs` | The terminal's internet: a Wisp relay (wisp-js) and its limits. Read its first lines before changing it |
| `build.mjs` | `dist/site`, with versions in the paths of everything that may be cached for good |
| `image/build.mjs` | The disk images (`npm run images`): each distro's recipe in `image/recipes.mjs`, run inside an unkernel guest |

## The images

How an image is made, in short: a stock unkernel guest is the sandbox. Inside it, `image/build.mjs` unpacks the
distro's ARM64 base (unkernel's own image for Debian and Alpine), installs with the distro's own package manager in a
`chroot`, adds the few files unkernel needs (unkernel's own images have them already), and writes a tar with the
files a start reads first at its front. `mkfs.erofs` (in WSL on Windows) packs the tar into an image. One counted
boot of the image writes unkernel's header, which says how much of the image's front a start needs, so a visitor's
first start fetches only that front.

In more detail: `image/build.mjs` makes `out/ID.erofs` from unkernel's own image (Debian 13 plus the package `tree`;
Alpine 3.24 plus `bash`, `tree` and `curl`) or from the distro's own base plus unkernel's files (Ubuntu 26.04 LTS's
`ubuntu-base`, plus `sudo`, `tree`, `curl`, `ca-certificates`, `procps` and `less`; Fedora 45's container base, plus
`sudo`, `tree`, `procps-ng`, `less`, `which`, `ncurses`, `diffutils`, `hostname` and `util-linux`; Arch Linux ARM's
tarball brought up to the build day by `pacman -Syu`, plus `sudo`, `tree`, `curl`, `less`, `which` and `inetutils`):
the distro's package manager installs into the tree inside an unkernel guest, so nothing it downloads runs on the
build machine. On Windows the guest's folders have no `O_NOFOLLOW`: the build relies on the
building user being unable to make symbolic links (Windows' default), so do not build with Developer Mode on or as an
administrator. Every download is pinned by its SHA-256 in `image/recipes.mjs`, but the packages are not: they come
from the distro's archive on the build day, checked by its signing keys (which come with the pinned base), so a
rebuild is not byte-for-byte the same image. `image/packages/ID.txt` lists the packages and versions of the image
built last, which is the one published. `image/rootfs/` (unkernel's files, laid into the images) is GPL-2.0-or-later,
text in `image/rootfs/LICENSE`; `image/mkfs/` (unkernel's patch to mkfs.erofs and the script that builds it) is
GPL-2.0-or-later, text in `image/mkfs/LICENSE`. Everything else in the repository is MIT (`LICENSE`).

Arch's and Fedora's images age with their mirrors: rebuild them about every three months and before a release. A
build deletes a download that no longer matches its pin, so keep a copy of the pinned Arch tarball outside `out/dl/`.

### The go/no-go of each image

`npm run test:distros` boots each image at 512 MiB and passes it only when it reaches the prompt within 60 s, fetches
at most 12 MiB up to "ready" (or the whole image when it is 16 MiB or less), runs every example, gets 200 from
`curl https://example.com/` through the relay, and runs the distro's install line from `src/distros.js` through the
relay within 240 s. A distro that fails is taken out of `DISTROS`, and its reason goes under "Not offered". The last
run of all five (2026-12-04, this repository's relay on the build PC):

| | Debian | Ubuntu | Fedora | Arch Linux ARM | Alpine |
| --- | --- | --- | --- | --- | --- |
| image | 74.4 MiB | 35.7 MiB | 61.7 MiB | 146.0 MiB | 6.9 MiB |
| download up to "ready" | 6.3 MiB | 10.3 MiB | 7.4 MiB | 8.0 MiB | 7.1 MiB |
| install line, through the relay | 4.6 s | 51.3 s | 87.6 s | 15.2 s | 1.2 s |
| result | pass | pass | pass | pass | pass |

### Not offered

None: all five passed.

### Before a pin changes: the signature

A new pin in `image/recipes.mjs` is taken only from a checksum file whose signature was checked by hand (on Linux, or
WSL Ubuntu), with the key named here by its full fingerprint. Before using a keyring, compare its key by itself:
`gpg --show-keys --with-fingerprint KEYRING` must list the fingerprint named here (gpg prints it in groups of four).
Then `gpgv` must say `Good signature` from that key, with no note that the key or the signature has expired or was
revoked.

**Ubuntu** (`ubuntu-base`): the release's `SHA256SUMS`, signed by "Ubuntu CD Image Automatic Signing Key (2012)
<cdimage@ubuntu.com>", fingerprint `843938DF228D22F7B3742BC0D94AA3F0EFE21092`, from Ubuntu's own
`ubuntu-archive-keyring.gpg` (package `ubuntu-keyring`, on Ubuntu and in Debian's archive). Elsewhere, fetch the one key
by its fingerprint into a keyring of its own and use that file instead:
`gpg --homedir "$(mktemp -d)" --keyserver hkps://keyserver.ubuntu.com --recv-keys 843938DF228D22F7B3742BC0D94AA3F0EFE21092`,
then `gpg --homedir THAT_DIR --export 843938DF228D22F7B3742BC0D94AA3F0EFE21092 > ubuntu-cdimage.gpg`.

```
U=https://cdimage.ubuntu.com/ubuntu-base/releases/26.04/release
curl -fsSLO $U/SHA256SUMS && curl -fsSLO $U/SHA256SUMS.gpg
gpg --show-keys --with-fingerprint /usr/share/keyrings/ubuntu-archive-keyring.gpg
gpgv --keyring /usr/share/keyrings/ubuntu-archive-keyring.gpg SHA256SUMS.gpg SHA256SUMS
grep ubuntu-base-26.04.1-base-arm64.tar.gz SHA256SUMS
```

`gpgv` must say `using RSA key 843938DF228D22F7B3742BC0D94AA3F0EFE21092` and `Good signature`; `grep` prints the hash,
then ` *` and the file name (the `*` marks a binary file): that hash is the pin.

**Fedora** (the container base): the release's `CHECKSUM` (a clear-signed file), signed by "Fedora (45)
<fedora-45-primary@fedoraproject.org>", fingerprint `4F50A6114CD5C6976A7F1179655A4B02F577861E` (rsa4096, 2025-07-29;
fedoraproject.org/security lists it), from Fedora's key file `https://fedoraproject.org/fedora.gpg`:

```
curl -fsSL https://fedoraproject.org/fedora.gpg | gpg --dearmor > fedora.gpg
gpg --show-keys --with-fingerprint fedora.gpg
U=https://dl.fedoraproject.org/pub/fedora/linux/releases/45/Container/aarch64/images
curl -fsSLO $U/Fedora-Container-45-1.4-aarch64-CHECKSUM
gpgv --keyring ./fedora.gpg Fedora-Container-45-1.4-aarch64-CHECKSUM
grep Fedora-Container-Base-Generic-45-1.4.aarch64.oci.tar.xz Fedora-Container-45-1.4-aarch64-CHECKSUM
```

`fedora.gpg` holds several of Fedora's keys: `gpgv` must say `using RSA key 4F50A6114CD5C6976A7F1179655A4B02F577861E`
and `Good signature`; the `SHA256 (...) =` hash `grep` prints is the pin. The fingerprint page and the key file are on
the same host, so check the key once from elsewhere too: on a Fedora system it is
`/usr/share/pki/rpm-gpg/RPM-GPG-KEY-fedora-45-primary` (package `fedora-gpg-keys`); or fetch it by its fingerprint from
a keyserver and use that file as the keyring for the same `gpgv` line:

```
K=4F50A6114CD5C6976A7F1179655A4B02F577861E
G=$(mktemp -d)
gpg --homedir $G --keyserver hkps://keyserver.ubuntu.com --recv-keys $K
gpg --homedir $G --export $K > fedora-45.gpg
gpg --show-keys --with-fingerprint fedora-45.gpg
gpgv --keyring ./fedora-45.gpg Fedora-Container-45-1.4-aarch64-CHECKSUM
```

**Arch Linux ARM** (`ArchLinuxARM-aarch64-latest.tar.gz`, 829 MB): a detached signature of the tarball itself, by "Arch
Linux ARM Build System <builder@archlinuxarm.org>", fingerprint `68B3537F39A313B3E574D06777193F152BDBE6A6` (rsa4096,
2014-01-18; archlinuxarm.org/about/package-signing lists it), fetched by its fingerprint from `keyserver.ubuntu.com`.
The address redirects to a mirror that can be slow: fetch the tarball by hand from a fast one into `out/dl/` (the build
then only checks its hash), e.g. `curl -fLo out/dl/ArchLinuxARM-aarch64-latest.tar.gz
http://dk.mirror.archlinuxarm.org/os/ArchLinuxARM-aarch64-latest.tar.gz`. "latest" is replaced now and then: the build
then stops at the hash until it is pinned again. In `out/dl/`:

```
K=68B3537F39A313B3E574D06777193F152BDBE6A6
G=$(mktemp -d)
gpg --homedir $G --keyserver hkps://keyserver.ubuntu.com --recv-keys $K
gpg --homedir $G --export $K > archlinuxarm.gpg
gpg --show-keys --with-fingerprint archlinuxarm.gpg
curl -fsSLO http://os.archlinuxarm.org/os/ArchLinuxARM-aarch64-latest.tar.gz.sig
gpgv --keyring ./archlinuxarm.gpg ArchLinuxARM-aarch64-latest.tar.gz.sig ArchLinuxARM-aarch64-latest.tar.gz
sha256sum ArchLinuxARM-aarch64-latest.tar.gz
```

`gpgv` must say `using RSA key 68B3537F39A313B3E574D06777193F152BDBE6A6` and `Good signature`; the hash `sha256sum`
prints is the pin. The key `pacman-key --init` makes at build time would be the same for every visitor, so the build
removes its private half: `/etc/pacman.d/gnupg` keeps the public keyring (`pubring.gpg`, Arch Linux ARM's keys and
their local signatures), the trust database (`trustdb.gpg`, `tofu.db`), `gpg.conf`, `gpg-agent.conf` and gpg's empty
`secring.gpg`, and no private key. pacman still checks every package against those keys. What it cannot do is sign a
key: `pacman-key --populate` and `--lsign-key`, and so a keyring package's update, stop at `There is no secret key
available to sign with` and import no new key. In a visitor's tab this puts it right (a new key, for that tab alone):
`sudo pacman-key --init && sudo pacman-key --populate archlinuxarm`.

## How Run works

What is typed is written into `~/project` as it is typed (and kept in the browser), and every two seconds the page
looks at the folder and takes over what the terminal changed. Run writes what is not written yet and types
`bash NAME` into the visitor's own shell, after checking in `/proc/PID/stat` that the shell has the terminal (no
program is in the foreground). `bash -n` marks the line bash cannot read.

## How Debug works

Debug saves like Run and types `debug NAME` into the terminal. `debug` (written into the Linux by the page each time a
Linux starts: the first and after every switch of distro) runs the script with bash and `BASH_ENV` pointing at a hook
that sets a DEBUG trap. Before each command the trap decides whether to stop; at a stop it writes the variables into a
file and one line into a named pipe, and waits. A process of the page reads those lines and writes the answer (step,
next line, step out, continue with the breakpoints, or let go) into a pipe of the stopped process. Everything that
comes from the script (names, values, commands, paths) reaches the page as text, and a file opens in the editor only
through `okPath`. The real bash runs the script, so the output, the exit code and the files are the ones Run gives;
`tests/debugger.test.mjs` compares them for every fixture. Help lists where a script can tell the difference.

## The relay

A browser cannot open TCP connections, so the Linux sends them over one WebSocket to `/wisp/`. The relay runs on the
site's server and is open to every visitor, so it only connects to names (never to an address typed as numbers), never
to private, local or loopback addresses or to the server's own public address, only to ports 80 and 443, with limits
on tabs, connections, new connections per second and bytes per second, and it switches itself off for a while after a
flood of refused connections. Each limit has a test in `tests/proxy.test.mjs`. Without the relay the site works and the
Linux has no internet.

## Not built (on purpose, so far)

Nano, man pages and shellcheck in the images (today: each distro's install line in Help), a disk that survives a
reload (only the text files of `~/project` do), installed programs that survive a reload or a switch, more distros,
autocomplete, a formatter (shfmt), colours for here-documents, a project per browser tab (a second tab's changes are
not kept).
