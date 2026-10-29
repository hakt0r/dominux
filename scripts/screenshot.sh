#!/bin/sh
# Grabs the guest screen over QMP and reports what is on it.
#
#   scripts/screenshot.sh [--socket PATH] [--out FILE] [--wait SECONDS]
#
# The QMP socket defaults to /tmp/dominux-qmp.sock (run-qemu.sh). PNG output is
# requested automatically for a .png name, which is what a viewer needs.

set -eu

PROJECT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
SOCKET=/tmp/dominux-qmp.sock
OUT="$PROJECT/build/screen.png"
WAIT=0

while [ $# -gt 0 ]; do
    case $1 in
        --socket)
            [ $# -ge 2 ] || { echo "screenshot: --socket needs a value" >&2; exit 1; }
            SOCKET=$2
            shift 2
            ;;
        --out)
            [ $# -ge 2 ] || { echo "screenshot: --out needs a value" >&2; exit 1; }
            OUT=$2
            shift 2
            ;;
        --wait)
            [ $# -ge 2 ] || { echo "screenshot: --wait needs a value" >&2; exit 1; }
            WAIT=$2
            shift 2
            ;;
        -h|--help)
            sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'
            exit 0
            ;;
        *)
            echo "screenshot: unknown argument: $1" >&2
            exit 1
            ;;
    esac
done

[ -S "$SOCKET" ] || { echo "screenshot: no QMP socket at $SOCKET" >&2; exit 1; }

if [ "$WAIT" -gt 0 ]; then
    sleep "$WAIT"
fi

mkdir -p "$(dirname "$OUT")"
python3 "$PROJECT/scripts/qmp.py" "$SOCKET" screendump "$OUT"
[ -s "$OUT" ] || { echo "screenshot: $OUT is empty" >&2; exit 1; }
printf 'screenshot: %s\n' "$OUT"
ls -l "$OUT"
