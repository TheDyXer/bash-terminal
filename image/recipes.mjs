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
    unpack: "tar -xpf /dl/ubuntu-base-26.04.1-base-arm64.tar.gz -C $R",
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
      echo '${SHRC}' >> $R/etc/bash.bashrc`,
    packages: "chroot $R dpkg-query -W",
    kw: true,
  },
  // Fedora's own container base (its OCI archive's largest blob is the root's one layer), plus sudo, tree, ps, less,
  // which and ncurses (clear and tput), and unkernel's files (kw: true). The base has no uid 1000 (useradd fails if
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
      layer=$(ls -S /tmp/oci/blobs/sha256/* | sed -n 1p); tar -xpf "$layer" --xattrs --xattrs-include='*' -C $R; rm -rf /tmp/oci`,
    install: `chroot $R getent passwd 1000 || echo "no uid 1000 in the base"
      chroot $R dnf -y -q install --setopt=install_weak_deps=False sudo tree procps-ng less which ncurses 2>&1 | tail -3
      chroot $R rpm -q sudo tree procps-ng less which ncurses
      chroot $R dnf clean all >/dev/null
      chroot $R useradd -m -u 1000 -U -G wheel,users -s /bin/bash user
      echo '${SHRC}' >> $R/etc/bashrc`,
    // keys (gpg-pubkey) are not packages, and no epoch: the list's check wants a version that starts with a digit
    packages: "chroot $R rpm -qa --qf '%{NAME}-%{VERSION}-%{RELEASE}.%{ARCH}\\n' | grep -v '^gpg-pubkey-' | sort",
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
      echo '${SHRC}' >> $R/etc/bash/bashrc`,
    packages: "apk --root $R --no-cache --no-network info -v | sort",      // without them, apk keeps its 0.5 MB index in the image
    kw: false,
  },
};
