#!/bin/sh
set -e
DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
OUT=${XKBPROBE_OUT:-/tmp/dominux-xkbprobe}
cc -O2 -o "$OUT" "$DIR/xkbprobe.c" -lxkbcommon-x11 -lxkbcommon -lxcb
exec "$OUT" "$@"
