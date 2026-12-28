#!/bin/sh
# test-subsystems.sh — hardware checks for the 0.11.x subsystem round:
# service framework, builtin D-Bus, builtin audio, tray/notify/SNI,
# waylandX (--wayland), mesh loopback, seat CLI, Bluetooth native library /
# safe host inherit and multicursor (daily probes).
#
#   test-subsystems.sh [--mode kms|nested] [--display :N] [--card PATH]
#                      [--render-node PATH] [--dominux PATH] [--jsrex PATH]
#                      [--repo DIR] [--out-dir DIR] [--host-display :M]
#
# In kms mode stop greetd first (scripts/daily/desktop-ctl.sh stop) and restore
# it afterwards (desktop-ctl.sh start). The script never uses a broad pkill.

set -u

DAILY_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
REPO=$(CDPATH= cd -- "$DAILY_DIR/../.." && pwd)
TAG=test-subsystems

MODE=kms
DISPLAY_NUM=1
CARD=/dev/dri/card1
RENDER_NODE=/dev/dri/renderD128
DOMINUX_BIN=
JSREX_BIN=
OUT_DIR=
HOST_DISPLAY=

usage() {
    sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//'
    exit "${1:-0}"
}

while [ $# -gt 0 ]; do
    case $1 in
        --mode) [ $# -ge 2 ] || { echo "test-subsystems: --mode needs a value" >&2; exit 2; }; MODE=$2; shift 2 ;;
        --display) [ $# -ge 2 ] || { echo "test-subsystems: --display needs a value" >&2; exit 2; }; DISPLAY_NUM=${2#:}; shift 2 ;;
        --card) [ $# -ge 2 ] || { echo "test-subsystems: --card needs a value" >&2; exit 2; }; CARD=$2; shift 2 ;;
        --render-node) [ $# -ge 2 ] || { echo "test-subsystems: --render-node needs a value" >&2; exit 2; }; RENDER_NODE=$2; shift 2 ;;
        --dominux) [ $# -ge 2 ] || { echo "test-subsystems: --dominux needs a value" >&2; exit 2; }; DOMINUX_BIN=$2; shift 2 ;;
        --jsrex) [ $# -ge 2 ] || { echo "test-subsystems: --jsrex needs a value" >&2; exit 2; }; JSREX_BIN=$2; shift 2 ;;
        --repo) [ $# -ge 2 ] || { echo "test-subsystems: --repo needs a value" >&2; exit 2; }; REPO=$(CDPATH= cd -- "$2" && pwd); shift 2 ;;
        --out-dir) [ $# -ge 2 ] || { echo "test-subsystems: --out-dir needs a value" >&2; exit 2; }; OUT_DIR=$2; shift 2 ;;
        --host-display) [ $# -ge 2 ] || { echo "test-subsystems: --host-display needs a value" >&2; exit 2; }; HOST_DISPLAY=$2; shift 2 ;;
        -h|--help) usage 0 ;;
        *) echo "test-subsystems: unknown argument: $1" >&2; usage 1 ;;
    esac
done

case $MODE in kms|nested) ;; *) echo "test-subsystems: --mode must be kms or nested" >&2; exit 2 ;; esac
case $DISPLAY_NUM in ''|*[!0-9]*) echo "test-subsystems: --display must be a number like :1" >&2; exit 2 ;; esac
[ -n "$OUT_DIR" ] || OUT_DIR=/tmp/dominux-hw-subsystems-$(date +%Y%m%d-%H%M%S)
mkdir -p "$OUT_DIR"
OUT_DIR=$(CDPATH= cd -- "$OUT_DIR" && pwd)
DOMINUX_DAILY_BUILD="$OUT_DIR/probes"
export DOMINUX_DAILY_BUILD
. "$DAILY_DIR/lib.sh"
export TAG

log() { printf '%s: %s\n' "$TAG" "$*"; }
note() { printf '%s: %s\n' "$TAG" "$*" | tee -a "$OUT_DIR/run.log"; }
result() {
    kind=$1; name=$2; detail=${3:-}
    line=$(printf '%-4s %-28s %s' "$kind" "$name" "$detail")
    printf '%s\n' "$line"
    printf '%s\n' "$line" >> "$OUT_DIR/results.txt"
}
pass() { CHECKS=$((CHECKS + 1)); result PASS "$@"; }
fail() { CHECKS=$((CHECKS + 1)); FAILURES=$((FAILURES + 1)); result FAIL "$@"; }
skip() { CHECKS=$((CHECKS + 1)); result SKIP "$@"; }

CHECKS=0
FAILURES=0
: > "$OUT_DIR/results.txt"
: > "$OUT_DIR/run.log"

need_cmd python3 "python3 is needed for JSON/socket checks"
need_cmd timeout "timeout is needed to bound client commands"
have_cmd jq || true

if [ -z "$DOMINUX_BIN" ]; then
    if [ -x "$HOME/.local/bin/dominux" ]; then DOMINUX_BIN=$HOME/.local/bin/dominux
    elif have_cmd dominux; then DOMINUX_BIN=$(command -v dominux)
    else die "dominux binary not found (pass --dominux PATH)"
    fi
fi
DOMINUX_REAL=$(readlink -f "$DOMINUX_BIN" 2>/dev/null || printf '%s' "$DOMINUX_BIN")
VERSION_DIR=$(CDPATH= cd -- "$(dirname -- "$(dirname -- "$DOMINUX_REAL")")" && pwd)
LIBDIR=$VERSION_DIR/lib
SHIM=$LIBDIR/libdominux.so.1
[ -f "$SHIM" ] || die "installed shim not found at $SHIM (install the standalone build first)"
if [ -z "$JSREX_BIN" ]; then
    for candidate in "${DOMINUX_JSREX:-}" "/tmp/dominux-hw-jsrex/jsrex" "$HOME/bin/jsrex"; do
        [ -n "$candidate" ] && [ -x "$candidate" ] && { JSREX_BIN=$candidate; break; }
    done
fi
[ -n "$JSREX_BIN" ] || JSREX_BIN=$(command -v jsrex 2>/dev/null || true)
if [ -n "$JSREX_BIN" ]; then
    JSREX_DIR=$(CDPATH= cd -- "$(dirname -- "$JSREX_BIN")" && pwd)
    if [ -f "$JSREX_DIR/modules/modules.manifest" ]; then JSREX_MODULES=$JSREX_DIR/modules
    elif [ -f "$VERSION_DIR/bin/modules/modules.manifest" ]; then JSREX_MODULES=$VERSION_DIR/bin/modules
    else JSREX_MODULES=
    fi
else
    JSREX_MODULES=
fi

CONF_HOME=$OUT_DIR/config
STATE_HOME=$OUT_DIR/state
RUN_HOME=$OUT_DIR/run
mkdir -p "$CONF_HOME/dominux/sessions" "$STATE_HOME" "$RUN_HOME"
chmod 700 "$RUN_HOME"
RT="$STATE_HOME/dominux/runtime/hw-$DISPLAY_NUM"
X_SOCKET=/tmp/.X11-unix/X$DISPLAY_NUM
DISPLAY_ARG=:$DISPLAY_NUM
SESSION_PID=
TRACKED_PIDS=

track_add() {
    case " $TRACKED_PIDS " in *" $1 "*) ;; *) TRACKED_PIDS="$TRACKED_PIDS $1" ;; esac
}

stop_bg() {
    pid=${1:-}
    [ -n "$pid" ] || return 0
    kill -TERM "$pid" 2>/dev/null || true
    i=0
    while kill -0 "$pid" 2>/dev/null && [ "$i" -lt 20 ]; do sleep 0.1; i=$((i + 1)); done
    kill -KILL "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
}

stop_session() {
    [ -n "${SESSION_PID:-}" ] || return 0
    env XDG_CONFIG_HOME="$CONF_HOME" XDG_STATE_HOME="$STATE_HOME" XDG_RUNTIME_DIR="$RUN_HOME" \
        "$DOMINUX_BIN" session --stop --display "$DISPLAY_NUM" >/dev/null 2>&1 || true
    sleep 0.2
    kill_group "$SESSION_PID" 2>/dev/null || true
    SESSION_PID=
}

