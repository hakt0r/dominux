#!/bin/sh
# run-daily.sh — reproducible daily-driver test runner for dominux.
#
#   scripts/daily/run-daily.sh [--local] [--remote USER@HOST] [--root-remote root@HOST]
#       --mode nested|kms [--display N] [--card PATH] [--render-node PATH]
#       [--host-display :M] [--xauthority FILE]
#       [--tests all|video,gaming,browsing,vsync,fencing,artifacts,input,fd]
#       [--dominux PATH] [--run-dir DIR] [--out-dir DIR] [--build-dir DIR]
#       [--frames N] [--refresh HZ] [--duration SEC] [--game-cmd 'CMD ...']
#       [--require-vaapi] [--stop-greetd] [--user NAME] [--vt N]
#       [--deploy] [--jsrex PATH] [--desktop-prepared]
#
# Runs one isolated `dominux session` (no WM, no bar, no components) per test
# and stops it before the next. Nested mode runs on the host X display; KMS
# mode needs greetd/the desktop session stopped first (--stop-greetd does that
# and restores greetd on exit). With --remote the harness copies scripts/daily
# to the target, optionally deploys/builds it, runs the tests over SSH, and
# restores the desktop there.

set -eu

DAILY_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
. "$DAILY_DIR/lib.sh"
TAG=run-daily
PROJECT=$(CDPATH= cd -- "$DAILY_DIR/../.." && pwd)
REPO=$(CDPATH= cd -- "$PROJECT/../.." && pwd)

REMOTE=
ROOT_REMOTE=
LOCAL=0
MODE=
DISPLAY_NUM=${DOMINUX_DAILY_DISPLAY_NUM:-}
CARD=${DOMINUX_TEST_CARD:-}
RENDER_NODE=
HOST_DISPLAY=${DOMINUX_TEST_HOST_DISPLAY:-}
XAUTH=${DOMINUX_TEST_XAUTHORITY:-}
TESTS=all
DOMINUX=${DOMINUX_BIN:-}
RUN_DIR=${DOMINUX_DAILY_RUN:-}
OUT_DIR=${DOMINUX_DAILY_OUT_ROOT:-}
BUILD_DIR=${DOMINUX_DAILY_BUILD:-}
FRAMES=120
REFRESH=
DURATION=5
GAME_CMD=${DOMINUX_TEST_GAME_CMD:-}
REQUIRE_VAAPI=0
STOP_GREETD=0
USER_NAME=${DOMINUX_TEST_USER:-}
VT=
DEPLOY=0
JSREX_HINT=${DOMINUX_TEST_JSREX:-}
DESKTOP_PREPARED=0

usage() {
    sed -n '2,17p' "$0" | sed 's/^# \{0,1\}//'
    exit "${1:-0}"
}

while [ $# -gt 0 ]; do
    case $1 in
        --local) LOCAL=1; shift ;;
        --remote) [ $# -ge 2 ] || die "--remote needs user@host"; REMOTE=$2; shift 2 ;;
        --root-remote) [ $# -ge 2 ] || die "--root-remote needs user@host"; ROOT_REMOTE=$2; shift 2 ;;
        --mode) [ $# -ge 2 ] || die "--mode needs a value"; MODE=$2; shift 2 ;;
        --display) [ $# -ge 2 ] || die "--display needs a value"; DISPLAY_NUM=${2#:}; shift 2 ;;
        --card) [ $# -ge 2 ] || die "--card needs a value"; CARD=$2; shift 2 ;;
        --render-node) [ $# -ge 2 ] || die "--render-node needs a value"; RENDER_NODE=$2; shift 2 ;;
        --host-display) [ $# -ge 2 ] || die "--host-display needs a value"; HOST_DISPLAY=$2; shift 2 ;;
        --xauthority) [ $# -ge 2 ] || die "--xauthority needs a value"; XAUTH=$2; shift 2 ;;
        --tests) [ $# -ge 2 ] || die "--tests needs a value"; TESTS=$2; shift 2 ;;
        --dominux) [ $# -ge 2 ] || die "--dominux needs a value"; DOMINUX=$2; shift 2 ;;
        --run-dir) [ $# -ge 2 ] || die "--run-dir needs a value"; RUN_DIR=$2; shift 2 ;;
        --out-dir) [ $# -ge 2 ] || die "--out-dir needs a value"; OUT_DIR=$2; shift 2 ;;
        --build-dir) [ $# -ge 2 ] || die "--build-dir needs a value"; BUILD_DIR=$2; shift 2 ;;
        --frames) [ $# -ge 2 ] || die "--frames needs a value"; FRAMES=$2; shift 2 ;;
        --refresh) [ $# -ge 2 ] || die "--refresh needs a value"; REFRESH=$2; shift 2 ;;
        --duration) [ $# -ge 2 ] || die "--duration needs a value"; DURATION=$2; shift 2 ;;
        --game-cmd) [ $# -ge 2 ] || die "--game-cmd needs a value"; GAME_CMD=$2; shift 2 ;;
        --require-vaapi) REQUIRE_VAAPI=1; shift ;;
        --stop-greetd) STOP_GREETD=1; shift ;;
        --user) [ $# -ge 2 ] || die "--user needs a value"; USER_NAME=$2; shift 2 ;;
        --vt) [ $# -ge 2 ] || die "--vt needs a value"; VT=$2; shift 2 ;;
        --deploy) DEPLOY=1; shift ;;
        --jsrex) [ $# -ge 2 ] || die "--jsrex needs a value"; JSREX_HINT=$2; shift 2 ;;
        --desktop-prepared) DESKTOP_PREPARED=1; shift ;;
        -h|--help) usage 0 ;;
        *) die "unknown argument: $1" ;;
    esac
