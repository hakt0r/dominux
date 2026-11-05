#!/bin/sh
# Install the test-only VT and /dev/vcs1 probes into an unpacked initramfs and
# hook them into its init just before the smoke client starts (after the scanout
# watcher, so the watcher never picks up DRM master while the server is
# released). Idempotent; it edits only build/initramfs, never rootfs/init/src.
#
#   scripts/stage-probes.sh [STAGE_DIR]
#
# STAGE_DIR defaults to build/initramfs.

set -eu

PROJECT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
STAGE=${1:-"$PROJECT/build/initramfs"}
SCRIPTS="$STAGE/usr/lib/dominux/scripts"
INCLUDE="$PROJECT/scripts/vt-init.inc"

[ -d "$STAGE" ] || { echo "stage-probes: no staging dir at $STAGE" >&2; exit 1; }

mkdir -p "$SCRIPTS"
cp "$PROJECT/scripts/vtprobe.js" "$SCRIPTS/vtprobe.js"
cp "$PROJECT/scripts/vcsprobe.js" "$SCRIPTS/vcsprobe.js"
chmod 0644 "$SCRIPTS/vtprobe.js" "$SCRIPTS/vcsprobe.js"

sh "$PROJECT/scripts/patch-init.sh" "$STAGE" "$INCLUDE" dominux-probe