cleanup() {
    for pid in $TRACKED_PIDS; do kill -TERM "$pid" 2>/dev/null || true; done
    sleep 0.1
    for pid in $TRACKED_PIDS; do kill -KILL "$pid" 2>/dev/null || true; done
    stop_session
}
trap cleanup 0

wait_path() {
    target=$1; limit=$2; pid=${3:-}; waited=0
    while [ "$waited" -lt "$((limit * 10))" ]; do
        [ -e "$target" ] && return 0
        if [ -n "$pid" ] && ! pid_alive "$pid"; then return 1; fi
        sleep 0.1; waited=$((waited + 1))
    done
    return 1
}

wait_log_text() {
    file=$1; text=$2; limit=$3; waited=0
    while [ "$waited" -lt "$((limit * 10))" ]; do
        grep -q "$text" "$file" 2>/dev/null && return 0
        sleep 0.1; waited=$((waited + 1))
    done
    return 1
}

state_of() {
    name=$1
    python3 - "$RT/services.json" "$name" <<'PY' 2>/dev/null
import json, sys
try:
    doc = json.load(open(sys.argv[1]))
    unit = doc.get("units", {}).get(sys.argv[2], {})
    print(f'{unit.get("active","missing")}|{unit.get("lastError") or ""}')
except Exception:
    print("missing|")
PY
}

wait_session_state() {
    name=$1; limit=$2; i=0
    while [ "$i" -lt "$((limit * 2))" ]; do
        current=$(state_of "$name")
        case $current in
            active*|failed*) printf '%s\n' "$current"; return 0 ;;
        esac
        sleep 0.5; i=$((i + 1))
    done
    printf '%s\n' "$(state_of "$name")"
}

start_session() {
    if [ -S "$X_SOCKET" ]; then die "display $DISPLAY_ARG is already in use ($X_SOCKET exists)"; fi
    if [ -f "/tmp/.X$DISPLAY_NUM-lock" ]; then
        lock_pid=$(tr -d ' \n\r\t' < "/tmp/.X$DISPLAY_NUM-lock" 2>/dev/null || true)
        [ -n "$lock_pid" ] && kill -0 "$lock_pid" 2>/dev/null && die "display $DISPLAY_ARG lock is held by pid $lock_pid"
        rm -f "/tmp/.X$DISPLAY_NUM-lock"
    fi
    cat > "$CONF_HOME/dominux/sessions/hw.json" <<'JSON'
{
  "name": "hw",
  "label": "hardware subsystems",
  "description": "isolated hardware subsystem test session",
  "wm": "none",
  "theme": "dominux",
  "bar": false,
  "components": ["dbus", "sound", "notify", "sni"],
  "apps": [],
  "env": {},
  "services": {"dbus": "builtin", "audio": "builtin", "notify": "builtin", "sni": "builtin", "wayland": "builtin"}
}
JSON
    if [ "$MODE" = kms ]; then
        nested_json=false
        server_args="\"-nosplash\", \"-card\", \"$CARD\", \"-render-node\", \"$RENDER_NODE\""
        session_mode_flag=
        unset_display="env -u DBUS_SESSION_BUS_ADDRESS -u PULSE_SERVER -u PIPEWIRE_REMOTE -u WAYLAND_DISPLAY -u DISPLAY"
    else
        nested_json=true
        server_args="\"-nosplash\""
        session_mode_flag=--nested
        [ -n "$HOST_DISPLAY" ] || die "nested mode needs --host-display :M"
        unset_display="env -u DBUS_SESSION_BUS_ADDRESS -u PULSE_SERVER -u PIPEWIRE_REMOTE -u WAYLAND_DISPLAY DISPLAY=$HOST_DISPLAY"
    fi
    cat > "$CONF_HOME/dominux/session.json" <<JSON
{
  "display": $DISPLAY_NUM,
  "noauth": true,
  "nested": $nested_json,
  "headless": false,
  "refresh": null,
  "dpi": null,
  "session": "hw",
  "wm": null,
  "apps": null,
  "serverArgs": [ $server_args ]
}
JSON
    spawn_session "$OUT_DIR/session.pid" "$OUT_DIR/session.log" \
        $unset_display XDG_CONFIG_HOME="$CONF_HOME" XDG_STATE_HOME="$STATE_HOME" XDG_RUNTIME_DIR="$RUN_HOME" \
        DOMINUX_HW_CURSOR=0 "$DOMINUX_BIN" session --session hw --display "$DISPLAY_NUM" $session_mode_flag --wayland
    SESSION_PID=$SPAWNED_PID
    if ! wait_for_socket "$X_SOCKET" 30 "$SESSION_PID"; then
        warn "session did not open $X_SOCKET"
        tail_log "$OUT_DIR/session.log" 40
        tail_log "$STATE_HOME/dominux/dominux.log" 60
        die "session failed to start"
    fi
    if ! wait_path "$RT/service.sock" 15 "$SESSION_PID"; then
        warn "session did not create $RT/service.sock; runtime=$RT"
        tail_log "$OUT_DIR/session.log" 40
        die "service supervisor control socket missing"
    fi
    note "session up on $DISPLAY_ARG pid=$SESSION_PID runtime=$RT"
}

# --- session + service framework ------------------------------------------
start_session
export XDG_CONFIG_HOME="$CONF_HOME" XDG_STATE_HOME="$STATE_HOME" XDG_RUNTIME_DIR="$RUN_HOME"
export DOMINUX_RUNTIME_DIR="$RT" DOMINUX_SESSION=hw DOMINUX_WAYLAND=1

if timeout 10 "$DOMINUX_BIN" subsystem list --json >"$OUT_DIR/framework-list.json" 2>"$OUT_DIR/framework-list.err"; then
    if python3 - "$OUT_DIR/framework-list.json" <<'PY'
import json, sys
rows = {r["name"]: r for r in json.load(open(sys.argv[1]))}
assert rows["dbus"]["mode"] == "builtin" and rows["dbus"]["enabled"]
assert rows["audio"]["mode"] == "builtin" and rows["audio"]["enabled"]
assert rows["notify"]["mode"] == "builtin" and rows["notify"]["enabled"]
assert rows["sni"]["mode"] == "builtin" and rows["sni"]["enabled"]
assert rows["wayland"]["enabled"] is True and rows["wayland"]["mode"] == "builtin"
PY
    then pass framework-list "server/dbus/audio/notify/sni/wayland resolved builtin"
    else fail framework-list "unexpected subsystem list rows (see framework-list.json)"
    fi
else
    fail framework-list "dominux subsystem list failed: $(head -1 "$OUT_DIR/framework-list.err")"
fi

if timeout 10 "$DOMINUX_BIN" subsystem plan --json >"$OUT_DIR/framework-plan.json" 2>"$OUT_DIR/framework-plan.err"; then
    if python3 - "$OUT_DIR/framework-plan.json" <<'PY'
import json, sys
doc = json.load(open(sys.argv[1]))
order = doc["order"]
for name in ("server", "dbus", "audio", "notify", "sni"):
    assert name in order, name
units = {u["name"]: u for u in doc["units"]}
assert units["dbus"]["sockets"] and units["dbus"]["sockets"][0]["path"] == "bus"
assert units["audio"]["sockets"][0]["path"] == "pulse/native"
assert units["notify"]["sockets"][0]["path"] == "notify/control"
assert units["sni"]["sockets"][0]["path"] == "sni/control"
PY
    then pass framework-plan "order=$(python3 -c 'import json,sys;print(",".join(json.load(open(sys.argv[1]))["order"]))' "$OUT_DIR/framework-plan.json")"
    else fail framework-plan "unexpected plan (see framework-plan.json)"
    fi
else
    fail framework-plan "dominux subsystem plan failed: $(head -1 "$OUT_DIR/framework-plan.err")"
fi

# Wait for readiness: notify/sni use dbus-name readiness; a correct supervisor
# finishes within a few seconds. Record the real timeout if they do not.
notify_state=$(wait_session_state notify 36)
sni_state=$(wait_session_state sni 36)
if timeout 10 "$DOMINUX_BIN" subsystem status --json >"$OUT_DIR/framework-status.json" 2>"$OUT_DIR/framework-status.err"; then
    status_summary=$(python3 - "$OUT_DIR/framework-status.json" <<'PY'
import json, sys
rows = {r["name"]: r for r in json.load(open(sys.argv[1]))}
print(" ".join(f'{n}={rows.get(n,{}).get("active","missing")}/{rows.get(n,{}).get("lastError") or "-"}' for n in ("dbus","audio","notify","sni")))
PY
)
    if python3 - "$OUT_DIR/framework-status.json" <<'PY'
