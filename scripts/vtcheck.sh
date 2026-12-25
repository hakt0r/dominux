#!/bin/sh
# Judge the guest's VT handshake and /dev/vcs1 read from a dominux console log.
#
#   scripts/vtcheck.sh [CONSOLE_LOG]
#
# Success means, after VTPROBE ran, the server logged both "dominux: VT released"
# and "dominux: VT acquired" (src/backend/vt.js), the console actually moved to
# VT 2, and VCSREAD printed a row. On failure it prints the exact mode/state the
# probe saw and exits non-zero.

set -u

CONSOLE=${1:-/tmp/dominux-console.log}
STATUS=0
NUDGE=0

fail() {
    echo "VTCHECK FAIL: $*"
    STATUS=1
}

[ -r "$CONSOLE" ] || { echo "VTCHECK FAIL: cannot read $CONSOLE" >&2; exit 1; }

echo "--- VTPROBE ---"
grep -a '^VTPROBE ' "$CONSOLE" || true
echo "--- VCS ---"
grep -a '^VCSREAD\|^VCSLEN' "$CONSOLE" || true
echo "--- server VT transitions ---"
grep -a 'dominux: VT ' "$CONSOLE" || true

if grep -Fq 'VTPROBE nudge ' "$CONSOLE"; then
    NUDGE=1
fi

grep -Fq 'VTPROBE done' "$CONSOLE" || fail 'VTPROBE never reached done'
grep -Fq 'dominux: VT released' "$CONSOLE" || fail 'server never logged "dominux: VT released"'
grep -Fq 'dominux: VT acquired' "$CONSOLE" || fail 'server never logged "dominux: VT acquired"'
grep -Fq 'VCSREAD ' "$CONSOLE" || fail 'VCSREAD never printed (/dev/vcs1 was not read)'

if ! grep -Fq 'VTPROBE mode ' "$CONSOLE"; then
    fail 'VTPROBE never printed a VT_GETMODE result'
elif ! grep -Fq 'VTPROBE mode mode=1 ' "$CONSOLE"; then
    fail 'the server never claimed VT_PROCESS (VT_GETMODE mode is not 1)'
fi

if grep -Eq 'VTPROBE state (after-2|after-2-nudged) active=2' "$CONSOLE"; then
    echo "vtcheck: VT_ACTIVATE(2) moved the console to VT 2"
else
    fail 'VT_GETSTATE after VT_ACTIVATE(2) never reported active=2'
fi

if [ "$NUDGE" -eq 1 ]; then
    echo "VTCHECK WARN: the kernel's process-directed VT release signal did not reach the server's signalfd"
    echo "VTCHECK WARN: the probe re-sent relsig to the VT-owning thread; the handshake below is"
    echo "VTCHECK WARN: real, but runtime signal ownership is still broken (see the thread masks)."
elif grep -Fq 'VTPROBE relay off' "$CONSOLE"; then
    echo "vtcheck: relay disabled; this run measures kernel signal delivery alone"
fi

if [ "$STATUS" -eq 0 ]; then
    if [ "$NUDGE" -eq 1 ]; then
        echo "VTCHECK PASS (relayed): the server released and re-acquired the VT; /dev/vcs1 is readable"
    else
        echo "VTCHECK PASS: the server released and re-acquired the VT from the kernel signal; /dev/vcs1 is readable"
    fi
else
    echo "VTCHECK FAIL: see the VTPROBE mode/state lines above"
fi
exit "$STATUS"
