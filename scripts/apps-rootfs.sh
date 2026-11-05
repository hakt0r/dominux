#!/bin/sh
# Exports the application rootfs (contrib/apps/Containerfile) that the dominux
# guest chroots into when the initramfs is built with --rootfs.
#
#   scripts/apps-rootfs.sh [--image REF] [--out DIR] [--build] [--chromium]
#
# --build rebuilds the container image before exporting. Without it the image
# must already exist in podman's storage. --chromium adds the browser (roughly
# 600 MB) to the image; the default rig is i3 + terminals + feh/WebKit/PAM.

set -eu

die() {
    echo "apps-rootfs: $*" >&2
    exit 1
}

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
IMAGE=localhost/dominux-apps:latest
OUT="$ROOT/build/apps-rootfs"
BUILD=0
CHROMIUM=0

while [ $# -gt 0 ]; do
    case $1 in
        --image)
            [ $# -ge 2 ] || die "--image needs a value"
            IMAGE=$2
            shift 2
            ;;
        --out)
            [ $# -ge 2 ] || die "--out needs a value"
            OUT=$2
            shift 2
            ;;
        --build)
            BUILD=1
            shift
            ;;
        --chromium)
            CHROMIUM=1
            shift
            ;;
        -h|--help)
            sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'
            exit 0
            ;;
        *)
            die "unknown argument: $1"
            ;;
    esac
done

command -v podman >/dev/null 2>&1 || die "podman is required"
command -v tar >/dev/null 2>&1 || die "tar is required"

prune_rootfs() {
    target=$1
    rm -rf "$target/run" "$target/var/run" "$target/var/cache" "$target/var/lib/apt/lists"
    rm -rf "$target/usr/share/doc" "$target/usr/share/man" "$target/usr/share/info"
    rm -rf "$target/etc/ld.so.cache.stale"
    mkdir -p "$target/run" "$target/tmp" "$target/var/log" "$target/dev" "$target/proc" "$target/sys"
    chmod 1777 "$target/tmp" "$target/run"
    find "$target" -name '*.pyc' -delete 2>/dev/null || true
}

if [ "$BUILD" -eq 1 ]; then
    echo "apps-rootfs: building $IMAGE"
    podman build --network host \
        --build-arg "WITH_CHROMIUM=$CHROMIUM" \
        -f "$ROOT/contrib/apps/Containerfile" \
        -t "$IMAGE" "$ROOT"
fi

podman image exists "$IMAGE" || die "image not found: $IMAGE (pass --build)"

echo "apps-rootfs: exporting $IMAGE to $OUT"
rm -rf "$OUT"
mkdir -p "$OUT"
container=$(podman create "$IMAGE")
trap 'podman rm -f "$container" >/dev/null 2>&1 || true' EXIT
podman export "$container" | tar -x -C "$OUT"
prune_rootfs "$OUT"
for tool in /bin/sh /usr/bin/i3 /usr/share/X11/xkb/rules/evdev; do
    [ -e "$OUT$tool" ] || die "rootfs is missing $tool"
done
printf 'apps-rootfs: %s\n' "$OUT"
du -sh "$OUT" 2>/dev/null || true