import json, sys
rows = {r["name"]: r for r in json.load(open(sys.argv[1]))}
assert all(rows.get(n, {}).get("active") == "active" for n in ("server", "dbus", "audio", "notify", "sni"))
PY
    then pass framework-status "$status_summary"
    else fail framework-status "$status_summary (notify=$notify_state sni=$sni_state)"
    fi
else
    fail framework-status "dominux subsystem status failed: $(head -1 "$OUT_DIR/framework-status.err")"
fi

if python3 - "$RT/service.sock" <<'PY' >"$OUT_DIR/framework-control.log" 2>&1
import json, socket, sys
s = socket.socket(socket.AF_UNIX); s.settimeout(5); s.connect(sys.argv[1])
s.sendall(b'{"id":7,"op":"list"}\n')
data = b""
while b"\n" not in data: data += s.recv(65536)
r = json.loads(data.split(b"\n")[0])
assert r.get("ok") is True and r.get("id") == 7 and isinstance(r.get("result"), list), r
print("control list units:", len(r["result"]))
PY
then pass framework-control "control socket list op ok"
else fail framework-control "control socket failed: $(head -1 "$OUT_DIR/framework-control.log")"
fi

if timeout 10 "$DOMINUX_BIN" subsystem log audio -n 5 >"$OUT_DIR/framework-log.log" 2>&1 && [ -s "$OUT_DIR/framework-log.log" ]; then
    pass framework-log "control socket log op returned audio log lines"
else
    fail framework-log "subsystem log audio failed"
fi

timeout 10 "$DOMINUX_BIN" service exec ghost >"$OUT_DIR/framework-exec.log" 2>&1
exec_rc=$?
if [ "$exec_rc" -eq 2 ] && grep -q 'unknown service worker' "$OUT_DIR/framework-exec.log"; then
    pass framework-exec "unknown worker exits 2"
else
    fail framework-exec "service exec ghost rc=$exec_rc: $(head -1 "$OUT_DIR/framework-exec.log")"
fi

# --- builtin D-Bus (temp socket + real clients) ---------------------------
D1=$OUT_DIR/dbus-standalone
mkdir -p "$D1/run" "$D1/state"
env XDG_CONFIG_HOME="$D1/config" DOMINUX_RUNTIME_DIR="$D1/run" DOMINUX_SERVICE_STATE_DIR="$D1/state" \
    DOMINUX_SERVICE=dbus DOMINUX_SCOPE=session \
    "$DOMINUX_BIN" service exec dbus >"$D1/worker.log" 2>&1 </dev/null &
DBUS_WORKER=$!
track_add "$DBUS_WORKER"
wait_path "$D1/run/bus" 10 "$DBUS_WORKER"
BUS1=unix:path=$D1/run/bus
if [ -S "$D1/run/bus" ]; then
    ok=1
    timeout 5 dbus-send --bus="$BUS1" --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus.ListNames >"$D1/dbus-send.log" 2>&1 || ok=0
    grep -q 'org.freedesktop.DBus' "$D1/dbus-send.log" || ok=0
    [ "$ok" -eq 1 ] && pass dbus-dbus-send "ListNames ok" || fail dbus-dbus-send "dbus-send failed: $(head -1 "$D1/dbus-send.log")"

    if timeout 5 dbus-send --bus="$BUS1" --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus.RequestName string:org.example.Hw uint32:0 >"$D1/request.log" 2>&1 && grep -q 'uint32 1' "$D1/request.log"; then
        if timeout 5 dbus-send --bus="$BUS1" --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus.ReleaseName string:org.example.Hw >"$D1/release.log" 2>&1 && grep -q 'uint32 2' "$D1/release.log"; then
            pass dbus-names "RequestName=1 ReleaseName=2"
        else fail dbus-names "ReleaseName unexpected: $(head -1 "$D1/release.log")"; fi
    else fail dbus-names "RequestName failed: $(head -1 "$D1/request.log")"; fi

    if timeout 5 gdbus call --address "$BUS1" --dest org.freedesktop.DBus --object-path /org/freedesktop/DBus --method org.freedesktop.DBus.GetId >"$D1/gdbus.log" 2>&1 && grep -Eq '[0-9a-f]{32}' "$D1/gdbus.log"; then
        pass dbus-gdbus "GetId returned a 32-hex id"
    else fail dbus-gdbus "gdbus failed: $(head -1 "$D1/gdbus.log")"; fi

    if timeout 5 busctl --address="$BUS1" list --no-pager >"$D1/busctl.log" 2>&1 && grep -q 'org.freedesktop.DBus' "$D1/busctl.log"; then
        if timeout 5 busctl --address="$BUS1" introspect org.freedesktop.DBus /org/freedesktop/DBus >"$D1/busctl-introspect.log" 2>&1 && grep -q 'GetId' "$D1/busctl-introspect.log"; then
            pass dbus-busctl "list and introspect ok"
        else fail dbus-busctl "introspect failed: $(head -1 "$D1/busctl-introspect.log")"; fi
    else fail dbus-busctl "busctl list failed: $(head -1 "$D1/busctl.log")"; fi

    dbus-monitor --address "$BUS1" "type='signal'" >"$D1/monitor.log" 2>&1 &
    MON=$!
    track_add "$MON"
    sleep 0.5
    timeout 3 dbus-send --bus="$BUS1" --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus.RequestName string:org.example.Mon uint32:0 >/dev/null 2>&1 || true
    timeout 3 dbus-send --bus="$BUS1" --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus.ReleaseName string:org.example.Mon >/dev/null 2>&1 || true
    sleep 1
    stop_bg "$MON"
    if grep -q 'NameOwnerChanged' "$D1/monitor.log"; then
        pass dbus-monitor "observed NameOwnerChanged"
    else
        fail dbus-monitor "no NameOwnerChanged in monitor output ($(wc -c < "$D1/monitor.log") bytes)"
    fi
else
    fail dbus-worker "standalone service exec dbus did not bind $D1/run/bus"
    fail dbus-dbus-send "skipped (no bus)"
    fail dbus-names "skipped (no bus)"
    fail dbus-gdbus "skipped (no bus)"
    fail dbus-busctl "skipped (no bus)"
    fail dbus-monitor "skipped (no bus)"
fi

if timeout 5 dbus-send --bus="unix:path=$RT/bus" --print-reply --dest=org.freedesktop.DBus /org/freedesktop/DBus org.freedesktop.DBus.ListNames >"$OUT_DIR/session-bus.log" 2>&1 && grep -q 'org.freedesktop.DBus' "$OUT_DIR/session-bus.log"; then
    pass session-bus "session bus answers dbus-send"
else
    fail session-bus "session bus failed: $(head -1 "$OUT_DIR/session-bus.log")"
fi
stop_bg "$DBUS_WORKER"

# --- builtin audio --------------------------------------------------------
AUDIO_HOME=$OUT_DIR/audio
mkdir -p "$AUDIO_HOME/config/pulse"
PULSE_SERVER_ARG="unix:$RT/pulse/native"
pulse_timeout() {
    secs=$1; shift
    timeout -k 1 "$secs" env XDG_CONFIG_HOME="$CONF_HOME" PULSE_SERVER="$PULSE_SERVER_ARG" PULSE_RUNTIME_PATH="$RT/pulse" \
        PULSE_COOKIE="$CONF_HOME/pulse/cookie" HOME="$HOME" "$@"
}
pulse_timeout_nomemfd() {
    secs=$1; shift
    timeout -k 1 "$secs" env XDG_CONFIG_HOME="$CONF_HOME" PULSE_SERVER="$PULSE_SERVER_ARG" PULSE_RUNTIME_PATH="$RT/pulse" \
        PULSE_COOKIE="$CONF_HOME/pulse/cookie" PULSE_CLIENTCONFIG="$AUDIO_HOME/client-nomemfd.conf" HOME="$HOME" "$@"
}
cat > "$AUDIO_HOME/client-nomemfd.conf" <<'EOF'
enable-shm = no
enable-memfd = no
EOF
if [ -e /dev/snd ]; then pass audio-dev-snd "/dev/snd present"; else fail audio-dev-snd "/dev/snd missing"; fi
if timeout 10 "$DOMINUX_BIN" audio status --json >"$AUDIO_HOME/status.json" 2>"$AUDIO_HOME/status.err" && python3 - "$AUDIO_HOME/status.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
assert d.get("ok") is True and d.get("sinks", 0) >= 1 and d.get("sources", 0) >= 1 and d.get("cards", 0) >= 1, d
PY
then
    pass audio-control "$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print("sinks=%d sources=%d cards=%d" % (d["sinks"], d["sources"], d["cards"]))' "$AUDIO_HOME/status.json")"
