#!/bin/sh
# lib.sh — shared POSIX helpers for the daily-driver harness. Source it; do not
# execute it.

DAILY_DIR=${DAILY_DIR:-$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)}
DAILY_BUILD=${DOMINUX_DAILY_BUILD:-$DAILY_DIR/build}
export DAILY_DIR DAILY_BUILD

log() {
    printf '%s: %s\n' "${TAG:-daily}" "$*"
}

warn() {
    printf '%s: WARN: %s\n' "${TAG:-daily}" "$*" >&2
}

die() {
    printf '%s: %s\n' "${TAG:-daily}" "$*" >&2
    exit 1
}

have_cmd() {
    command -v "$1" >/dev/null 2>&1
}

need_cmd() {
    have_cmd "$1" || die "missing $1${2:+ — $2}"
}

# ensure_probe NAME — compile the named C probe into $DAILY_BUILD if needed.
ensure_probe() {
    name=$1
    [ -x "$DAILY_BUILD/$name" ] && return 0
    mkdir -p "$DAILY_BUILD"
    sh "$DAILY_DIR/build-probes.sh" --out "$DAILY_BUILD" --only "$name" >&2 || return 1
    [ -x "$DAILY_BUILD/$name" ] || die "probe $name was not built"
    return 0
}

# optional_probe NAME — build if possible, return 0 when the binary exists.
optional_probe() {
    name=$1
    [ -x "$DAILY_BUILD/$name" ] && return 0
    mkdir -p "$DAILY_BUILD"
    sh "$DAILY_DIR/build-probes.sh" --out "$DAILY_BUILD" --only "$name" >/dev/null 2>&1 || true
    [ -x "$DAILY_BUILD/$name" ]
}

display_number() {
    d=${1#:}
    d=${d%%.*}
    printf '%s\n' "$d"
}

socket_of_display() {
    n=$(display_number "$1")
    printf '/tmp/.X11-unix/X%s\n' "$n"
}

require_display() {
    display=${1:?display is required}
    case $display in
        /*) socket=$display ;;
        *) socket=$(socket_of_display "$display") ;;
    esac
    [ -S "$socket" ] || die "no X socket at $socket for DISPLAY=$display (start a dominux session first)"
    export DISPLAY="$display"
    export DOMINUX_DAILY_DISPLAY="$display"
    export DOMINUX_DAILY_SOCKET="$socket"
}

refresh_hz_of() {
    display=$1
    command -v xrandr >/dev/null 2>&1 || return 0
    xrandr --display "$display" --current 2>/dev/null | awk '
        /\*/ {
            for (i = 1; i <= NF; i++) {
                if ($i ~ /\*/ && $i ~ /[0-9]+\.[0-9]+/) {
                    value = $i
                    gsub(/[*+]/, "", value)
                    print value
                    exit
                }
            }
        }'
}

pid_alive() {
    pid=${1:-}
    [ -n "$pid" ] || return 1
    kill -0 "$pid" 2>/dev/null || return 1
    state=$(awk '{print $3}' "/proc/$pid/stat" 2>/dev/null || true)
    [ "$state" != "Z" ]
}

wait_for_socket() {
    socket=$1
    limit=${2:-30}
    pid=${3:-}
    waited=0
    while [ "$waited" -lt "$((limit * 10))" ]; do
        [ -S "$socket" ] && return 0
        if [ -n "$pid" ] && ! pid_alive "$pid"; then
            return 1
        fi
        sleep 0.1
        waited=$((waited + 1))
    done
    return 1
}

kill_group() {
    pid=${1:-}
    [ -n "$pid" ] || return 0
    kill -TERM "-$pid" 2>/dev/null || kill -TERM "$pid" 2>/dev/null || true
    waited=0
    while kill -0 "$pid" 2>/dev/null && [ "$waited" -lt 30 ]; do
        sleep 0.1
        waited=$((waited + 1))
    done
    kill -KILL "-$pid" 2>/dev/null || kill -KILL "$pid" 2>/dev/null || true
}

kill_pidfile() {
    file=${1:-}
    [ -n "$file" ] && [ -f "$file" ] || return 0
    pid=$(cat "$file" 2>/dev/null || true)
    rm -f "$file"
    kill_group "$pid"
}

# spawn_session PIDFILE LOGFILE CMD [ARGS...] — run CMD in its own session so
# its whole process group can be cleaned up. Sets SPAWNED_PID to the session
# leader pid (also written to PIDFILE).
spawn_session() {
    pidfile=$1
    logfile=$2
    shift 2
    rm -f "$pidfile"
    setsid sh -c 'echo $$ > "$1"; shift; exec "$@"' sh "$pidfile" "$@" >"$logfile" 2>&1 &
    SPAWNED_PID=$!
    waited=0
    while [ ! -s "$pidfile" ] && [ "$waited" -lt 40 ]; do
        sleep 0.05
        waited=$((waited + 1))
    done
    if [ -s "$pidfile" ]; then
        pid=$(cat "$pidfile")
        [ -n "$pid" ] && SPAWNED_PID=$pid
    fi
    export SPAWNED_PID
    return 0
}

stop_spawned() {
    [ -n "${SPAWNED_PID:-}" ] || return 0
    kill_group "$SPAWNED_PID"
    SPAWNED_PID=
    return 0
}

tail_log() {
    file=$1
    lines=${2:-40}
    [ -f "$file" ] && tail -n "$lines" "$file" >&2 || true
}

# record_offset FILE — byte count of FILE (0 when absent), used to slice only
# new server log lines after a test step.
record_offset() {
    file=$1
    if [ -f "$file" ]; then
        wc -c < "$file" | tr -d ' '
    else
        printf '0\n'
    fi
}

log_since() {
    file=$1
    offset=$2
    [ -f "$file" ] || return 0
    tail -c +"$((offset + 1))" "$file" 2>/dev/null || true
}
