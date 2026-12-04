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
