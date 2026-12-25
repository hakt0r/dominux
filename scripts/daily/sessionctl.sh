#!/bin/sh
# sessionctl.sh — start/stop a deterministic dominux session for the daily
# harness (no WM, no bar, no components, isolated XDG config/state).
#
#   sessionctl.sh start --mode nested|kms --display N --run-dir DIR --dominux PATH
#                       [--card PATH] [--render-node PATH] [--host-display :M]
#                       [--xauthority FILE] [--refresh HZ] [--hw-cursor on|off]
#                       [--direct on|off] [--wait SEC]
#   sessionctl.sh stop --run-dir DIR [--dominux PATH]
#   sessionctl.sh status --run-dir DIR
#
# Nested mode starts `dominux session --nested` on the host X display (DISPLAY
# or --host-display). KMS mode starts `dominux session` with -card and requires
# greetd / the desktop session to be stopped first (see docs/DAILY-DRIVER.md).

set -eu

DAILY_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$DAILY_DIR/lib.sh"
TAG=sessionctl

usage() {
    sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
    exit "${1:-0}"
}

cmd=${1:-}
[ $# -gt 0 ] && shift

case $cmd in
    start|stop|status) ;;
    -h|--help|help) usage 0 ;;
    *) usage 1 ;;
esac

MODE=
DISPLAY_NUM=
RUN_DIR=
DOMINUX=${DOMINUX_BIN:-}
CARD=
RENDER_NODE=
HOST_DISPLAY=
XAUTHORITY_FILE=
REFRESH=
HW_CURSOR=on
DIRECT=on
WAIT=30

while [ $# -gt 0 ]; do
    case $1 in
        --mode) [ $# -ge 2 ] || die "--mode needs a value"; MODE=$2; shift 2 ;;
        --display) [ $# -ge 2 ] || die "--display needs a value"; DISPLAY_NUM=${2#:}; shift 2 ;;
        --run-dir) [ $# -ge 2 ] || die "--run-dir needs a value"; RUN_DIR=$2; shift 2 ;;
        --dominux) [ $# -ge 2 ] || die "--dominux needs a value"; DOMINUX=$2; shift 2 ;;
        --card) [ $# -ge 2 ] || die "--card needs a value"; CARD=$2; shift 2 ;;
        --render-node) [ $# -ge 2 ] || die "--render-node needs a value"; RENDER_NODE=$2; shift 2 ;;
        --host-display) [ $# -ge 2 ] || die "--host-display needs a value"; HOST_DISPLAY=$2; shift 2 ;;
        --xauthority) [ $# -ge 2 ] || die "--xauthority needs a value"; XAUTHORITY_FILE=$2; shift 2 ;;
        --refresh) [ $# -ge 2 ] || die "--refresh needs a value"; REFRESH=$2; shift 2 ;;
        --hw-cursor) [ $# -ge 2 ] || die "--hw-cursor needs on|off"; HW_CURSOR=$2; shift 2 ;;
        --direct) [ $# -ge 2 ] || die "--direct needs on|off"; DIRECT=$2; shift 2 ;;
        --wait) [ $# -ge 2 ] || die "--wait needs a value"; WAIT=$2; shift 2 ;;
        -h|--help) usage 0 ;;
        *) die "unknown argument: $1" ;;
    esac
done

[ -n "$RUN_DIR" ] || die "--run-dir is required"
mkdir -p "$RUN_DIR"

META="$RUN_DIR/session.meta"

