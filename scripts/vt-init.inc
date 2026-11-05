# dominux-probe: begin
# Test-only hooks inserted before the client starts by scripts/stage-probes.sh.
DOMINUX_SERVER_PID=$SERVER_PID
export DOMINUX_SERVER_PID
if [ -f /usr/lib/dominux/scripts/vcsprobe.js ]; then
    "$JSREX" run /usr/lib/dominux/scripts/vcsprobe.js >>"$CONSOLE" 2>&1
fi
if [ -f /usr/lib/dominux/scripts/vtprobe.js ]; then
    "$JSREX" run /usr/lib/dominux/scripts/vtprobe.js >>"$CONSOLE" 2>&1 &
fi
# The harness holds the client back so the boot view stays on screen long
# enough to capture; stock images have no hold file and are unchanged.
if [ -f /etc/dominux-splash-hold ]; then
    read hold < /etc/dominux-splash-hold
    [ -n "$hold" ] && sleep "$hold"
fi
# dominux-probe: end
