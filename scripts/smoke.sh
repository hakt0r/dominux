#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/../../.." && pwd)
PROJECT=$ROOT/projects/dominux
DISPLAY_NUMBER=19
SOCKET=/tmp/.X11-unix/X"$DISPLAY_NUMBER"
LOCK=/tmp/.X"$DISPLAY_NUMBER"-lock
LOG=$(mktemp "${TMPDIR:-/tmp}/dominux-smoke.XXXXXX")
SERVER_PID=
OWNED=0

cleanup() {
    if [ -n "$SERVER_PID" ]; then
        kill "$SERVER_PID" 2>/dev/null || true
        wait "$SERVER_PID" 2>/dev/null || true
    fi
    if [ "$OWNED" -eq 1 ]; then
        rm -f "$SOCKET" "$LOCK"
    fi
    rm -f "$LOG"
}
trap cleanup EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

make -C "$PROJECT/native" >/dev/null

cd "$ROOT" || exit 1
LD_LIBRARY_PATH="$PROJECT/native${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}" \
    ./target/debug/jsrex run projects/dominux/src/main.js -- \
    -headless -noauth ":$DISPLAY_NUMBER" >"$LOG" 2>&1 &
SERVER_PID=$!

waited=0
while [ ! -S "$SOCKET" ] && [ "$waited" -lt 100 ]; do
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then
        break
    fi
    sleep 0.1
    waited=$((waited + 1))
done

if [ ! -S "$SOCKET" ]; then
    echo "smoke: server did not open $SOCKET within 10s" >&2
    cat "$LOG" >&2
    exit 1
fi
OWNED=1

status=0
python3 "$PROJECT/scripts/smoke-client.py" "$SOCKET" || status=$?

if [ "$status" -ne 0 ]; then
    echo "smoke: client exited with status $status" >&2
    cat "$LOG" >&2
fi

exit "$status"
