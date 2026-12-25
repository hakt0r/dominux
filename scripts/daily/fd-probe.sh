#!/bin/sh
# fd-probe.sh — client churn and DRI3/Present workloads must not leak server fds.
#
#   fd-probe.sh --display :N --server-pid PID [--cycles N] [--direct-cycles N]
#               [--skip-vkcube] [--out DIR]

set -eu

DAILY_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$DAILY_DIR/lib.sh"
TAG=fd-probe

DISPLAY_ARG=${DOMINUX_DAILY_DISPLAY:-${DISPLAY:-}}
SERVER_PID=${DOMINUX_DAILY_SERVER_PID:-}
CYCLES=200
DIRECT_CYCLES=2
RUN_VKCUBE=1
OUT_DIR=${DOMINUX_DAILY_OUT:-$DAILY_DIR/out}

while [ $# -gt 0 ]; do
    case $1 in
        --display) [ $# -ge 2 ] || die "--display needs a value"; DISPLAY_ARG=$2; shift 2 ;;
        --server-pid) [ $# -ge 2 ] || die "--server-pid needs a value"; SERVER_PID=$2; shift 2 ;;
        --cycles) [ $# -ge 2 ] || die "--cycles needs a value"; CYCLES=$2; shift 2 ;;
        --direct-cycles) [ $# -ge 2 ] || die "--direct-cycles needs a value"; DIRECT_CYCLES=$2; shift 2 ;;
        --skip-vkcube) RUN_VKCUBE=0; shift ;;
        --out) [ $# -ge 2 ] || die "--out needs a value"; OUT_DIR=$2; shift 2 ;;
        -h|--help) sed -n '2,7p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
        *) die "unknown argument: $1" ;;
    esac
done

[ -n "$DISPLAY_ARG" ] || die "no display (pass --display :N or set DISPLAY)"
require_display "$DISPLAY_ARG"
if [ -z "$SERVER_PID" ]; then
    lock="/tmp/.X$(display_number "$DISPLAY_ARG")-lock"
    if [ -f "$lock" ]; then SERVER_PID=$(tr -dc '0-9' < "$lock"); fi
fi
[ -n "$SERVER_PID" ] || die "no server pid (pass --server-pid or use a display with a lock file)"
kill -0 "$SERVER_PID" 2>/dev/null || die "server pid $SERVER_PID is not running"
[ -d "/proc/$SERVER_PID/fd" ] || die "cannot read /proc/$SERVER_PID/fd"

mkdir -p "$OUT_DIR"
ensure_probe fd-cycle

read_links() {
    for entry in "/proc/$SERVER_PID/fd"/*; do
        readlink "$entry" 2>/dev/null || true
    done
}

count_total() {
    ls "/proc/$SERVER_PID/fd" 2>/dev/null | wc -l | tr -d ' '
}

count_match() {
    read_links | grep -Ec "$1" || true
}

sample() {
    label=$1
    total=$(count_total)
    fence=$(count_match 'memfd:dominux-fence')
    dmabuf=$(count_match '(dmabuf|dma-buf)')
    printf 'FD %s total=%s fence=%s dmabuf=%s\n' "$label" "$total" "$fence" "$dmabuf"
    printf '%s total=%s fence=%s dmabuf=%s\n' "$label" "$total" "$fence" "$dmabuf" > "$OUT_DIR/fd-$label.txt"
    read_links | sort | uniq -c > "$OUT_DIR/fd-$label-links.txt"
}

fields_of() {
    awk '{ total=0; fence=0; dmabuf=0; for (i = 1; i <= NF; i++) {
        split($i, pair, "=");
        if (pair[1] == "total") total = pair[2];
        if (pair[1] == "fence") fence = pair[2];
        if (pair[1] == "dmabuf") dmabuf = pair[2];
    } print total, fence, dmabuf }' "$1"
}

# warm up lazily opened driver/Vulkan descriptors before taking the baseline
"$DAILY_BUILD/fd-cycle" 1 >"$OUT_DIR/fd-warmup-cycle.log" 2>&1 || true
if optional_probe direct-probe; then
    "$DAILY_BUILD/direct-probe" --frames 1 >"$OUT_DIR/fd-warmup-direct.log" 2>&1 || true
fi
sleep 0.5

sample baseline
BASELINE=$(fields_of "$OUT_DIR/fd-baseline.txt")
base_total=${BASELINE%% *}
rest=${BASELINE#* }
base_fence=${rest%% *}
base_dmabuf=${rest#* }

"$DAILY_BUILD/fd-cycle" "$CYCLES" >"$OUT_DIR/fd-cycle.log" 2>&1
cat "$OUT_DIR/fd-cycle.log"

if optional_probe direct-probe; then
    index=0
    while [ "$index" -lt "$DIRECT_CYCLES" ]; do
        index=$((index + 1))
        "$DAILY_BUILD/direct-probe" --frames 1 >"$OUT_DIR/fd-direct-$index.log" 2>&1 || warn "direct-probe cycle $index failed"
    done
    printf 'FD direct cycles=%s\n' "$DIRECT_CYCLES"
fi

if [ "$RUN_VKCUBE" -eq 1 ] && have_cmd vkcube; then
    if have_cmd timeout; then
        if timeout 15 vkcube --c 30 --width 320 --height 240 >"$OUT_DIR/fd-vkcube.log" 2>&1; then
            printf 'FD vkcube ok\n'
        else
            warn "vkcube phase failed (non-fatal for fd accounting)"
        fi
    fi
fi

sleep 0.5
sample final
AFTER=$(fields_of "$OUT_DIR/fd-final.txt")
final_total=${AFTER%% *}
rest=${AFTER#* }
final_fence=${rest%% *}
final_dmabuf=${rest#* }

delta_total=$((final_total - base_total))
delta_fence=$((final_fence - base_fence))
delta_dmabuf=$((final_dmabuf - base_dmabuf))
printf 'FD delta total=%d fence=%d dmabuf=%d\n' "$delta_total" "$delta_fence" "$delta_dmabuf"

failures=0
if [ "$delta_total" -gt 2 ]; then
    warn "total fd count grew by $delta_total (baseline $base_total -> $final_total)"
    failures=$((failures + 1))
fi
if [ "$delta_fence" -gt 0 ]; then
    warn "residual memfd:dominux-fence fds: $base_fence -> $final_fence"
    failures=$((failures + 1))
fi
if [ "$delta_dmabuf" -gt 0 ]; then
    warn "residual dmabuf fds: $base_dmabuf -> $final_dmabuf"
    failures=$((failures + 1))
fi

if [ "$failures" -eq 0 ]; then
    printf 'FD RESULT PASS failures=0\n'
    exit 0
fi
printf 'FD RESULT FAIL failures=%d\n' "$failures"
exit 1
