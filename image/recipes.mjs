// How each distro's image is made: image/build.mjs runs these in a stock unkernel guest (the builder), never on the
// build PC. Shell strings run as root with `bash -eo pipefail -c` in that guest; R=/build/root is the new image's
// tree. `source` is the distro's official tarball (fetched to out/dl/<file>, its SHA-256 checked against the pin
// here); null: the builder's own tree. `packages` prints the image's package list (written to image/packages/ID.txt).
// When a pin changes, check the new file's signature first (README).

// The builders: unkernel's own images for the installed unkernel version (fetchDistro), pinned here too, so an
// image that changes under the same version stops the build.
export const BUILDERS = {
  debian: { image: "debian-13.7-d52108f96c62d403", sha256: "3287d779063081d036e1e616ef0b41c601736ad46ad778ad048644a26eaa7450" },
  alpine: { image: "alpine-3.24.4-aa1e8647561e5a49", sha256: "2826402c876e22d1ac0fa07d9324eb66273234aaaf8e81b8b8521db517e3c395" },
};

const SHRC = "[ -r /usr/lib/kw/shrc ] && . /usr/lib/kw/shrc";
// the shrc line appended to a system bashrc: after a last line without its newline it would vanish into that line,
// and a missing file would be made anew, holding that line alone
const shrcTo = (f) => `[ -f ${f} ] && [ -z "$(tail -c1 ${f})" ] || { echo "${f} is missing or does not end in a newline"; exit 1; }
      echo '${SHRC}' >> ${f}`;

