#!/bin/sh
# Insert one test-only include block into an unpacked initramfs's /init.
#
#   scripts/patch-init.sh STAGE INCLUDE MARKER
#
# The include is inserted immediately before the stock client start, after the
# server has listened and the scanout watcher has been spawned. The block is
# delimited by "# MARKER: begin" / "# MARKER: end", so re-running the same
# marker replaces it instead of stacking copies. stage-probes.sh and
# session-stage.sh share this so the anchor line lives in one place.

set -eu

STAGE=$1
INCLUDE=$2
MARKER=$3
ANCHOR=${4:-'if [ -f "$CLIENT" ]; then'}
INIT="$STAGE/init"

[ -d "$STAGE" ] || { echo "patch-init: no staging dir at $STAGE" >&2; exit 1; }
[ -f "$INIT" ] || { echo "patch-init: no init at $INIT" >&2; exit 1; }
[ -f "$INCLUDE" ] || { echo "patch-init: no include at $INCLUDE" >&2; exit 1; }

grep -Fq "$ANCHOR" "$INIT" || { echo "patch-init: $INIT has no anchor: $ANCHOR" >&2; exit 1; }

awk -v begin="# $MARKER: begin" -v end="# $MARKER: end" '
    $0 == begin { skipping = 1; next }
    $0 == end { skipping = 0; next }
    !skipping { print }
' "$INIT" >"$INIT.base"

awk -v inc="$INCLUDE" -v anchor="$ANCHOR" '
    { print }
    !done && index($0, anchor) > 0 {
        while ((getline line < inc) > 0) print line
        close(inc)
        done = 1
    }
' "$INIT.base" >"$INIT.staged"

rm -f "$INIT.base"
mv "$INIT.staged" "$INIT"
chmod 0755 "$INIT"
echo "patch-init: hooked $MARKER into $INIT"
