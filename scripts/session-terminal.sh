#!/bin/sh
# Test-only terminal payload for the session stage. The real dominux session
# spawns `xterm -e` this script, so the window is a genuine session app in the
# layout; the script reports the host-visible TERM_STARTED marker and then
# hands over to a real interactive shell.

printf 'DOMINUX_MARKER: TERM_STARTED\n' >/dev/console 2>/dev/null || true
printf '\n'
printf '  dominux session \342\200\224 %s@%s\n' "${USER:-root}" "$(hostname 2>/dev/null || uname -n)"
printf '  i3 + the dominux bar, launcher and terminal on one X server\n'
printf '\n'
exec sh -i
