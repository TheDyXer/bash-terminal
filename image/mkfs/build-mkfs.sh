#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-2.0-or-later
# Adapted from unkernel's guest/tools/erofs-utils.sh (Copyright (C) 2026 Pooya Parsa <pooya@pi0.io>).
#
# Builds mkfs.erofs 1.9.4 with zstd and unkernel's layout patch, with plain gcc and no system libraries.
# Why: unkernel's kernel reads only zstd-compressed erofs (lz4 fails with ENOMEM, deflate is off), and
# no packaged mkfs.erofs here has zstd (Alpine 3.24 and edge, Ubuntu 24.04).
#   bash image/mkfs/build-mkfs.sh OUTDIR     # in WSL or on Linux; prints OUTDIR/mkfs.erofs
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dest="${1:?usage: build-mkfs.sh OUTDIR}"
EROFS_UTILS_VERSION=1.9.4
EROFS_UTILS_URL="https://git.kernel.org/pub/scm/linux/kernel/git/xiang/erofs-utils.git/snapshot/erofs-utils-$EROFS_UTILS_VERSION.tar.gz"
EROFS_UTILS_SHA256=7d135aa2550326a5acf20f53c518aea5a8900015ce50700044e40f818c31dd80
LZ4_VERSION=1.10.0
LZ4_URL="https://github.com/lz4/lz4/releases/download/v$LZ4_VERSION/lz4-$LZ4_VERSION.tar.gz"
LZ4_SHA256=537512904744b35e232912055ccf8ec66d768639ff3abe5788d90d792ec5f48b
ZSTD_VERSION=1.5.7
ZSTD_URL="https://github.com/facebook/zstd/releases/download/v$ZSTD_VERSION/zstd-$ZSTD_VERSION.tar.gz"
ZSTD_SHA256=eb33e51f49a15e023950cd7825ca74a4a2b43db8354825ac24fc1b7ee09e6fa3

if [ -x "$dest/mkfs.erofs" ]; then echo "$dest/mkfs.erofs"; exit 0; fi
work="$(mktemp -d)"            # on the Linux side: compiling on /mnt/x is slow
trap 'rm -rf "$work"' EXIT
src="$work/src" obj="$work/obj"
mkdir -p "$src" "$obj" "$dest"
fetch() {   # URL SHA256: a download that does not match its pin stops the build
	local f="$dest/dl/${1##*/}"   # a copy put there by hand is used: WSL on the build PC cannot reach kernel.org
	[ -f "$f" ] || { mkdir -p "$dest/dl"; curl -fsSL "$1" -o "$f"; }
	echo "$2  $f" | sha256sum -c --quiet
	tar -xzf "$f" -C "$src"
}
fetch "$EROFS_UTILS_URL" "$EROFS_UTILS_SHA256"
fetch "$LZ4_URL" "$LZ4_SHA256"
fetch "$ZSTD_URL" "$ZSTD_SHA256"
e="$src/erofs-utils-$EROFS_UTILS_VERSION" l="$src/lz4-$LZ4_VERSION/lib" z="$src/zstd-$ZSTD_VERSION/lib"
for p in "$here"/*.patch; do patch -d "$e" -p1 --forward --batch --no-backup-if-mismatch -s < "$p"; done

# what configure would find on a Linux host with lz4 and zstd and nothing else optional
cat > "$obj/config.h" <<CFG
#define PACKAGE_VERSION "$EROFS_UTILS_VERSION"
#define LZ4_ENABLED 1
#define LZ4HC_ENABLED 1
#define HAVE_LIBZSTD 1
#define HAVE_ZSTD_GETFRAMECONTENTSIZE 1
#define EROFS_MT_ENABLED 1
#define HAVE_PTHREAD_H 1
#define HAVE_ENDIAN_H 1
#define HAVE_LINUX_FALLOC_H 1
#define HAVE_LINUX_FS_H 1
#define HAVE_LINUX_TYPES_H 1
#define HAVE_LINUX_XATTR_H 1
#define HAVE_SYS_IOCTL_H 1
#define HAVE_SYS_RANDOM_H 1
#define HAVE_SYS_RESOURCE_H 1
#define HAVE_SYS_SENDFILE_H 1
#define HAVE_SYS_STATFS_H 1
#define HAVE_SYS_SYSMACROS_H 1
#define HAVE_SYS_XATTR_H 1
#define HAVE_UNISTD_H 1
#define HAVE_STRUCT_STAT_ST_ATIM 1
#define HAVE_MEMRCHR 1
#define HAVE_COPY_FILE_RANGE 1
#define HAVE_FALLOCATE 1
#define HAVE_GETRANDOM 1
#define HAVE_GETRLIMIT 1
#define HAVE_GETTID 1
#define HAVE_LGETXATTR 1
#define HAVE_LLISTXATTR 1
#define HAVE_LSETXATTR 1
#define HAVE_PREAD64 1
#define HAVE_PWRITE64 1
#define HAVE_PWRITEV 1
#define HAVE_POSIX_FADVISE 1
#define HAVE_FSTATFS 1
#define HAVE_SENDFILE 1
#define HAVE_SYSCONF 1
#define HAVE_UTIMENSAT 1
CFG

cc=(gcc -O2 -g0 -D_GNU_SOURCE -D_FILE_OFFSET_BITS=64)
lib=(config io cache super inode xattr exclude namei data compress compressor zmap decompress
	compress_hints hashmap sha256 blobchunk dir fragments dedupe uuid_unparse uuid tar block_list
	rebuild diskbuf bitops dedupe_ext vmdk metabox global importer base64 kite_deflate
	compressor_deflate compressor_lz4 compressor_lz4hc compressor_libzstd xxhash workqueue gzran
	remotes/oci remotes/docker_config)
jobs=()
for f in "${lib[@]}"; do jobs+=("$e/lib/$f.c|-DHAVE_CONFIG_H -include $obj/config.h -I$obj -I$e/include -I$e/lib -I$l -I$z"); done
jobs+=("$e/mkfs/main.c|-DHAVE_CONFIG_H -include $obj/config.h -I$obj -I$e/include -I$e/lib")
for f in lz4 lz4hc; do jobs+=("$l/$f.c|"); done
for f in "$z"/common/*.c "$z"/compress/*.c "$z"/decompress/*.c; do
	jobs+=("$f|-DZSTD_DISABLE_ASM=1 -DZSTD_MULTITHREAD=0 -DZSTD_LEGACY_SUPPORT=0")
done
export src obj
printf '%s\n' "${cc[@]}" > "$obj/cc.args"
printf '%s\n' "${jobs[@]}" | xargs -P "$(nproc)" -I{} bash -c '
	mapfile -t cc < "$obj/cc.args"
	f=${1%%|*} flags=${1#*|}
	g=${f#"$src"/}
	o="$obj/$(echo "${g%.c}" | tr / _).o"
	"${cc[@]}" $flags -w -c -o "$o" "$f"' _ {}
"${cc[@]}" -s -o "$work/mkfs.erofs" "$obj"/*.o -lpthread
"$work/mkfs.erofs" --version >&2
cp "$work/mkfs.erofs" "$dest/mkfs.erofs"
echo "$dest/mkfs.erofs"