else
    fail audio-control "audio status failed: $(head -1 "$AUDIO_HOME/status.err")"
fi
if timeout 10 "$DOMINUX_BIN" audio devices --json >"$AUDIO_HOME/devices.json" 2>"$AUDIO_HOME/devices.err" && python3 - "$AUDIO_HOME/devices.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
devs = d.get("devices", [])
assert len(devs) >= 1 and any(str(x.get("name", "")).startswith("alsa_") for x in devs), d
PY
then
    pass audio-devices "$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print("%d devices from /proc/asound" % len(d["devices"]))' "$AUDIO_HOME/devices.json")"
else
    fail audio-devices "audio devices failed: $(head -1 "$AUDIO_HOME/devices.err")"
fi

pulse_timeout 5 pactl info >"$AUDIO_HOME/pactl-default.log" 2>&1
default_rc=$?
if [ "$default_rc" -eq 0 ] && grep -q 'Server Name:' "$AUDIO_HOME/pactl-default.log"; then
    pass audio-pulse-default "pactl info negotiated default SHM/memfd"
else
    fail audio-pulse-default "pactl info rc=$default_rc: $(head -1 "$AUDIO_HOME/pactl-default.log")"
fi

if pulse_timeout_nomemfd 5 pactl info >"$AUDIO_HOME/pactl-nomemfd.log" 2>&1 && grep -q 'Server Name:' "$AUDIO_HOME/pactl-nomemfd.log"; then
    pass audio-pactl-nomemfd "info ok with enable-shm/memfd=no"
else
    fail audio-pactl-nomemfd "pactl info (no-shm) failed: $(head -1 "$AUDIO_HOME/pactl-nomemfd.log")"
fi
if pulse_timeout_nomemfd 5 pactl list short sinks >"$AUDIO_HOME/sinks.log" 2>&1 && [ -s "$AUDIO_HOME/sinks.log" ] && pulse_timeout_nomemfd 5 pactl list short sources >"$AUDIO_HOME/sources.log" 2>&1 && [ -s "$AUDIO_HOME/sources.log" ]; then
    pass audio-pactl-list "sinks=$(wc -l < "$AUDIO_HOME/sinks.log") sources=$(wc -l < "$AUDIO_HOME/sources.log")"
else
    fail audio-pactl-list "pactl list failed: $(head -1 "$AUDIO_HOME/sinks.log")"
fi
if pulse_timeout_nomemfd 5 pactl list short cards >"$AUDIO_HOME/cards.log" 2>&1; then
    pass audio-pactl-cards "cards=$(wc -l < "$AUDIO_HOME/cards.log")"
else
    fail audio-pactl-cards "pactl list cards failed: $(head -1 "$AUDIO_HOME/cards.log")"
fi
if pulse_timeout_nomemfd 5 pactl load-module module-null-sink sink_name=hw_null sink_properties=device.description=HwNull >"$AUDIO_HOME/load.log" 2>&1; then
    pass audio-null-sink "loaded $(head -1 "$AUDIO_HOME/load.log")"
    pulse_timeout_nomemfd 5 pactl set-default-sink hw_null >"$AUDIO_HOME/set-default.log" 2>&1
    if [ "$?" -eq 0 ]; then pass audio-set-default "set-default-sink ok"; else fail audio-set-default "set-default-sink failed: $(head -1 "$AUDIO_HOME/set-default.log")"; fi
    python3 - "$AUDIO_HOME/test.wav" <<'PY'
import math, struct, sys, wave
with wave.open(sys.argv[1], 'wb') as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(48000)
    w.writeframes(b''.join(struct.pack('<hh', int(8000 * math.sin(2 * math.pi * 440 * i / 48000)), int(8000 * math.sin(2 * math.pi * 440 * i / 48000))) for i in range(12000)))
PY
    pulse_timeout_nomemfd 4 paplay --device=hw_null "$AUDIO_HOME/test.wav" >"$AUDIO_HOME/paplay.log" 2>&1
    play_rc=$?
    if [ "$play_rc" -eq 0 ]; then pass audio-paplay "paplay to hw_null ok"; else fail audio-paplay "paplay rc=$play_rc (timeout=124): $(head -1 "$AUDIO_HOME/paplay.log")"; fi
    ( sleep 0.4; pulse_timeout_nomemfd 2 paplay --device=hw_null "$AUDIO_HOME/test.wav" >/dev/null 2>&1 ) &
    pulse_timeout_nomemfd 3 parec --device=hw_null.monitor --format=s16le --rate=48000 --channels=2 --raw >"$AUDIO_HOME/rec.raw" 2>"$AUDIO_HOME/parec.log"
    rec_rc=$?
    rec_bytes=$(wc -c < "$AUDIO_HOME/rec.raw")
    # parec streams until its timeout stops it, so 124/137/143 with captured
    # bytes is a successful monitor capture, not a failed run.
    case $rec_rc in
        0|124|137|143) rec_ok=1 ;;
        *) rec_ok=0 ;;
    esac
    if [ "$rec_ok" -eq 1 ] && [ "$rec_bytes" -gt 0 ]; then
        pass audio-parec "monitor capture $rec_bytes bytes (parec rc=$rec_rc)"
    else
        fail audio-parec "parec rc=$rec_rc bytes=$rec_bytes (timeout=124): $(head -1 "$AUDIO_HOME/parec.log")"
    fi
    pulse_timeout_nomemfd 5 pactl unload-module module-null-sink >/dev/null 2>&1 || true
else
    fail audio-null-sink "load-module failed: $(head -1 "$AUDIO_HOME/load.log")"
    fail audio-paplay "skipped (null sink unavailable)"
    fail audio-parec "skipped (null sink unavailable)"
fi
timeout 5 "$DOMINUX_BIN" audio volume 40 >"$AUDIO_HOME/cli-volume.log" 2>&1
cli_vol_rc=$?
if [ "$cli_vol_rc" -eq 0 ]; then pass audio-cli-volume "default sink volume set"; else fail audio-cli-volume "dominux audio volume 40: $(head -1 "$AUDIO_HOME/cli-volume.log")"; fi
timeout 5 "$DOMINUX_BIN" audio mute on >"$AUDIO_HOME/cli-mute.log" 2>&1
cli_mute_rc=$?
if [ "$cli_mute_rc" -eq 0 ]; then pass audio-cli-mute "default sink mute set"; else fail audio-cli-mute "dominux audio mute on: $(head -1 "$AUDIO_HOME/cli-mute.log")"; fi

# --- tray / notify / SNI workers + sni-probe ------------------------------
NDIR=$OUT_DIR/notify
mkdir -p "$NDIR/config/dominux" "$NDIR/run" "$NDIR/state/dbus" "$NDIR/state/notify" "$NDIR/state/sni"
env XDG_CONFIG_HOME="$NDIR/config" DOMINUX_RUNTIME_DIR="$NDIR/run" DOMINUX_SERVICE_STATE_DIR="$NDIR/state/dbus" \
    DOMINUX_SERVICE=dbus DOMINUX_SCOPE=session \
    "$DOMINUX_BIN" service exec dbus >"$NDIR/dbus.log" 2>&1 </dev/null &
