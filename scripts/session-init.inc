# dominux-session: begin
# Test-only hook inserted before the stock smoke client starts. The server and
# its splash are already up; this runs the graphical greeter on that display,
# then attaches i3, the dominux bar and a terminal to the same server. It never
# restarts or stops the server.
SESSION_HOLD=8
if [ -f /etc/dominux-session-hold ]; then
    read SESSION_HOLD < /etc/dominux-session-hold
    [ -n "$SESSION_HOLD" ] || SESSION_HOLD=8
fi
SESSION_TRANSPORT=auto
if [ -f /etc/dominux-session-transport ]; then
    read SESSION_TRANSPORT < /etc/dominux-session-transport
    [ -n "$SESSION_TRANSPORT" ] || SESSION_TRANSPORT=auto
fi
export SESSION_GREETER_TRANSPORT=$SESSION_TRANSPORT

session_fail() {
    mark "FAIL $*"
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then
        wait "$SERVER_PID" 2>/dev/null
        mark "SERVER_STATUS $?"
    fi
    grep -av 'DOMINUX_MARKER' "$LOG" 2>/dev/null | tail -n 80 >"$CONSOLE"
    while :; do
        sleep 60
    done
}

mark "SPLASH_READY"
sleep "$SESSION_HOLD"
mark "SPLASH_HOLD_DONE"

if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    session_fail "server exited during the splash hold"
fi

mark "GREETER_STARTED"
DISPLAY=$DOMINUX_DISPLAY LD_LIBRARY_PATH=/usr/lib/dominux \
    "$JSREX" run /usr/lib/dominux/scripts/session-greeter.js -- --display "$DOMINUX_DISPLAY" \
    >/tmp/greeter.json 2>>"$CONSOLE" &
GREETER_PID=$!

greeter_waited=0
while kill -0 "$GREETER_PID" 2>/dev/null; do
    if ! kill -0 "$SERVER_PID" 2>/dev/null; then
        session_fail "server exited during the greeter"
    fi
    sleep 1
    greeter_waited=$((greeter_waited + 1))
    if [ "$greeter_waited" -ge 180 ]; then
        mark "FAIL greeter did not finish within 180s"
        kill "$GREETER_PID" 2>/dev/null
        break
    fi
done
wait "$GREETER_PID" 2>/dev/null
GREETER_STATUS=$?
GREETER_LINES=$(grep -c . /tmp/greeter.json 2>/dev/null || true)
GREETER_LINE=$(sed -n '1p' /tmp/greeter.json 2>/dev/null || true)
[ -n "$GREETER_LINES" ] || GREETER_LINES=0
mark "GREETER_EXITED $GREETER_STATUS"
mark "GREETER_LINES $GREETER_LINES"
mark "GREETER_RESULT $GREETER_LINE"

case $GREETER_LINE in
    *'"action":"login"'*)
        mark "GREETER_LOGIN $GREETER_LINE"
        ;;
    *)
        session_fail "the greeter did not return a login"
        ;;
esac

mkdir -p /sysroot/dev /sysroot/proc /sysroot/sys /sysroot/tmp
mount_one --bind /dev /sysroot/dev
mount_one --bind /dev/pts /sysroot/dev/pts
mount_one --bind /dev/shm /sysroot/dev/shm
mount_one --bind /proc /sysroot/proc
mount_one --bind /sys /sysroot/sys
mount_one --bind /tmp /sysroot/tmp

mark "SESSION_STARTED"
chroot /sysroot /usr/bin/script -q -c /usr/local/bin/dominux-sessioncheck /dev/null
mark "SESSION_EXITED $?"

while :; do
    sleep 60
done
# dominux-session: end