resolve_dominux() {
    if [ -z "$DOMINUX" ]; then
        for candidate in "$HOME/.local/bin/dominux" "$(command -v dominux 2>/dev/null || true)"; do
            if [ -n "$candidate" ] && [ -x "$candidate" ]; then DOMINUX=$candidate; break; fi
        done
    fi
    if [ -n "$DOMINUX" ] && [ -x "$DOMINUX" ]; then
        case $DOMINUX in
            /*) ;;
            *) DOMINUX=$(CDPATH= cd -- "$(dirname -- "$DOMINUX")" && pwd)/$(basename -- "$DOMINUX") ;;
        esac
        return 0
    fi
    if command -v "$DOMINUX" >/dev/null 2>&1; then
        DOMINUX=$(command -v "$DOMINUX")
        return 0
    fi
    die "dominux binary not found (pass --dominux PATH or set DOMINUX_BIN)"
}

read_meta() {
    [ -f "$META" ] || return 1
    while IFS='=' read -r key value; do
        case $key in
            display) DISPLAY_NUM=$value ;;
            mode) MODE=$value ;;
            socket) META_SOCKET=$value ;;
            pid) META_PID=$value ;;
            config_home) META_CONFIG=$value ;;
            state_home) META_STATE=$value ;;
            runtime_dir) META_RUNTIME=$value ;;
            log) META_LOG=$value ;;
            server_log) META_SERVER_LOG=$value ;;
            dominux) META_DOMINUX=$value ;;
        esac
    done < "$META"
    return 0
}

check_display_free() {
    socket="/tmp/.X11-unix/X$DISPLAY_NUM"
    lock="/tmp/.X$DISPLAY_NUM-lock"
    if [ -S "$socket" ]; then
        die "display :$DISPLAY_NUM is already in use ($socket exists)"
    fi
    if [ -f "$lock" ]; then
        pid=$(tr -d ' \n\r\t' < "$lock" 2>/dev/null || true)
        if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
            die "display :$DISPLAY_NUM lock is held by pid $pid"
        fi
        warn "removing stale lock /tmp/.X$DISPLAY_NUM-lock"
        rm -f "$lock"
    fi
}

find_host_display() {
    target=$1
    if [ -n "$HOST_DISPLAY" ]; then
        printf '%s\n' "$HOST_DISPLAY"
        return 0
    fi
    if [ -n "${DOMINUX_TEST_HOST_DISPLAY:-}" ]; then
        printf '%s\n' "$DOMINUX_TEST_HOST_DISPLAY"
        return 0
    fi
    if [ -n "${HOST_DISPLAY:-}" ]; then
        printf '%s\n' "$HOST_DISPLAY"
        return 0
    fi
    if [ -n "${DISPLAY:-}" ]; then
        candidate_num=$(display_number "$DISPLAY")
        if [ "$candidate_num" != "$target" ] && [ -S "$(socket_of_display "$DISPLAY")" ]; then
            printf '%s\n' "$DISPLAY"
            return 0
        fi
    fi
    for socket in /tmp/.X11-unix/X*; do
        [ -S "$socket" ] || continue
        number=${socket##*/X}
        [ "$number" = "$target" ] && continue
        printf ':%s\n' "$number"
        return 0
    done
    return 1
}

start_session() {
    [ -n "$MODE" ] || die "--mode nested|kms is required"
    case $MODE in nested|kms) ;; *) die "--mode must be nested or kms" ;; esac
    [ -n "$DISPLAY_NUM" ] || die "--display is required"
    case $DISPLAY_NUM in ''|*[!0-9]*) die "--display must be a number like :44" ;; esac
    resolve_dominux
    check_display_free

    CONF_HOME="$RUN_DIR/config"
    STATE_HOME="$RUN_DIR/state"
    PRIVATE_RUNTIME="$RUN_DIR/runtime"
    mkdir -p "$CONF_HOME/dominux/sessions" "$STATE_HOME" "$PRIVATE_RUNTIME"
    chmod 700 "$PRIVATE_RUNTIME"

    if [ -n "${XDG_RUNTIME_DIR:-}" ] && [ -d "$XDG_RUNTIME_DIR" ]; then
        RUNTIME=$XDG_RUNTIME_DIR
    elif [ -d "/run/user/$(id -u)" ]; then
        RUNTIME="/run/user/$(id -u)"
    else
        RUNTIME=$PRIVATE_RUNTIME
    fi

    LOG="$RUN_DIR/session.log"
    SERVER_LOG="$STATE_HOME/dominux/dominux.log"
    SOCKET="/tmp/.X11-unix/X$DISPLAY_NUM"

    cat > "$CONF_HOME/dominux/sessions/daily.json" <<'JSON'
{
  "name": "daily",
  "label": "daily harness",
  "description": "no window manager, no bar, no components; deterministic test server",
  "wm": "none",
  "theme": "dominux",
  "bar": false,
  "components": [],
  "apps": [],
  "env": {}
}
JSON

    case $CARD in *'"'*|*\\*) die "--card contains an unsupported character" ;; esac
    case $RENDER_NODE in *'"'*|*\\*) die "--render-node contains an unsupported character" ;; esac
    args='"-nosplash"'
    if [ "$MODE" = kms ] && [ -n "$CARD" ]; then
        args="$args, \"-card\", \"$CARD\""
    fi
    if [ "$MODE" = kms ] && [ -n "$RENDER_NODE" ]; then
        args="$args, \"-render-node\", \"$RENDER_NODE\""
    fi
    refresh_json=null
    if [ -n "$REFRESH" ]; then
        case $REFRESH in ''|*[!0-9]*) die "--refresh must be a whole number" ;; esac
        refresh_json=$REFRESH
    fi
    nested_json=false
    [ "$MODE" = nested ] && nested_json=true
    cat > "$CONF_HOME/dominux/session.json" <<JSON
{
  "display": $DISPLAY_NUM,
  "noauth": true,
  "nested": $nested_json,
  "headless": false,
  "refresh": $refresh_json,
  "dpi": null,
  "session": "daily",
  "wm": null,
  "apps": null,
  "serverArgs": [ $args ]
}
JSON

    export_env_display=
    if [ "$MODE" = nested ]; then
        host=$(find_host_display "$DISPLAY_NUM" || true)
        [ -n "$host" ] || die "nested mode needs a host X display (set DOMINUX_TEST_HOST_DISPLAY=:0 or --host-display :0)"
        export_env_display=$host
    fi
    if [ -n "$XAUTHORITY_FILE" ]; then
        [ -r "$XAUTHORITY_FILE" ] || die "Xauthority file is not readable: $XAUTHORITY_FILE"
    fi

    hw_cursor_env=1
    [ "$HW_CURSOR" = off ] && hw_cursor_env=0
    direct_env=1
    [ "$DIRECT" = off ] && direct_env=0
    : > "$LOG"
    (
        export XDG_CONFIG_HOME="$CONF_HOME"
        export XDG_STATE_HOME="$STATE_HOME"
        export XDG_RUNTIME_DIR="$RUNTIME"
        export DOMINUX_HW_CURSOR="$hw_cursor_env"
        export DOMINUX_DIRECT_SCANOUT="$direct_env"
        if [ -n "$XAUTHORITY_FILE" ]; then export XAUTHORITY="$XAUTHORITY_FILE"; fi
        if [ "$MODE" = nested ]; then
            export DISPLAY="$export_env_display"
        else
            unset DISPLAY
        fi
        exec "$DOMINUX" session --session daily --display "$DISPLAY_NUM"
    ) >"$LOG" 2>&1 &
    SESSION_PID=$!
    printf '%s\n' "$SESSION_PID" > "$RUN_DIR/session.pid"

    if ! wait_for_socket "$SOCKET" "$WAIT" "$SESSION_PID"; then
        warn "server did not open $SOCKET within ${WAIT}s"
        printf '%s: session output:\n' "$TAG" >&2
        tail_log "$LOG" 40
        printf '%s: server log:\n' "$TAG" >&2
        tail_log "$SERVER_LOG" 60
        kill_group "$SESSION_PID" 2>/dev/null || true
        rm -f "$RUN_DIR/session.pid"
        exit 1
    fi
    sleep 0.2
    if ! pid_alive "$SESSION_PID"; then
        warn "session process exited right after opening $SOCKET"
        tail_log "$LOG" 40
        tail_log "$SERVER_LOG" 60
        exit 1
    fi

    cat > "$META" <<EOF