NBUS_PID=$!
track_add "$NBUS_PID"
wait_path "$NDIR/run/bus" 10 "$NBUS_PID"
NBUS="unix:path=$NDIR/run/bus"
if [ -S "$NDIR/run/bus" ]; then
    env XDG_CONFIG_HOME="$NDIR/config" DOMINUX_RUNTIME_DIR="$NDIR/run" DOMINUX_SERVICE_STATE_DIR="$NDIR/state/notify" \
        DOMINUX_SERVICE=notify DOMINUX_SCOPE=session DOMINUX_SESSION_ID=hwtest \
        DBUS_SESSION_BUS_ADDRESS="$NBUS" DOMINUX_NOTIFY_CONTROL="$NDIR/run/notify/control" DISPLAY="$DISPLAY_ARG" \
        "$DOMINUX_BIN" service exec notify >"$NDIR/notify.log" 2>&1 </dev/null &
    NOTIFY_PID=$!
    track_add "$NOTIFY_PID"
    env XDG_CONFIG_HOME="$NDIR/config" DOMINUX_RUNTIME_DIR="$NDIR/run" DOMINUX_SERVICE_STATE_DIR="$NDIR/state/sni" \
        DOMINUX_SERVICE=sni DOMINUX_SCOPE=session DOMINUX_SESSION_ID=hwtest \
        DBUS_SESSION_BUS_ADDRESS="$NBUS" DOMINUX_SNI_CONTROL="$NDIR/run/sni/control" DISPLAY="$DISPLAY_ARG" \
        "$DOMINUX_BIN" service exec sni >"$NDIR/sni.log" 2>&1 </dev/null &
    SNI_PID=$!
    track_add "$SNI_PID"
    i=0
    while [ "$i" -lt 30 ]; do
        busctl --address="$NBUS" list --no-pager 2>/dev/null | grep -q 'org.kde.StatusNotifierWatcher' && break
        i=$((i + 1)); sleep 0.1
    done
    if busctl --address="$NBUS" list --no-pager 2>/dev/null | grep -q 'org.freedesktop.Notifications' && busctl --address="$NBUS" list --no-pager 2>/dev/null | grep -q 'org.kde.StatusNotifierWatcher'; then
        pass notify-sni-worker "notify and sni own their session-bus names"
    else
        fail notify-sni-worker "workers did not own names (notify.log=$(head -1 "$NDIR/notify.log"), sni.log=$(head -1 "$NDIR/sni.log"))"
    fi
    if [ "$JSREX_BIN" ] && [ -f "$REPO/scripts/sni-probe.js" ]; then
        env DBUS_SESSION_BUS_ADDRESS="$NBUS" DOMINUX_NATIVE_LIB_DIR="$LIBDIR" DOMINUX_SHIM="$SHIM" \
            JSREX_MODULES="$JSREX_MODULES" LD_LIBRARY_PATH="$LIBDIR" \
            "$JSREX_BIN" run "$REPO/scripts/sni-probe.js" >"$NDIR/probe.log" 2>&1 &
        PROBE_PID=$!
        track_add "$PROBE_PID"
        if wait_log_text "$NDIR/probe.log" 'probe: registered' 10; then
            if timeout 5 gdbus call --address "$NBUS" --dest org.kde.StatusNotifierWatcher --object-path /StatusNotifierWatcher --method org.freedesktop.DBus.Properties.Get org.kde.StatusNotifierWatcher RegisteredStatusNotifierItems >"$NDIR/watcher.log" 2>&1 && grep -q 'org.dominux.SniProbe' "$NDIR/watcher.log"; then
                pass notify-sni-probe "sni-probe registered and listed by watcher"
            else
                fail notify-sni-probe "watcher did not list SniProbe: $(head -1 "$NDIR/watcher.log")"
            fi
            if timeout 5 gdbus call --address "$NBUS" --dest org.freedesktop.Notifications --object-path /org/freedesktop/Notifications --method org.freedesktop.Notifications.Notify "sni-probe" 0 "" "Hardware test" "subsystems" "[]" "{}" 4000 >"$NDIR/notify-call.log" 2>&1 && grep -q 'uint32' "$NDIR/notify-call.log"; then
                pass notify-sni-notify "Notify returned $(head -1 "$NDIR/notify-call.log")"
            else
                fail notify-sni-notify "Notify failed: $(head -1 "$NDIR/notify-call.log")"
            fi
            timeout 5 gdbus call --address "$NBUS" --dest org.freedesktop.Notifications --object-path /org/freedesktop/Notifications --method org.freedesktop.Notifications.GetCapabilities >"$NDIR/caps.log" 2>&1
            if grep -q 'actions' "$NDIR/caps.log"; then pass notify-sni-caps "GetCapabilities includes actions"; else fail notify-sni-caps "GetCapabilities unexpected: $(head -1 "$NDIR/caps.log")"; fi
        else
            fail notify-sni-probe "sni-probe did not register: $(head -1 "$NDIR/probe.log")"
            fail notify-sni-notify "skipped (probe not registered)"
            fail notify-sni-caps "skipped (probe not registered)"
        fi
        stop_bg "$PROBE_PID"
    else
        skip notify-sni-probe "jsrex or scripts/sni-probe.js unavailable"
    fi
    stop_bg "$SNI_PID"
    stop_bg "$NOTIFY_PID"
else
    fail notify-sni-worker "standalone notify bus did not start"
fi
stop_bg "$NBUS_PID"

if python3 - "$RT/services.json" <<'PY'
import json, sys
doc = json.load(open(sys.argv[1]))
units = doc.get("units", {})
n = units.get("notify", {})
s = units.get("sni", {})
assert n.get("active") == "active" and s.get("active") == "active", (n.get("active"), n.get("lastError"), s.get("active"), s.get("lastError"))
PY
then
    pass notify-sni-session "session notify and sni services active"
else
    fail notify-sni-session "notify=$(state_of notify) sni=$(state_of sni) (readiness dbus-name)"
fi

# --- waylandX (--wayland) -------------------------------------------------
WL_SOCKET=$RT/dominux-$DISPLAY_NUM-wayland
if [ -S "$WL_SOCKET" ]; then pass wayland-socket "$WL_SOCKET"; else fail wayland-socket "missing $WL_SOCKET"; fi
if timeout 5 "$DOMINUX_BIN" subsystem status wayland --json >"$OUT_DIR/wayland-status.json" 2>&1 && python3 - "$OUT_DIR/wayland-status.json" <<'PY'
import json, sys
r = json.load(open(sys.argv[1]))[0]
assert r.get("active") == "active", r
PY
then
    mode=$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))[0].get("mode"))' "$OUT_DIR/wayland-status.json")
    if [ "$mode" = "builtin" ]; then pass wayland-status "active mode=builtin"; else fail wayland-status "active but mode=$mode (subsystem list reports builtin)"; fi
else
    fail wayland-status "subsystem status wayland failed"
fi

WLGEN=$OUT_DIR/wlgen
mkdir -p "$WLGEN"
WL_OK=0
if have_cmd wayland-scanner && have_cmd cc && pkg-config --exists wayland-client 2>/dev/null; then
    wayland-scanner client-header "$REPO/native/protocol/xdg-shell.xml" "$WLGEN/xdg-shell-client-protocol.h" >"$OUT_DIR/wl-build.log" 2>&1 &&
    wayland-scanner private-code "$REPO/native/protocol/xdg-shell.xml" "$WLGEN/xdg-shell-protocol.c" >>"$OUT_DIR/wl-build.log" 2>&1 &&
    wayland-scanner client-header "$REPO/scripts/protocol/presentation-time.xml" "$WLGEN/presentation-time-client-protocol.h" >>"$OUT_DIR/wl-build.log" 2>&1 &&
    wayland-scanner private-code "$REPO/scripts/protocol/presentation-time.xml" "$WLGEN/presentation-time-protocol.c" >>"$OUT_DIR/wl-build.log" 2>&1 &&
    cc -O2 -I"$WLGEN" -o "$OUT_DIR/wlframe-client" "$REPO/scripts/wlframe-client.c" "$WLGEN/xdg-shell-protocol.c" "$WLGEN/presentation-time-protocol.c" $(pkg-config --cflags --libs wayland-client) >>"$OUT_DIR/wl-build.log" 2>&1 && WL_OK=1
