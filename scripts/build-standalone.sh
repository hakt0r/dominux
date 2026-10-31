#!/bin/sh
set -eu
umask 022

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd -P)
JSREX=${JSREX:-jsrex}
OUT=${OUT:-$ROOT/dist/standalone}
TREE=$OUT/.tree

rm -rf "$TREE"
mkdir -p "$TREE/contrib" "$OUT/bin"
cp -a "$ROOT/src" "$ROOT/tools" "$ROOT/scripts" "$ROOT/systemd" "$TREE/"
cp -a "$ROOT/contrib/theme" "$ROOT/contrib/wallpaper" "$ROOT/contrib/apps" "$TREE/contrib/"
cp -a "$ROOT/LICENSE" "$ROOT/README.md" "$TREE/"

"$JSREX" compile "$TREE/scripts/standalone.js" --out "$OUT/bin/dominux" --root "$TREE"
"$JSREX" compile "$TREE/src/main.js" --out "$OUT/bin/dominux-server" --root "$TREE"
chmod 0755 "$OUT/bin/dominux" "$OUT/bin/dominux-server"
rm -rf "$TREE"

echo "wrote $OUT/bin/dominux"
echo "wrote $OUT/bin/dominux-server"
