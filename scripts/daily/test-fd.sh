#!/bin/sh
# test-fd.sh — server file-descriptor stability across client churn and
# DRI3/Present workloads.
#
#   test-fd.sh --display :N [--mode nested|kms] [--log SERVER_LOG]

set -eu

DAILY_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$DAILY_DIR/lib.sh"
TAG=test-fd

DISPLAY_ARG=${DOMINUX_DAILY_DISPLAY:-${DISPLAY:-}}
MODE=${DOMINUX_DAILY_MODE:-nested}
SERVER_LOG=${DOMINUX_DAILY_SERVER_LOG:-}

while [ $# -gt 0 ]; do
    case $1 in
        --display) [ $# -ge 2 ] || die "--display needs a value"; DISPLAY_ARG=$2; shift 2 ;;
        --mode) [ $# -ge 2 ] || die "--mode needs a value"; MODE=$2; shift 2 ;;
        --log) [ $# -ge 2 ] || die "--log needs a value"; SERVER_LOG=$2; shift 2 ;;
        -h|--help) sed -n '2,7p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) die "unknown argument: $1" ;;
    esac
done

[ -n "$DISPLAY_ARG" ] || die "no display (pass --display :N or set DISPLAY)"
require_display "$DISPLAY_ARG"

OUT_DIR=${DOMINUX_DAILY_OUT:-$DAILY_DIR/out}
mkdir -p "$OUT_DIR"

lock="/tmp/.X$(display_number "$DISPLAY_ARG")-lock"
[ -f "$lock" ] || die "no X lock file at $lock"
SERVER_PID=$(tr -dc '0-9' < "$lock")
[ -n "$SERVER_PID" ] || die "could not read the server pid from $lock"

set -- --display "$DISPLAY_ARG" --server-pid "$SERVER_PID" --out "$OUT_DIR"
if [ "$MODE" = nested ]; then set -- "$@" --skip-vkcube; fi

log "fd-probe pid=$SERVER_PID"
status=0
sh "$DAILY_DIR/fd-probe.sh" "$@" >"$OUT_DIR/fd-probe.log" 2>&1 || status=$?
cat "$OUT_DIR/fd-probe.log"
if [ "$status" -eq 0 ]; then
    printf 'DAILY RESULT fd PASS\n'
    exit 0
fi
printf 'DAILY RESULT fd FAIL failures=1\n'
exit 1