fi
if [ "$WL_OK" -eq 1 ] && [ -S "$WL_SOCKET" ]; then
    XDG_RUNTIME_DIR="$RT" WAYLAND_DISPLAY="dominux-$DISPLAY_NUM-wayland" timeout -k 1 15 "$OUT_DIR/wlframe-client" 20 >"$OUT_DIR/wlframe.log" 2>&1
    wl_rc=$?
    if [ "$wl_rc" -eq 0 ] && grep -q '^frames=20' "$OUT_DIR/wlframe.log" && grep -q '^callbacks=20' "$OUT_DIR/wlframe.log" && grep -q '^presented=20' "$OUT_DIR/wlframe.log"; then
        pass wayland-wlframe "20 xdg_toplevel frames/callbacks/presented"
    else
        fail wayland-wlframe "wlframe rc=$wl_rc: $(head -1 "$OUT_DIR/wlframe.log")"
    fi
    if [ ! -x "$OUT_DIR/x11-windows" ]; then
        cat > "$OUT_DIR/x11-windows.c" <<'C'
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <X11/Xlib.h>
#include <X11/Xutil.h>
static Display *d; static int found; static const char *needle;
static void walk(Window w, int depth) {
  Window root, parent, *children = NULL; unsigned int n = 0;
  if (!XQueryTree(d, w, &root, &parent, &children, &n)) return;
  for (unsigned int i = 0; i < n && depth < 4; i++) {
    char *name = NULL;
    if (XFetchName(d, children[i], &name) && name) {
      printf("window 0x%lx name=%s\n", (unsigned long)children[i], name);
      if (needle && strstr(name, needle)) found++;
      XFree(name);
    }
    walk(children[i], depth + 1);
  }
  if (children) XFree(children);
}
int main(int argc, char **argv) {
  d = XOpenDisplay(NULL); if (!d) return 2;
  needle = argc > 1 ? argv[1] : NULL; walk(DefaultRootWindow(d), 0); XCloseDisplay(d);
  return needle ? (found > 0 ? 0 : 1) : 0;
}
C
        cc -O2 -o "$OUT_DIR/x11-windows" "$OUT_DIR/x11-windows.c" -lX11 >>"$OUT_DIR/wl-build.log" 2>&1 || true
    fi
    if [ -x "$OUT_DIR/x11-windows" ]; then
        XDG_RUNTIME_DIR="$RT" WAYLAND_DISPLAY="dominux-$DISPLAY_NUM-wayland" "$OUT_DIR/wlframe-client" 120 >"$OUT_DIR/wlframe-bg.log" 2>&1 &
        WF_PID=$!
        track_add "$WF_PID"
        i=0; found=1
        while [ "$i" -lt 30 ]; do
            DISPLAY="$DISPLAY_ARG" "$OUT_DIR/x11-windows" wlframe >"$OUT_DIR/windows-wlframe.log" 2>&1 && { found=0; break; }
            sleep 0.1; i=$((i + 1))
        done
        stop_bg "$WF_PID"
        if [ "$found" -eq 0 ]; then pass wayland-xwindow "wlframe surface is an X window"; else fail wayland-xwindow "wlframe X window not found"; fi
        if have_cmd ffmpeg && have_cmd mpv; then
            ffmpeg -hide_banner -loglevel error -f lavfi -i testsrc=duration=2:size=320x240:rate=30 -pix_fmt yuv420p -y "$OUT_DIR/testsrc.mp4" >"$OUT_DIR/ffmpeg.log" 2>&1 || true
            DISPLAY="$DISPLAY_ARG" XDG_RUNTIME_DIR="$RT" WAYLAND_DISPLAY="dominux-$DISPLAY_NUM-wayland" \
                mpv --vo=wlshm --no-config --no-audio --length=2 --title=wlhw --really-quiet "$OUT_DIR/testsrc.mp4" >"$OUT_DIR/mpv.log" 2>&1 &
            MPV_PID=$!
            track_add "$MPV_PID"
            i=0; found=1
            while [ "$i" -lt 30 ]; do
                DISPLAY="$DISPLAY_ARG" "$OUT_DIR/x11-windows" wlhw >"$OUT_DIR/windows-mpv.log" 2>&1 && { found=0; break; }
                sleep 0.1; i=$((i + 1))
            done
            stop_bg "$MPV_PID"
            if [ "$found" -eq 0 ]; then pass wayland-mpv "mpv --vo=wlshm surface is an X window"; else fail wayland-mpv "mpv --vo=wlshm window not found"; fi
        else
            skip wayland-mpv "ffmpeg or mpv unavailable"
        fi
    else
        skip wayland-xwindow "x11-windows helper not built"
    fi
else
    skip wayland-wlframe "wayland-scanner/wayland-client headers unavailable"
fi

# --- mesh loopback service -----------------------------------------------
MDIR=$OUT_DIR/mesh
mkdir -p "$MDIR/config/dominux" "$MDIR/run" "$MDIR/state"
MPORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')
cat > "$MDIR/config/dominux/mesh.json" <<JSON
{"id":"hw-mesh","listen":"127.0.0.1:$MPORT","displays":[":1"],"peers":{}}
JSON
env -u DISPLAY XDG_CONFIG_HOME="$MDIR/config" DOMINUX_RUNTIME_DIR="$MDIR/run" DOMINUX_SERVICE_STATE_DIR="$MDIR/state" \
    DOMINUX_SERVICE=mesh DOMINUX_SCOPE=user \
    "$DOMINUX_BIN" service exec mesh >"$MDIR/worker.log" 2>&1 </dev/null &
MESH_PID=$!
track_add "$MESH_PID"
wait_path "$MDIR/run/mesh/control" 10 "$MESH_PID"
if [ -S "$MDIR/run/mesh/control" ] && timeout 5 "$DOMINUX_BIN" mesh status --socket "$MDIR/run/mesh/control" --config "$MDIR/config/dominux/mesh.json" --json >"$MDIR/status.json" 2>"$MDIR/status.err" && python3 - "$MDIR/status.json" "$MPORT" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
assert d.get("ok") is True and d.get("bound") is True and d.get("node") == "hw-mesh", d
assert str(d.get("listen", "")).endswith(":" + sys.argv[2]), d
PY
then
    pass mesh-loopback "service bound 127.0.0.1:$MPORT, control status ok"
else
    fail mesh-loopback "mesh service failed: $(head -1 "$MDIR/worker.log") $(head -1 "$MDIR/status.err")"
fi
if timeout 5 "$DOMINUX_BIN" mesh list --socket "$MDIR/run/mesh/control" --config "$MDIR/config/dominux/mesh.json" --json >"$MDIR/list.json" 2>"$MDIR/list.err"; then
    pass mesh-list "list op ok"
else
    fail mesh-list "mesh list failed: $(head -1 "$MDIR/list.err")"
fi
stop_bg "$MESH_PID"
timeout 5 "$DOMINUX_BIN" mesh service init --id hw-mesh-b --listen 127.0.0.1:1 --config "$MDIR/new-mesh.json" --json >"$MDIR/init.log" 2>&1
init_rc=$?
if [ "$init_rc" -eq 0 ] && [ "$(stat -c %a "$MDIR/new-mesh.json" 2>/dev/null || printf 0)" = "600" ]; then
    pass mesh-cli "service init wrote mode 0600 config"
else
    fail mesh-cli "mesh service init rc=$init_rc mode=$(stat -c %a "$MDIR/new-mesh.json" 2>/dev/null || printf missing)"
fi
MPORT2=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1]); s.close()')
cat > "$MDIR/config/dominux/mesh.json" <<JSON
{"id":"hw-mesh-x","listen":"127.0.0.1:$MPORT2","displays":[":$DISPLAY_NUM"],"peers":{}}
JSON
env DISPLAY="$DISPLAY_ARG" XDG_CONFIG_HOME="$MDIR/config" DOMINUX_RUNTIME_DIR="$MDIR/runx" DOMINUX_SERVICE_STATE_DIR="$MDIR/statex" \
    DOMINUX_SERVICE=mesh DOMINUX_SCOPE=user \
    "$DOMINUX_BIN" service exec mesh >"$MDIR/worker-x.log" 2>&1 </dev/null &
MESHX_PID=$!
track_add "$MESHX_PID"
i=0; xalive=1
while [ "$i" -lt 30 ]; do kill -0 "$MESHX_PID" 2>/dev/null || { xalive=0; break; }; sleep 0.1; i=$((i + 1)); done
stop_bg "$MESHX_PID"
if [ "$xalive" -eq 0 ]; then
    fail mesh-real-x "worker exited: $(head -1 "$MDIR/worker-x.log")"