done

[ -z "$MODE" ] && MODE=nested
case $MODE in nested|kms) ;; *) die "--mode must be nested or kms" ;; esac
[ "$STOP_GREETD" -eq 1 ] && [ "$MODE" != kms ] && die "--stop-greetd only applies to --mode kms"

# ---- expand and validate test list ----
ALL_TESTS="video gaming browsing vsync fencing artifacts input fd"
if [ "$TESTS" = all ]; then
    TESTS=$ALL_TESTS
else
    TESTS=$(printf '%s' "$TESTS" | tr ',' ' ')
fi
TEST_LIST=
for test in $TESTS; do
    case " $ALL_TESTS " in
        *" $test "*) TEST_LIST="$TEST_LIST $test" ;;
        *) die "unknown test '$test' (choose from: $ALL_TESTS)" ;;
    esac
done
TEST_LIST=${TEST_LIST# }
[ -n "$TEST_LIST" ] || die "no tests selected"
TEST_CSV=$(printf '%s' "$TEST_LIST" | tr ' ' ',')

quote() {
    printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"
}

remote_exec() {
    host=$1
    shift
    ssh -o BatchMode=yes -o ConnectTimeout=15 "$host" "$*"
}

# ---- remote orchestration: copy scripts, optionally deploy, then re-exec locally ----
if [ -n "$REMOTE" ] && [ "$LOCAL" -eq 0 ]; then
    need_cmd ssh
    need_cmd tar
    remote_exec "$REMOTE" "true" || die "cannot SSH to $REMOTE (non-interactive key login required)"
    REMOTE_USER=$(remote_exec "$REMOTE" "id -un" | tr -d '\r\n')
    REMOTE_HOST=${REMOTE#*@}
    [ "$REMOTE_HOST" = "$REMOTE" ] && REMOTE_HOST=$REMOTE
    if [ -z "$ROOT_REMOTE" ]; then ROOT_REMOTE="root@$REMOTE_HOST"; fi
    [ -n "$USER_NAME" ] || USER_NAME=$REMOTE_USER

    REMOTE_WORK=$(remote_exec "$REMOTE" "mktemp -d /tmp/dominux-daily.XXXXXX" | tr -d '\r\n')
    [ -n "$REMOTE_WORK" ] || die "could not create a remote work directory"
    log "remote work directory: $REMOTE_WORK (on $REMOTE)"
    tar -C "$DAILY_DIR" -cf - . | ssh -o BatchMode=yes "$REMOTE" "tar -xf - -C $(quote "$REMOTE_WORK")" \
        || die "could not copy scripts/daily to $REMOTE"

    DESKTOP_STOPPED=0
    cleanup_remote() {
        if [ "$DESKTOP_STOPPED" -eq 1 ]; then
            log "restoring greetd on $REMOTE"
            ssh -o BatchMode=yes "$ROOT_REMOTE" "sh $(quote "$REMOTE_WORK/desktop-ctl.sh") start" || warn "failed to restart greetd on $REMOTE"
        fi
    }
    trap cleanup_remote EXIT
    trap 'exit 129' HUP
    trap 'exit 130' INT
    trap 'exit 143' TERM

    if [ "$DEPLOY" -eq 1 ]; then
        if [ -n "$JSREX_HINT" ]; then REMOTE_JSREX=$JSREX_HINT; else REMOTE_JSREX=jsrex; fi
        REMOTE_SRC=${DOMINUX_REMOTE_SRC:-dominux-src}
        log "deploying project to $REMOTE:$REMOTE_SRC"
        case $REMOTE_SRC in
            /*) rsync_dest="$REMOTE:$REMOTE_SRC/" ;;
            *) rsync_dest="$REMOTE:$REMOTE_SRC/" ;;
        esac
        need_cmd rsync
        rsync -az --delete \
            --exclude build --exclude dist --exclude target \
            --exclude 'native/*.o' --exclude 'native/*.so*' \
            --exclude 'scripts/daily/build' --exclude 'scripts/daily/out' \
            "$PROJECT/" "$rsync_dest" || die "rsync to $REMOTE failed"
        DEPLOY_SCRIPT=$(mktemp "${TMPDIR:-/tmp}/dominux-deploy.XXXXXX.sh")
        cat > "$DEPLOY_SCRIPT" <<'DEPLOY'
set -eu
src=$1
jsrex=$2
case $src in /*) cd "$src" ;; *) cd "$HOME/$src" ;; esac
make -C native >/dev/null
JSREX="$jsrex" sh scripts/build-standalone.sh
ver=$(sed -n "s/.*VERSION *= *'\([^']*\)'.*/\1/p" src/version.js | head -n 1)
[ -n "$ver" ]
lock="$HOME/.local/state/dominux/session.lock"
if [ -f "$lock" ]; then
    lock_pid=$(sed -n 's/.*"pid":\([0-9][0-9]*\).*/\1/p' "$lock" | head -n 1)
    if [ -n "$lock_pid" ] && kill -0 "$lock_pid" 2>/dev/null; then
        echo "deploy: a dominux session (pid $lock_pid) is running; stop it before redeploying" >&2
        exit 1
    fi
fi
rm -rf "$HOME/.local/share/dominux/versions/$ver"
dist/standalone/bin/dominux install --yes
DEPLOY
        ssh -o BatchMode=yes "$REMOTE" "sh -s -- $(quote "$REMOTE_SRC") $(quote "$REMOTE_JSREX")" < "$DEPLOY_SCRIPT" || { rm -f "$DEPLOY_SCRIPT"; die "remote build/install failed"; }
        rm -f "$DEPLOY_SCRIPT"
    fi

    CARD_ARG=
    if [ -n "$CARD" ]; then CARD_ARG="--card $(quote "$CARD")"; fi
    RENDER_ARG=
    if [ -n "$RENDER_NODE" ]; then RENDER_ARG="--render-node $(quote "$RENDER_NODE")"; fi
    HOST_ARG=
    if [ -n "$HOST_DISPLAY" ]; then HOST_ARG="--host-display $(quote "$HOST_DISPLAY")"; fi
    XAUTH_ARG=
    if [ -n "$XAUTH" ]; then XAUTH_ARG="--xauthority $(quote "$XAUTH")"; fi
    DOMINUX_ARG=
    if [ -n "$DOMINUX" ]; then DOMINUX_ARG="--dominux $(quote "$DOMINUX")"; fi
    TEST_ARG="--tests $(quote "$TEST_CSV")"
    FRAMES_ARG="--frames $(quote "$FRAMES")"
    DURATION_ARG="--duration $(quote "$DURATION")"
    REFRESH_ARG=
    if [ -n "$REFRESH" ]; then REFRESH_ARG="--refresh $(quote "$REFRESH")"; fi
    GAME_ARG=
    if [ -n "$GAME_CMD" ]; then GAME_ARG="--game-cmd $(quote "$GAME_CMD")"; fi
    VAAPI_ARG=
    if [ "$REQUIRE_VAAPI" -eq 1 ]; then VAAPI_ARG="--require-vaapi"; fi
    DISPLAY_ARG=
    if [ -n "$DISPLAY_NUM" ]; then DISPLAY_ARG="--display $(quote "$DISPLAY_NUM")"; fi

    desktop_busy=0
    prepared_arg=
    if [ "$MODE" = kms ]; then
        busy=$(remote_exec "$REMOTE" "sh $(quote "$REMOTE_WORK/desktop-ctl.sh") status --user $(quote "$USER_NAME") --card $(quote "${CARD:-/dev/dri/card1}")" || true)
        if printf '%s\n' "$busy" | grep -Eq 'type=(wayland|x11)|greetd\.service: active'; then desktop_busy=1; fi
        if [ "$STOP_GREETD" -eq 1 ]; then
            log "stopping greetd and the graphical session on $REMOTE"
            vt_arg=
            if [ -n "$VT" ]; then vt_arg="--vt $(quote "$VT")"; fi
            remote_exec "$ROOT_REMOTE" "sh $(quote "$REMOTE_WORK/desktop-ctl.sh") stop --user $(quote "$USER_NAME") --card $(quote "${CARD:-/dev/dri/card1}") $vt_arg" \
                || die "could not stop the desktop on $REMOTE"
            DESKTOP_STOPPED=1
            prepared_arg="--desktop-prepared"
        elif [ "$desktop_busy" -eq 1 ] && [ "$DESKTOP_PREPARED" -eq 0 ]; then
            die "desktop is active on $REMOTE; pass --stop-greetd (root SSH to $ROOT_REMOTE) or stop greetd and the user session first"
        fi
    fi

    remote_cmd="cd $(quote "$REMOTE_WORK") && sh ./run-daily.sh --local --mode $(quote "$MODE") $DISPLAY_ARG $CARD_ARG $RENDER_ARG $HOST_ARG $XAUTH_ARG $DOMINUX_ARG $TEST_ARG $FRAMES_ARG $DURATION_ARG $REFRESH_ARG $GAME_ARG $VAAPI_ARG $prepared_arg --run-dir $(quote "$REMOTE_WORK/run") --out-dir $(quote "$REMOTE_WORK/out") --build-dir $(quote "$REMOTE_WORK/build")"
    status=0
    ssh -o BatchMode=yes "$REMOTE" "$remote_cmd" || status=$?
    log "remote evidence kept in $REMOTE:$REMOTE_WORK"
    exit "$status"
fi

# ---- local execution ----
PROJECT=$(CDPATH= cd -- "$DAILY_DIR/../.." && pwd)

if [ -z "$DOMINUX" ]; then
    for candidate in "$PROJECT/dist/standalone/bin/dominux" "$HOME/.local/bin/dominux" "$(command -v dominux 2>/dev/null || true)"; do
        if [ -n "$candidate" ] && [ -x "$candidate" ]; then DOMINUX=$candidate; break; fi
    done
fi
[ -n "$DOMINUX" ] || die "dominux binary not found (pass --dominux PATH, e.g. dist/standalone/bin/dominux)"
case $DOMINUX in
    /*) ;;
    *) DOMINUX=$(command -v "$DOMINUX" 2>/dev/null || true) ;;
esac
[ -n "$DOMINUX" ] && [ -x "$DOMINUX" ] || die "dominux binary is not executable: $DOMINUX"

if [ -z "$RUN_DIR" ]; then
    RUN_DIR=$(mktemp -d "${TMPDIR:-/tmp}/dominux-daily.XXXXXX")
fi
mkdir -p "$RUN_DIR"
[ -n "$OUT_DIR" ] || OUT_DIR="$RUN_DIR/out"
[ -n "$BUILD_DIR" ] || BUILD_DIR="$RUN_DIR/bin"
mkdir -p "$OUT_DIR" "$BUILD_DIR"
export DOMINUX_DAILY_BUILD="$BUILD_DIR"

if [ -z "$USER_NAME" ]; then
    if [ -n "${REMOTE_USER:-}" ]; then USER_NAME=$REMOTE_USER; else USER_NAME=$(id -un); fi
fi

# Choose a free display number when none was supplied.
if [ -z "$DISPLAY_NUM" ]; then
    DISPLAY_NUM=44
    while [ "$DISPLAY_NUM" -lt 100 ]; do
        if [ ! -S "/tmp/.X11-unix/X$DISPLAY_NUM" ] && [ ! -f "/tmp/.X$DISPLAY_NUM-lock" ]; then break; fi
        DISPLAY_NUM=$((DISPLAY_NUM + 1))
    done
    [ "$DISPLAY_NUM" -lt 100 ] || die "no free X display number between 44 and 99"
fi
case $DISPLAY_NUM in ''|*[!0-9]*) die "--display must be a number like :44" ;; esac

if [ "$MODE" = kms ] && [ -z "$CARD" ]; then
    if [ -e /dev/dri/card1 ]; then CARD=/dev/dri/card1
    elif [ -e /dev/dri/card0 ]; then CARD=/dev/dri/card0
    fi
fi
if [ "$MODE" = kms ] && [ -n "$CARD" ] && [ ! -r "$CARD" ]; then
    die "$CARD is not readable by $(id -un); check video/render groups or run from a seat session (dominux doctor)"
fi

log "dominux=$DOMINUX mode=$MODE display=:$DISPLAY_NUM card=${CARD:-auto} run-dir=$RUN_DIR"
log "tests: $TEST_LIST"

if [ "$MODE" = kms ]; then
    busy=$(sh "$DAILY_DIR/desktop-ctl.sh" status --user "$USER_NAME" --card "${CARD:-/dev/dri/card1}" 2>/dev/null || true)
    desktop_busy=0
    if printf '%s\n' "$busy" | grep -Eq 'type=(wayland|x11)|greetd\.service: active'; then desktop_busy=1; fi
    if [ "$desktop_busy" -eq 1 ] && [ "$STOP_GREETD" -eq 0 ] && [ "$DESKTOP_PREPARED" -eq 0 ]; then
        printf '%s\n' "$busy" >&2
        die "greetd or a graphical session is active; stop it first or pass --stop-greetd (sudo/root required). See docs/DAILY-DRIVER.md"
    fi
fi

DESKTOP_STOPPED=0
CURRENT_SESSION_DIR=
CURRENT_SESSION_PID=
cleanup_local() {
    if [ -n "$CURRENT_SESSION_DIR" ] && [ -d "$CURRENT_SESSION_DIR" ]; then
        sh "$DAILY_DIR/sessionctl.sh" stop --run-dir "$CURRENT_SESSION_DIR" --dominux "$DOMINUX" >/dev/null 2>&1 || true
        CURRENT_SESSION_DIR=
    fi
    if [ "$DESKTOP_STOPPED" -eq 1 ]; then
        log "restoring greetd"
        if [ "$(id -u)" -eq 0 ]; then
            sh "$DAILY_DIR/desktop-ctl.sh" start || warn "failed to restart greetd"
        elif have_cmd sudo && sudo -n true 2>/dev/null; then
            sudo -n sh "$DAILY_DIR/desktop-ctl.sh" start || warn "failed to restart greetd"
        else
            warn "could not restart greetd automatically; run: sudo systemctl start greetd"
        fi
    fi
}
trap cleanup_local EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

root_run() {
    if [ "$(id -u)" -eq 0 ]; then
        sh "$DAILY_DIR/desktop-ctl.sh" "$@"
    elif have_cmd sudo && sudo -n true 2>/dev/null; then
        sudo -n sh "$DAILY_DIR/desktop-ctl.sh" "$@"
    else
        die "root is required for desktop-ctl ($*); run as root or configure passwordless sudo, or stop greetd manually"
    fi
}

if [ "$MODE" = kms ] && [ "$STOP_GREETD" -eq 1 ] && [ "$DESKTOP_PREPARED" -eq 0 ]; then
    log "stopping greetd and the graphical session"
    set -- stop --user "$USER_NAME" --card "${CARD:-/dev/dri/card1}"
    if [ -n "$VT" ]; then set -- "$@" --vt "$VT"; fi
    root_run "$@" || die "desktop-ctl stop failed"
    DESKTOP_STOPPED=1
fi

if ! sh "$DAILY_DIR/build-probes.sh" --out "$BUILD_DIR" >"$RUN_DIR/build-probes.log" 2>&1; then
    cat "$RUN_DIR/build-probes.log" >&2
    die "could not build the C probes (see $RUN_DIR/build-probes.log)"
fi
cat "$RUN_DIR/build-probes.log"

SESSION_FAILURES=0
SUMMARY=

run_one_test() {
    test_name=$1
    test_out="$RUN_DIR/$test_name"
    mkdir -p "$test_out" "$OUT_DIR/$test_name"
    session_dir="$RUN_DIR/$test_name/session"
    mkdir -p "$session_dir"
    CURRENT_SESSION_DIR=$session_dir

    set -- start --mode "$MODE" --display "$DISPLAY_NUM" --run-dir "$session_dir" --dominux "$DOMINUX" --wait 30
    if [ -n "$CARD" ]; then set -- "$@" --card "$CARD"; fi
    if [ -n "$RENDER_NODE" ]; then set -- "$@" --render-node "$RENDER_NODE"; fi
    if [ -n "$HOST_DISPLAY" ]; then set -- "$@" --host-display "$HOST_DISPLAY"; fi
    if [ -n "$XAUTH" ]; then set -- "$@" --xauthority "$XAUTH"; fi
    if [ -n "$REFRESH" ]; then set -- "$@" --refresh "$REFRESH"; fi
    if [ "$test_name" = artifacts ]; then set -- "$@" --hw-cursor off; fi

    if ! sh "$DAILY_DIR/sessionctl.sh" "$@" >"$test_out/sessionctl.log" 2>&1; then
        cat "$test_out/sessionctl.log"
        warn "could not start a session for $test_name"
        SUMMARY="$SUMMARY
$test_name FAIL"
        SESSION_FAILURES=$((SESSION_FAILURES + 1))
        CURRENT_SESSION_DIR=
        return 0
    fi
    cat "$test_out/sessionctl.log"
    server_log="$session_dir/state/dominux/dominux.log"

    set -- --display ":$DISPLAY_NUM" --mode "$MODE" --log "$server_log"
    case $test_name in
        vsync)
            set -- "$@" --frames "$FRAMES"
            if [ -n "$REFRESH" ]; then set -- "$@" --refresh "$REFRESH"; fi
            ;;
        gaming)
            set -- "$@" --duration "$DURATION"
            if [ -n "$GAME_CMD" ]; then set -- "$@" --game-cmd "$GAME_CMD"; fi
            ;;
        video)
            set -- "$@" --duration "$DURATION"
            if [ "$REQUIRE_VAAPI" -eq 1 ]; then set -- "$@" --require-vaapi; fi
            ;;
    esac

    log "running test-$test_name"
    status=0
    env DOMINUX_DAILY_DISPLAY=":$DISPLAY_NUM" \
        DOMINUX_DAILY_MODE="$MODE" \
        DOMINUX_DAILY_SERVER_LOG="$server_log" \
        DOMINUX_DAILY_BUILD="$BUILD_DIR" \
        DOMINUX_DAILY_OUT="$OUT_DIR/$test_name" \
        DOMINUX_DAILY_SOCKET="/tmp/.X11-unix/X$DISPLAY_NUM" \
        sh "$DAILY_DIR/test-$test_name.sh" "$@" >"$test_out/test.log" 2>&1 || status=$?
    cat "$test_out/test.log"

    if [ "$status" -eq 0 ]; then
        SUMMARY="$SUMMARY
$test_name PASS"
    elif [ "$status" -eq 77 ]; then
        SUMMARY="$SUMMARY
$test_name SKIP"
    else
        SUMMARY="$SUMMARY
$test_name FAIL"
        SESSION_FAILURES=$((SESSION_FAILURES + 1))
        if [ -f "$server_log" ]; then
            warn "server log tail for $test_name:"
            tail -n 40 "$server_log" >&2 || true
        fi
    fi

    sh "$DAILY_DIR/sessionctl.sh" stop --run-dir "$session_dir" --dominux "$DOMINUX" >>"$test_out/sessionctl.log" 2>&1 || true
    CURRENT_SESSION_DIR=
}

for test_name in $TEST_LIST; do
    run_one_test "$test_name"
done

printf '\n===== DAILY SUMMARY =====\n'
printf '%s\n' "$SUMMARY" | sed '/^$/d'
log "run directory: $RUN_DIR"
log "artifacts: $OUT_DIR"
if [ "$SESSION_FAILURES" -eq 0 ]; then
    exit 0
fi
exit 1
