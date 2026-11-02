#!/bin/sh
set -eu
umask 022

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd -P)
JSREX=${JSREX:-jsrex}
OUT=${OUT:-$ROOT/dist/standalone}
TREE=$OUT/.tree

rm -rf "$TREE"
mkdir -p "$TREE/contrib" "$TREE/native" "$OUT/bin"
cp -a "$ROOT/src" "$ROOT/tools" "$ROOT/scripts" "$ROOT/systemd" "$TREE/"
cp -a "$ROOT/contrib/theme" "$ROOT/contrib/wallpaper" "$ROOT/contrib/apps" "$ROOT/contrib/bundle" "$TREE/contrib/"
SHIM_SRC=$ROOT/native/libdominux.so.1
[ -f "$SHIM_SRC" ] || SHIM_SRC=$ROOT/native/libdominux.so
install -m 0755 "$(readlink -f "$SHIM_SRC")" "$TREE/native/libdominux.so.1"
install -m 0755 "$(readlink -f "$ROOT/native/libdominux-wl.so.1")" "$TREE/native/libdominux-wl.so.1"
cp -a "$ROOT/LICENSE" "$ROOT/README.md" "$TREE/"

cp -a "$ROOT/LICENSE" "$ROOT/README.md" "$TREE/"

# The app is appended to the runtime after it is compiled, so the runtime is
# what gets stripped; stripping the artifact would delete the appended module.
COMPILER=$OUT/.jsrex-compiler
install -m 0755 "$(command -v "$JSREX" || printf '%s' "$JSREX")" "$COMPILER"
if command -v strip >/dev/null 2>&1; then
    strip -s "$COMPILER"
fi

"$COMPILER" compile "$TREE/scripts/standalone.js" --out "$OUT/bin/dominux" --root "$TREE"
chmod 0755 "$OUT/bin/dominux"
rm -f "$COMPILER"
rm -rf "$TREE"