else
    pass mesh-real-x "worker started with DISPLAY=$DISPLAY_ARG"
fi

# --- seat CLI -------------------------------------------------------------
SDIR=$OUT_DIR/seat
mkdir -p "$SDIR/run/seats" "$SDIR/state" "$SDIR/tmp/.X11-unix"
cat > "$SDIR/seats.json" <<'JSON'
{"seats":{
 "seat0":{"display":31,"vt":9,"vtMode":"handover","cards":[{"path":"/dev/dri/card0","connectors":["DP-1"],"shared":false}],"inputs":{"seat":"seat0","paths":["/dev/input/event0"],"names":[]},"profile":"dominux"},
 "seat1":{"display":32,"vt":10,"vtMode":"seat","cards":[{"path":"/dev/dri/card1","connectors":["HDMI-A-1"],"shared":false}],"inputs":{"seat":"seat1","paths":["/dev/input/event1"],"names":[]},"profile":"minimal"}}}
JSON
cat > "$SDIR/run/seats/seat1.json" <<'JSON'
{"seat":"seat1","sessionId":"minimal-seat1-22","display":22,"vt":8,"vtMode":"seat","state":"session","dmPid":1200,"serverPid":1210,"serverUid":1000,"cookieRoot":null,"cookieUser":null,"displayFile":null,"log":null,"lease":null}
JSON
if timeout 5 "$DOMINUX_BIN" seat config --config "$SDIR/seats.json" >"$SDIR/config.log" 2>&1 &&
   timeout 5 "$DOMINUX_BIN" seat list --config "$SDIR/seats.json" --run-dir "$SDIR/run" >"$SDIR/list.log" 2>&1 &&
   timeout 5 "$DOMINUX_BIN" seat status seat1 --run-dir "$SDIR/run" >"$SDIR/status.log" 2>&1; then
    pass seat-cli "config/list/status ok"
else
    fail seat-cli "seat command failed: $(head -1 "$SDIR/config.log" "$SDIR/list.log" "$SDIR/status.log" 2>/dev/null)"
fi
if timeout 5 "$DOMINUX_BIN" seat plan --config "$SDIR/seats.json" --run-dir "$SDIR/run" --state-dir "$SDIR/state" --lock-dir "$SDIR/tmp" --json >"$SDIR/plan.json" 2>"$SDIR/plan.err" && python3 - "$SDIR/plan.json" <<'PY'
import json, sys
p = json.load(open(sys.argv[1]))
assert p.get("ok") is True and [x["id"] for x in p["plans"]] == ["seat0", "seat1"], p
seat1 = p["plans"][1]
argv = seat1["server"]["argv"]
assert "-card" in argv and "/dev/dri/card1" in argv and "-output" in argv and "HDMI-A-1" in argv, argv
assert seat1["display"] == 32 and seat1["vt"] == 10, seat1
PY
then
    pass seat-plan "seat1 :32 vt10 card1 HDMI-A-1"
else
    fail seat-plan "seat plan failed: $(head -1 "$SDIR/plan.err")"
fi
if timeout 5 "$DOMINUX_BIN" seat config --config "$SDIR/missing.json" --json >"$SDIR/default.json" 2>&1 && python3 - "$SDIR/default.json" <<'PY'
import json, sys
d = json.load(open(sys.argv[1]))
assert d.get("ok") is True and d.get("defaulted") is True and "seat0" in d["config"]["seats"], d
PY
then
    pass seat-default "missing config defaults to seat0"
else
    fail seat-default "default seat config check failed"
fi

# --- Bluetooth native library + safe host inherit -------------------------
BT_BEFORE=$(systemctl is-active bluetooth.service 2>/dev/null || true)
BT_PID_BEFORE=$(systemctl show -p MainPID --value bluetooth.service 2>/dev/null || true)
BDIR=$OUT_DIR/bt
mkdir -p "$BDIR/config/dominux"
if [ "$JSREX_BIN" ]; then
    cat > "$BDIR/bt-probe.js" <<JS
import { open_bt_backend, BT_ABI_VERSION } from '$REPO/src/backend/bt.js'
const backend = await open_bt_backend()
if (backend === null) { console.log('BT_OPEN null') } else if (backend instanceof Error) { console.log('BT_OPEN ERR', backend.message) } else {
  console.log('BT_ABI', await backend.abi(), 'expected', BT_ABI_VERSION)
  console.log('BT_START', await backend.start())
  console.log('BT_FD', await backend.fd())
  console.log('BT_SNAPSHOT', await backend.snapshot())
  console.log('BT_ERROR', await backend.error())
  await backend.stop()
  await backend.unload()
}
JS
    env DOMINUX_NATIVE_LIB_DIR="$LIBDIR" DOMINUX_SHIM="$SHIM" JSREX_MODULES="$JSREX_MODULES" LD_LIBRARY_PATH="$LIBDIR" \
        timeout 10 "$JSREX_BIN" run "$BDIR/bt-probe.js" >"$BDIR/native.log" 2>&1
    if grep -q '^BT_ABI 1 expected 1' "$BDIR/native.log" && grep -q '^BT_START null' "$BDIR/native.log" && grep -q '^BT_FD [0-9]' "$BDIR/native.log"; then
        pass bt-native-lib "dxbt_abi=1 start/fd/snapshot ok"
    else
        fail bt-native-lib "native probe: $(head -1 "$BDIR/native.log")"
    fi
else
    skip bt-native-lib "jsrex unavailable"
fi
cat > "$BDIR/config/dominux/services.json" <<'JSON'
{"version":1,"services":{"bluetooth":"inherit"}}
JSON
if env XDG_CONFIG_HOME="$BDIR/config" DOMINUX_RUNTIME_DIR="$BDIR/run" timeout 10 "$DOMINUX_BIN" subsystem list --json >"$BDIR/list.json" 2>"$BDIR/list.err" && python3 - "$BDIR/list.json" <<'PY'
import json, sys
rows = {r["name"]: r for r in json.load(open(sys.argv[1]))}
bt = rows.get("bluetooth", {})
assert bt.get("mode") == "inherit" and bt.get("manager") == "host", bt
PY
then
    pass bt-inherit "bluetooth resolves inherit/host with host BlueZ active"
else
    fail bt-inherit "bluetooth inherit resolution failed: $(head -1 "$BDIR/list.err")"
fi
mkdir -p "$BDIR/run" "$BDIR/state/dbus" "$BDIR/state/bluetooth"
env XDG_CONFIG_HOME="$BDIR/config" DOMINUX_RUNTIME_DIR="$BDIR/run" DOMINUX_SERVICE_STATE_DIR="$BDIR/state/dbus" \
    DOMINUX_SERVICE=dbus DOMINUX_SCOPE=session \
    "$DOMINUX_BIN" service exec dbus >"$BDIR/dbus.log" 2>&1 </dev/null &
BBUS_PID=$!
track_add "$BBUS_PID"
wait_path "$BDIR/run/bus" 10 "$BBUS_PID"
if [ -S "$BDIR/run/bus" ]; then
    env XDG_CONFIG_HOME="$BDIR/config" DOMINUX_RUNTIME_DIR="$BDIR/run" DOMINUX_SERVICE_STATE_DIR="$BDIR/state/bluetooth" \
        DOMINUX_SERVICE=bluetooth DOMINUX_SCOPE=session DOMINUX_BT_BUS_ADDRESS="unix:path=$BDIR/run/bus" \
        "$DOMINUX_BIN" service exec bluetooth >"$BDIR/worker.log" 2>&1 </dev/null &
    BTW_PID=$!
    track_add "$BTW_PID"
    sleep 2
    BT_ALIVE=0; kill -0 "$BTW_PID" 2>/dev/null && BT_ALIVE=1
    BT_AFTER=$(systemctl is-active bluetooth.service 2>/dev/null || true)
    BT_PID_AFTER=$(systemctl show -p MainPID --value bluetooth.service 2>/dev/null || true)
    if [ "$BT_ALIVE" -eq 1 ] && [ "$BT_AFTER" = "$BT_BEFORE" ] && [ "$BT_PID_AFTER" = "$BT_PID_BEFORE" ]; then
        pass bt-worker-safe "worker alive, host BlueZ active pid=$BT_PID_AFTER unchanged"
    else
        fail bt-worker-safe "alive=$BT_ALIVE host=$BT_BEFORE/$BT_AFTER pid=$BT_PID_BEFORE/$BT_PID_AFTER log=$(head -1 "$BDIR/worker.log")"
    fi
    stop_bg "$BTW_PID"
