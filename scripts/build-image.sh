#!/bin/sh
# Master the stage-2 desktop rootfs into a raw ext4 disk image. The initramfs
# (stage 1) stays small: it owns the X server, the splash and the greeter, and
# mounts this image at /sysroot before the session starts. Packages can be
# added by rebuilding the image (scripts/apps-rootfs.sh --build) without
# touching the boot stage.
#
#   scripts/build-image.sh [--rootfs DIR] [--out FILE] [--size SIZE]

set -eu

die() {
    echo "build-image: $*" >&2
    exit 1
}

usage() {
    sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'
    exit "${1:-0}"
}

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
ROOTFS="$ROOT/build/apps-rootfs"
OUT="$ROOT/dist/dominux.img"
SIZE=6G

while [ $# -gt 0 ]; do
    case $1 in
        --rootfs)
            [ $# -ge 2 ] || die "--rootfs needs a value"
            ROOTFS=$2
            shift 2
            ;;
        --out)
            [ $# -ge 2 ] || die "--out needs a value"
            OUT=$2
            shift 2
            ;;
        --size)
            [ $# -ge 2 ] || die "--size needs a value"
            SIZE=$2
            shift 2
            ;;
        -h|--help)
            usage 0
            ;;
        *)
            die "unknown argument: $1"
            ;;
    esac
done

MKFS=$(command -v mkfs.ext4 2>/dev/null || true)
[ -n "$MKFS" ] || MKFS=/sbin/mkfs.ext4
[ -x "$MKFS" ] || die "mkfs.ext4 not found (e2fsprogs)"
command -v truncate >/dev/null 2>&1 || die "truncate is required"

[ -d "$ROOTFS" ] || die "rootfs not found: $ROOTFS"
[ -x "$ROOTFS/bin/sh" ] || die "rootfs has no /bin/sh: $ROOTFS"
for tool in usr/bin/i3 usr/bin/feh usr/bin/xterm etc/pam.d/dominux; do
    [ -e "$ROOTFS/$tool" ] || die "rootfs is missing $tool; rebuild with scripts/apps-rootfs.sh --build and re-run session-stage"
done
[ -x "$ROOTFS/usr/bin/jsrex" ] || die "rootfs has no jsrex; run scripts/session-stage.sh --desktop first"

# Transient state must never leak into the image.
rm -rf "$ROOTFS/run" "$ROOTFS/var/run" "$ROOTFS/var/cache" "$ROOTFS/var/lib/apt/lists" \
    "$ROOTFS/var/log/dominux.log" "$ROOTFS/var/log/dominux.log.1"
mkdir -p "$ROOTFS/run" "$ROOTFS/tmp" "$ROOTFS/var/log" "$ROOTFS/dev" "$ROOTFS/proc" "$ROOTFS/sys"
chmod 1777 "$ROOTFS/tmp" "$ROOTFS/run"

mkdir -p "$(dirname "$OUT")"
rm -f "$OUT"
truncate -s "$SIZE" "$OUT"
"$MKFS" -q -F -L dominux -d "$ROOTFS" "$OUT" >/dev/null

USED=$(du -sh "$OUT" 2>/dev/null | cut -f1)
echo "build-image: $OUT (${USED:-?} allocated, $SIZE sparse)"