display=$DISPLAY_NUM
mode=$MODE
socket=$SOCKET
pid=$SESSION_PID
config_home=$CONF_HOME
state_home=$STATE_HOME
runtime_dir=$RUNTIME
log=$LOG
server_log=$SERVER_LOG
dominux=$DOMINUX
EOF
    log "started :$DISPLAY_NUM mode=$MODE pid=$SESSION_PID log=$LOG"
}

stop_session() {
    [ -d "$RUN_DIR" ] || die "--run-dir does not exist: $RUN_DIR"
    read_meta || true
    if [ -z "$DOMINUX" ] && [ -n "${META_DOMINUX:-}" ]; then DOMINUX=$META_DOMINUX; fi
    if [ -z "$DOMINUX" ]; then
        for candidate in "$HOME/.local/bin/dominux" "$(command -v dominux 2>/dev/null || true)"; do
            if [ -n "$candidate" ] && [ -x "$candidate" ]; then DOMINUX=$candidate; break; fi
        done
    fi
    pid=$(cat "$RUN_DIR/session.pid" 2>/dev/null || true)
    if [ -n "$pid" ]; then
        # Ask the session runner to stop the server and its lock/socket first.
        if [ -n "$DOMINUX" ] && [ -x "$DOMINUX" ]; then
            XDG_CONFIG_HOME=${META_CONFIG:-$RUN_DIR/config} \
            XDG_STATE_HOME=${META_STATE:-$RUN_DIR/state} \
            XDG_RUNTIME_DIR=${META_RUNTIME:-${XDG_RUNTIME_DIR:-/run/user/$(id -u)}} \
                "$DOMINUX" session --stop >/dev/null 2>&1 || true
        fi
        kill_group "$pid"
        rm -f "$RUN_DIR/session.pid"
    fi
    if [ -n "${META_SOCKET:-}" ] && [ -S "$META_SOCKET" ]; then
        lock="/tmp/.X${DISPLAY_NUM:-0}-lock"
        if [ ! -f "$lock" ]; then
            rm -f "$META_SOCKET"
        else
            lock_pid=$(tr -d ' \n\r\t' < "$lock" 2>/dev/null || true)
            if [ -n "$lock_pid" ] && ! kill -0 "$lock_pid" 2>/dev/null; then
                rm -f "$lock" "$META_SOCKET"
            fi
        fi
    fi
    log "stopped${DISPLAY_NUM:+ :$DISPLAY_NUM}"
}

status_session() {
    read_meta || die "no session metadata in $RUN_DIR"
    if [ -n "${META_PID:-}" ] && kill -0 "$META_PID" 2>/dev/null; then
        printf 'sessionctl: running display=:%s mode=%s pid=%s socket=%s\n' \
            "$DISPLAY_NUM" "$MODE" "$META_PID" "$META_SOCKET"
        return 0
    fi
    printf 'sessionctl: not running display=:%s socket=%s\n' "$DISPLAY_NUM" "$META_SOCKET"
    return 1
}

case $cmd in
    start) start_session ;;
    stop) stop_session ;;
    status) status_session ;;
esac