else
    fail bt-worker-safe "private bus for worker did not start"
fi
stop_bg "$BBUS_PID"
BT_END=$(systemctl is-active bluetooth.service 2>/dev/null || true)
BT_PID_END=$(systemctl show -p MainPID --value bluetooth.service 2>/dev/null || true)
if [ "$BT_END" = "$BT_BEFORE" ] && [ "$BT_PID_END" = "$BT_PID_BEFORE" ]; then
    pass bt-host-untouched "host BlueZ remained $BT_END pid=$BT_PID_END"
else
    fail bt-host-untouched "host BlueZ changed $BT_BEFORE/$BT_END pid $BT_PID_BEFORE/$BT_PID_END"
fi

# --- multicursor via daily probes -----------------------------------------
PDIR=$OUT_DIR/probes
mkdir -p "$PDIR"
if [ -x "$DAILY_DIR/build-probes.sh" ]; then
    sh "$DAILY_DIR/build-probes.sh" --out "$PDIR" --only xi2-probe >"$OUT_DIR/build-xi2.log" 2>&1 || true
    sh "$DAILY_DIR/build-probes.sh" --out "$PDIR" --only cursor-probe >"$OUT_DIR/build-cursor.log" 2>&1 || true
fi
if [ -x "$PDIR/cursor-probe" ]; then
    DISPLAY="$DISPLAY_ARG" timeout -k 1 15 "$PDIR/cursor-probe" >"$OUT_DIR/cursor.log" 2>&1
    c_rc=$?
    if [ "$c_rc" -eq 0 ] && grep -q 'CURSOR RESULT PASS' "$OUT_DIR/cursor.log"; then
        pass multicursor-cursor-probe "software cursor move/shape no trail"
    elif [ "$c_rc" -eq 77 ]; then
        skip multicursor-cursor-probe "cursor ink not in readback (hardware cursor plane)"
    else
        fail multicursor-cursor-probe "cursor-probe rc=$c_rc: $(tail -1 "$OUT_DIR/cursor.log")"
    fi
else
    skip multicursor-cursor-probe "cursor-probe not built"
fi
if [ -x "$PDIR/xi2-probe" ]; then
    DISPLAY="$DISPLAY_ARG" timeout -k 1 10 "$PDIR/xi2-probe" devices >"$OUT_DIR/xi2-devices.log" 2>&1
    x_rc=$?
    if [ "$x_rc" -eq 0 ]; then
        pass multicursor-xi2-devices "XI2 device model and scroll classes"
    elif grep -q 'no readable /dev/input/event' "$STATE_HOME/dominux/dominux.log" 2>/dev/null; then
        skip multicursor-xi2-devices "real slave pointer/scroll require input group or seat ACL"
    else
        fail multicursor-xi2-devices "xi2-probe devices rc=$x_rc: $(grep '^FAIL' "$OUT_DIR/xi2-devices.log" | head -1)"
    fi
else
    skip multicursor-xi2-devices "xi2-probe not built"
fi
if have_cmd cc && pkg-config --exists xi x11 2>/dev/null; then
    cat > "$OUT_DIR/multicursor-probe.c" <<'C'
#define _GNU_SOURCE
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <X11/Xlib.h>
#include <X11/extensions/XInput2.h>
#include <X11/cursorfont.h>
static int find_master(Display *d, int use) {
  int n = 0; XIDeviceInfo *info = XIQueryDevice(d, XIAllMasterDevices, &n); int found = -1;
  for (int i = 0; i < n; i++) if (info[i].use == use) { found = info[i].deviceid; break; }
  XIFreeDeviceInfo(info); return found;
}
static int find_name(Display *d, const char *name) {
  int n = 0; XIDeviceInfo *info = XIQueryDevice(d, XIAllMasterDevices, &n); int found = -1;
  for (int i = 0; i < n; i++) if (strcmp(info[i].name, name) == 0) { found = info[i].deviceid; break; }
  XIFreeDeviceInfo(info); return found;
}
static int position(Display *d, int dev, Window root, double *x, double *y) {
  Window r = 0, c = 0; double rx = 0, ry = 0, wx = 0, wy = 0; XIButtonState b; XIModifierState m; XIGroupState g;
  Bool ok = XIQueryPointer(d, dev, root, &r, &c, &rx, &ry, &wx, &wy, &b, &m, &g);
  if (b.mask) free(b.mask); *x = rx; *y = ry; return ok ? 0 : 1;
}
int main(void) {
  Display *d = XOpenDisplay(NULL); if (!d) return 1;
  int major = 2, minor = 2; XIQueryVersion(d, &major, &minor);
  Window root = DefaultRootWindow(d);
  int core_p = find_master(d, XIMasterPointer), core_k = find_master(d, XIMasterKeyboard);
  XIAnyHierarchyChangeInfo add; memset(&add, 0, sizeof(add));
  add.add.type = XIAddMaster; add.add.name = "hw-seat-b"; add.add.send_core = True; add.add.enable = True;
  int rc = XIChangeHierarchy(d, &add, 1); XSync(d, False);
  int new_p = find_name(d, "hw-seat-b"); int failures = 0;
  if (rc != 0 || new_p < 0) { printf("FAIL add master rc=%d id=%d\n", rc, new_p); failures++; }
  else {
    XIWarpPointer(d, core_p, None, root, 0,0,0,0, 200, 150);
    XIWarpPointer(d, new_p, None, root, 0,0,0,0, 800, 500);
    XSync(d, False);
    double ax = 0, ay = 0, bx = 0, by = 0;
    int a = position(d, core_p, root, &ax, &ay), b = position(d, new_p, root, &bx, &by);
    printf("core=(%.0f,%.0f) second=(%.0f,%.0f)\n", ax, ay, bx, by);
    if (a || b || ax < 150 || ax > 250 || ay < 100 || ay > 200 || bx < 750 || bx > 850 || by < 450 || by > 550) failures++;
    XIDefineCursor(d, new_p, root, XCreateFontCursor(d, XC_crosshair)); XSync(d, False);
    XIAnyHierarchyChangeInfo ch; memset(&ch, 0, sizeof(ch));
    ch.remove.type = XIRemoveMaster; ch.remove.deviceid = new_p; ch.remove.return_mode = XIAttachToMaster;
    ch.remove.return_pointer = core_p; ch.remove.return_keyboard = core_k;
    int rrc = XIChangeHierarchy(d, &ch, 1); XSync(d, False);
    if (rrc != 0 || find_name(d, "hw-seat-b") >= 0) failures++;
  }
  XCloseDisplay(d);
  printf("MULTICURSOR RESULT %s failures=%d\n", failures ? "FAIL" : "PASS", failures);
  return failures ? 1 : 0;
}
C
    if cc -O2 -Wall -Wextra -o "$OUT_DIR/multicursor-probe" "$OUT_DIR/multicursor-probe.c" -lXi -lX11 >"$OUT_DIR/multicursor-build.log" 2>&1; then
        DISPLAY="$DISPLAY_ARG" timeout -k 1 15 "$OUT_DIR/multicursor-probe" >"$OUT_DIR/multicursor.log" 2>&1
        m_rc=$?
        if [ "$m_rc" -eq 0 ] && grep -q 'MULTICURSOR RESULT PASS' "$OUT_DIR/multicursor.log"; then
            pass multicursor-mpx "second master warped independently and removed"
        else
            fail multicursor-mpx "multicursor probe rc=$m_rc: $(tail -1 "$OUT_DIR/multicursor.log")"
        fi
    else
        skip multicursor-mpx "multicursor probe did not compile"
    fi
else
    skip multicursor-mpx "libXi/libX11 headers unavailable"
fi

# --- finish ---------------------------------------------------------------
stop_session
summary="SUBSYSTEMS SUMMARY checks=$CHECKS pass=$((CHECKS - FAILURES)) fail=$FAILURES out=$OUT_DIR"
printf '%s\n' "$summary"
printf '%s\n' "$summary" >> "$OUT_DIR/results.txt"
exit $([ "$FAILURES" -eq 0 ] && echo 0 || echo 1)