export const RECIPES = {
  // unkernel's Debian (its kw init, the user, sudo, apt's baked lists and cache), plus tree
  debian: {
    builder: "debian",
    source: null,
    unpack: "cp -a /run/kw-lower/kw/distro/. $R/",
    install: `chroot $R apt-get install -y -q tree 2>&1 | tail -1
      chroot $R dpkg -s tree | grep 'Status: install ok installed'
      rm -f $R/var/cache/apt/archives/*.deb`,
    packages: "chroot $R dpkg-query -W",
    kw: false,
  },
  // Ubuntu's own base tarball (it has no account of uid 1000: useradd fails if a new one takes it), plus sudo, tree,
  // curl, ps and less, and unkernel's files (kw: true). image/rootfs/ubuntu
  // goes in first, so that apt-get update already keeps its lists small (90kw). The image carries no lists: a visitor
  // runs `apt update` first (Ubuntu's install line in src/distros.js).
  ubuntu: {
    builder: "debian",
    source: {
      url: "https://cdimage.ubuntu.com/ubuntu-base/releases/26.04/release/ubuntu-base-26.04.1-base-arm64.tar.gz",
      sha256: "5a1906794ced63a71a8119c3f211ef5f0bbe0a243001b4bbd41fdf80c5b219fd",
      file: "ubuntu-base-26.04.1-base-arm64.tar.gz",
    },
    unpack: "tar -xpf /dl/ubuntu-base-26.04.1-base-arm64.tar.gz --numeric-owner -C $R",
    install: `tar -C /rootfs/ubuntu -cf - --owner=0 --group=0 . | tar -C $R -xf - --keep-directory-symlink --no-overwrite-dir
      chroot $R apt-get update -q 2>&1 | tail -2
      DEBIAN_FRONTEND=noninteractive chroot $R apt-get install -y -q --no-install-recommends sudo tree curl ca-certificates procps less 2>&1 | tail -3
      chroot $R apt-get clean; rm -rf $R/var/lib/apt/lists/* $R/var/log/apt/*
      # the user's ~/.bashrc would set Ubuntu's prompt over kw-prompt.sh's: its two PS1 lines become no-ops, and a
      # change upstream fails the build
      b=$R/etc/skel/.bashrc; ps1="^    PS1='\\\${debian_chroot"
      [ "$(grep -c "$ps1" $b || true)" = 2 ] || { echo "$b: expected two lines $ps1"; exit 1; }
      sed -i "s|$ps1.*|    :  # the prompt is /etc/profile.d/kw-prompt.sh's|" $b
      [ "$(grep -c "^    :  # the prompt is" $b)" = 2 ]
      chroot $R useradd -m -u 1000 -U -G sudo,users -s /bin/bash user
      ${shrcTo("$R/etc/bash.bashrc")}`,
    packages: "chroot $R dpkg-query -W",
    kw: true,
  },
  // Fedora's own container base (its OCI archive's largest blob is the root's one layer), plus sudo, tree, ps, less,
  // which, ncurses (clear and tput), diff, hostname and su, and unkernel's files (kw: true). The base has no uid 1000 (useradd fails if
  // one appears). Its /etc/bashrc sets PS1 only while it is bash's default (a nested bash), and the shrc line after
  // it sets kw-prompt.sh's again: login and nested shells both show "~/project ⇒". dnf needs more than 256 MiB.
  fedora: {
    builder: "debian",
    source: {
      url: "https://dl.fedoraproject.org/pub/fedora/linux/releases/45/Container/aarch64/images/Fedora-Container-Base-Generic-45-1.4.aarch64.oci.tar.xz",
      sha256: "bc6c3b3e132e3ed5eff398112d16fcdca13dc8abd63550f8aad40e882b9617b6",
      file: "Fedora-Container-Base-Generic-45-1.4.aarch64.oci.tar.xz",
    },
    unpack: `mkdir -p /tmp/oci; tar -xJf /dl/Fedora-Container-Base-Generic-45-1.4.aarch64.oci.tar.xz -C /tmp/oci
      layer=$(ls -S /tmp/oci/blobs/sha256/* | sed -n 1p); tar -xpf "$layer" --numeric-owner --xattrs --xattrs-include='*' -C $R; rm -rf /tmp/oci`,
    install: `chroot $R getent passwd 1000 || echo "no uid 1000 in the base"
      chroot $R dnf -y -q install --setopt=install_weak_deps=False sudo tree procps-ng less which ncurses diffutils hostname util-linux 2>&1 | tail -3
      chroot $R rpm -q sudo tree procps-ng less which ncurses diffutils hostname util-linux
      chroot $R dnf clean all >/dev/null
      # root's "!unprovisioned" is locked already; a plain "!" is what the build's account check takes
      chroot $R usermod -p '!' root
      chroot $R useradd -m -u 1000 -U -G wheel,users -s /bin/bash user
      ${shrcTo("$R/etc/bashrc")}`,
    // keys (gpg-pubkey-<key id, 8 hex, or since rpm 6 the fingerprint, 40 hex>-<8 hex>, no arch) are not packages, and
    // no epoch: the list's check wants a version that starts with a digit
    packages: "chroot $R rpm -qa --qf '%{NAME}-%{VERSION}-%{RELEASE}.%{ARCH}\\n' | grep -Ev '^gpg-pubkey-[0-9a-f]{8}([0-9a-f]{32})?-[0-9a-f]{8}\\.\\(none\\)$' | sort",
    kw: true,
  },
  // Arch Linux ARM's own tarball (without its kernel, firmware and boot files: unkernel brings its own), brought up to
  // the build day by pacman -Syu, plus sudo, tree, curl, less, which and hostname (inetutils), and unkernel's files (kw: true). Slim as Arch's
  // own Docker image is (NoExtract for docs, man pages and translations). The image carries no sync databases: a
  // visitor runs `pacman -Sy` first (Arch's install line in src/distros.js).
  arch: {
    builder: "debian",
    source: {
      url: "http://os.archlinuxarm.org/os/ArchLinuxARM-aarch64-latest.tar.gz",
      sha256: "42a4eeaa038994ffd31fa173256ef2f0ef511358eeb41b9ea1f8626391b9b319",
      file: "ArchLinuxARM-aarch64-latest.tar.gz",
    },
    unpack: "tar -xpf /dl/ArchLinuxARM-aarch64-latest.tar.gz --numeric-owner -C $R --exclude=./boot --exclude=./usr/lib/firmware --exclude=./usr/lib/modules",
    install: `chroot $R pacman-key --init 2>&1 | tail -3; chroot $R pacman-key --populate archlinuxarm 2>&1 | tail -3
      for p in $(chroot $R pacman -Qq | grep -E '^(linux-aarch64|linux-firmware.*)$'); do chroot $R pacman -Rdd --noconfirm --dbonly $p | tail -1; done
      c=$R/etc/pacman.conf
      [ "$(grep -c '^\\[options\\]' $c)" = 1 ] && [ "$(grep -cE '^(DisableSandbox|NoExtract)' $c || true)" = 0 ] || { echo "$c: expected one [options] and no DisableSandbox or NoExtract"; exit 1; }
      # pacman sandboxes its downloads with Landlock, which unkernel's kernel lacks (visitors' pacman too): off
      sed -i '/^\\[options\\]/a DisableSandbox' $c
      sed -i '/^\\[options\\]/a NoExtract = usr/share/doc/* usr/share/man/* usr/share/info/* usr/share/help/* usr/share/gtk-doc/* usr/share/locale/* !usr/share/locale/locale.alias' $c
      [ "$(grep -cx DisableSandbox $c)" = 1 ] && [ "$(grep -c '^NoExtract' $c)" = 1 ] || { echo "$c: DisableSandbox or NoExtract not set once"; exit 1; }
      # the build's chroot is no mount point, so pacman cannot measure its free space: off for the build only
      sed -i 's/^CheckSpace/#CheckSpace/' $c
      chroot $R pacman -Syu --noconfirm --needed sudo tree curl less which inetutils 2>&1 | tail -4
      sed -i 's/^#CheckSpace/CheckSpace/' $c
      chroot $R pacman -Q sudo tree curl less which inetutils
      # no kernel came back with the upgrade (a renamed kernel package escapes the loop above); linux-api-headers is
      # the C library's headers, no kernel
      # (a grep that finds nothing is no failure; a pacman -Qq or find that fails is)
      k=$(chroot $R pacman -Qq | { grep -E '^linux' || true; } | { grep -vx linux-api-headers || true; }); [ -z "$k" ] || { echo "kernel packages in the image: $k"; exit 1; }
      k=$(for d in $R/boot $R/usr/lib/modules; do [ ! -e $d ] || find $d -mindepth 1 || exit 1; done | sed -n 1,5p); [ -z "$k" ] || { echo "files under /boot or /usr/lib/modules: $k"; exit 1; }
      grep -E '^(DisableSandbox|NoExtract|CheckSpace)' $c
      rm -rf $R/usr/share/doc/* $R/usr/share/man/* $R/usr/share/info/* $R/usr/share/help/* $R/usr/share/gtk-doc/*
      find $R/usr/share/locale -mindepth 1 -maxdepth 1 ! -name locale.alias -exec rm -rf {} +
      rm -rf $R/var/cache/pacman/pkg/* $R/var/lib/pacman/sync/*
      # the keyring's private key is the same in every copy of the image: gone (as Arch's container image once did);
      # the public keys and their trust stay, so pacman still checks packages
      chroot $R gpgconf --homedir /etc/pacman.d/gnupg --kill all
      rm -rf $R/etc/pacman.d/gnupg/openpgp-revocs.d $R/etc/pacman.d/gnupg/private-keys-v1.d $R/etc/pacman.d/gnupg/pubring.gpg~ $R/etc/pacman.d/gnupg/S.*
      k=$(find $R/etc/pacman.d/gnupg \\( -name private-keys-v1.d -o -name openpgp-revocs.d -o -name 'S.*' \\)); [ -z "$k" ] || { echo "the keyring keeps a private key or an agent: $k"; exit 1; }
      # the base's own account of uid 1000 (alarm, password alarm) makes room for the user; any other fails the build
      u=$(chroot $R getent passwd 1000 | cut -d: -f1 || true); echo "uid 1000 in the base: \${u:-none}"
      case "$u" in "") ;; alarm) chroot $R userdel -r alarm ;; *) echo "uid 1000 is $u, not alarm"; exit 1 ;; esac
      # root's password is root in the base, and the image is public: not even its hash stays (passwd -l keeps it
      # behind a "!"); the build's account check wants no password anywhere
      chroot $R usermod -p '!' root
      # the user's ~/.bashrc is read after /etc/bash.bashrc (and its shrc line) and would set Arch's prompt over
      # kw-prompt.sh's: its one PS1 line becomes a no-op, and a change upstream fails the build
      b=$R/etc/skel/.bashrc
      [ "$(grep -c PS1 $b || true)" = 1 ] || { echo "$b: expected one line with PS1"; exit 1; }
      sed -i "s|^PS1=.*|:  # the prompt is /etc/profile.d/kw-prompt.sh's|" $b
      [ "$(grep -c PS1 $b || true)" = 0 ] || { echo "$b: its PS1 line is not at the start of a line"; exit 1; }
      [ "$(grep -c '^:  # the prompt is' $b)" = 1 ]
      chroot $R useradd -m -u 1000 -U -G wheel,users -s /bin/bash user
      # after /etc/bash.bashrc's own PS1 line (Arch's prompt in a nested bash)
      ${shrcTo("$R/etc/bash.bashrc")}`,
    packages: "chroot $R pacman -Q",
    kw: true,
  },
  // unkernel's Alpine (its kw init, the user, and sudo as Alpine's doas-sudo-shim with doas for the user), plus bash,
  // tree and curl; the user's shell becomes bash, and bash loads unkernel's shrc as ash does
  alpine: {
    builder: "alpine",
    source: null,
    unpack: "cp -a /run/kw-lower/kw/distro/. $R/",
    install: `apk --root $R --no-cache add bash tree curl 2>&1 | tail -2
      apk --root $R info -e bash tree curl doas-sudo-shim
      sed -i 's#^\\(user:.*:\\)/bin/sh$#\\1/bin/bash#' $R/etc/passwd
      grep -q '^user:.*:/bin/bash$' $R/etc/passwd
      ${shrcTo("$R/etc/bash/bashrc")}`,
    packages: "apk --root $R --no-cache --no-network info -v | sort",      // without them, apk keeps its 0.5 MB index in the image
    kw: false,
  },
};
