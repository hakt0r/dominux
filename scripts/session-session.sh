#!/bin/sh
# Test-only session inside the apps rootfs (staged at
# /usr/local/bin/dominux-sessioncheck). It runs the real `dominux session
# --attach :0 --session dominux`, which starts i3, the dominux bar, the
# dominux launcher daemon, the theme/wallpaper and a real terminal on the X
# server the initramfs already started; it never starts, stops or restarts a
# server. Every stage reports a DOMINUX_MARKER line on the console so the host
# can assert it from the serial log.

set -u

PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
export PATH

export HOME=/root
export USER=root
export LOGNAME=root
export DISPLAY=:0
export TERM=xterm-256color
export XDG_RUNTIME_DIR=/run/user/0
export XDG_CONFIG_HOME=/root/.config
export XDG_STATE_HOME=/root/.local/state
export XDG_CACHE_HOME=/root/.cache
export XDG_DATA_HOME=/root/.local/share
export LIBGL_ALWAYS_SOFTWARE=1
export GALLIUM_DRIVER=llvmpipe
export LD_LIBRARY_PATH=/usr/lib/dominux
export LD_PRELOAD=/usr/lib/dominux/libclockfix.so
export DOMINUX_SHIM=/usr/lib/dominux/libdominux.so.1
export DOMINUX_FONT=/usr/lib/dominux/contrib/bundle/fonts/SauceCodeProNerdFontMono-Regular.ttf
ICD_NAME=lvp_icd.json
if [ -r /etc/dominux-client-icd ]; then
    read ICD_NAME < /etc/dominux-client-icd
    [ -n "$ICD_NAME" ] || ICD_NAME=lvp_icd.json
elif [ -r /etc/dominux.json ]; then
    value=$(sed -n 's/.*"icd"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' /etc/dominux.json | sed -n '1p')
    [ -n "$value" ] && ICD_NAME=$value
fi
export VK_ICD_FILENAMES=/usr/share/vulkan/icd.d/$ICD_NAME
export VK_DRIVER_FILES=$VK_ICD_FILENAMES
# The venus device is not the server's, so it cannot sample the clients'
# dma-bufs. Present from the CPU; the renderers stay on the GPU.
export DOMINUX_PRESENT=putimage

LOG=/var/log/dominux-session.log
SESSION_LOG=/root/.local/state/dominux/dominux.log
DISPLAY_NUMBER=${DISPLAY#:}
BAR_LOG=/root/.local/state/dominux/logs/dominux-${DISPLAY_NUMBER}/bar.log
CONSOLE=/dev/console
SOCKET=/tmp/.X11-unix/X0
CLI=/usr/lib/dominux/tools/dominux.js

mkdir -p /tmp/.X11-unix /var/log "$XDG_RUNTIME_DIR" "$XDG_CONFIG_HOME" "$XDG_STATE_HOME" "$XDG_CACHE_HOME" "$XDG_DATA_HOME" /dev/shm /dev/pts
chmod 1777 /tmp /tmp/.X11-unix 2>/dev/null
chmod 0700 "$XDG_RUNTIME_DIR" 2>/dev/null
: >"$LOG"

mkdir -p /dev/pts
[ -e /dev/ptmx ] || mknod /dev/ptmx c 5 2 2>>"$LOG"
[ -e /dev/tty ] || mknod /dev/tty c 5 0 2>>"$LOG"

mark() {
    echo "DOMINUX_MARKER: $*" >>"$LOG"
    printf 'DOMINUX_MARKER: %s\n' "$*" >"$CONSOLE"
}

fail() {
    mark "FAIL $*"
    grep -av 'DOMINUX_MARKER' "$LOG" "$SESSION_LOG" 2>/dev/null | tail -n 80 >"$CONSOLE"
    sleep 3600
}

mark "SESSION_STAGE $DISPLAY"
( exec 3<>/dev/ptmx ) 2>/tmp/ptmx.err && mark "PTMX_OPEN ok" || mark "PTMX_OPEN failed $(cat /tmp/ptmx.err 2>/dev/null)"
/usr/bin/python3 -c 'import pty,os; m,s=pty.openpty(); print("PTY_OK", os.ttyname(s))' >/tmp/pty-py.out 2>&1
mark "PY_PTY $? $(tr '\n' ' ' </tmp/pty-py.out 2>/dev/null)"

mount -t devpts devpts /dev/pts 2>>"$LOG"
mark "DEVPT_MOUNT $?"
mount -t tmpfs -o mode=1777,nosuid,nodev tmpfs /dev/shm 2>/dev/null
mount -t tmpfs -o mode=0700,nosuid,nodev tmpfs "$XDG_RUNTIME_DIR" 2>/dev/null

[ -S "$SOCKET" ] || fail "no X11 socket at $SOCKET"
[ -x /usr/bin/jsrex ] || fail "no jsrex in the app rootfs"
[ -f "$CLI" ] || fail "no dominux CLI at $CLI (session-stage must stage tools/)"

FONT_OUT=$(/usr/bin/jsrex run /usr/lib/dominux/scripts/session-fontprobe.js 2>>"$LOG")
mark "FONT_PROBE $FONT_OUT"
case $FONT_OUT in
    'font ttf '*) mark "FONT_TTF" ;;
    *)
        grep -av 'DOMINUX_MARKER' "$LOG" | tail -n 20 >"$CONSOLE"
        mark "FAIL the bar fell back to the bitmap font ($FONT_OUT)"
        ;;
esac

mark "SESSION_STARTED"
mkdir -p "$(dirname "$SESSION_LOG")"
: >"$SESSION_LOG"
cd /
DOMINUX_PAM_SERVICE=dominux DOMINUX_PAM_USER=root DOMINUX_PAM_TTY=/dev/tty1 \
    /usr/bin/jsrex run "$CLI" session \
        --attach :0 --session dominux --user root \
        --apps "xterm -fa 'DejaVu Sans Mono' -fs 12 -T 'dominux terminal' -bg '#101010' -fg '#d0d0d0' -e /usr/local/bin/dominux-sessioncheck-terminal" \
        2>&1 | tee -a "$LOG" >"$CONSOLE" &
SESSION_PID=$!
mark "SESSION_PID $SESSION_PID"
bar_line=

wait_window() {
    name=$1
    limit=$2
    min_width=${3:-1}
    waited=0
    while [ "$waited" -lt "$limit" ]; do
        width=$(window_geometry "$name" | sed -n 's/.*Width=\([0-9]*\).*/\1/p')
        [ -n "$width" ] && [ "$width" -ge "$min_width" ] 2>/dev/null && return 0
        kill -0 "$SESSION_PID" 2>/dev/null || return 1
        sleep 1
        waited=$((waited + 1))
    done
    return 1
}

wait_bar_log() {
    waited=0
    while [ "$waited" -lt 40 ]; do
        bar_line=$(grep -m1 'dominux bar: .* top ' "$LOG" "$SESSION_LOG" "$BAR_LOG" 2>/dev/null | tail -n1)
        [ -n "$bar_line" ] && return 0
        kill -0 "$SESSION_PID" 2>/dev/null || return 1
        sleep 1
        waited=$((waited + 1))
    done
    return 1
}

window_geometry() {
    xwininfo -name "$1" 2>/dev/null |
        sed -n 's/^[[:space:]]*\(Absolute upper-left X\|Absolute upper-left Y\|Width\|Height\):[[:space:]]*\([0-9-]*\).*/\1=\2/p' |
        tr '\n' ' '
}

wait_window 'dominux bar' 180 || fail "the dominux bar window never appeared"
mark "WM_READY pid=$SESSION_PID"
wait_bar_log || true
[ -n "$bar_line" ] || bar_line=$(grep -m1 'dominux bar: .* bottom ' "$LOG" "$SESSION_LOG" "$BAR_LOG" 2>/dev/null | tail -n1)
mark "BAR_STARTED"
mark "BAR_LOG ${bar_line:-missing}"
case $bar_line in
    *' wgpu top '*|*' wgpu bottom '*) mark "BAR_BACKEND wgpu" ;;
    *) mark "FAIL the bar did not report the wgpu backend" ;;
esac
mark "BAR_WINDOW $(window_geometry 'dominux bar')"

wait_window 'dominux terminal' 180 50 || fail "the terminal window never appeared"
mark "XTERM_LAUNCHED pid=$SESSION_PID"
# i3 tiles the only window over the whole workspace, which hides the wallpaper.
# Float it so the frame proves the desktop, not just the terminal.
i3-msg '[title="dominux terminal"] floating enable' >/dev/null 2>&1 || true
i3-msg '[title="dominux terminal"] resize set 900 520' >/dev/null 2>&1 || true
i3-msg '[title="dominux terminal"] move position 60 160' >/dev/null 2>&1 || true
sleep 1
mark "TERM_WINDOW $(window_geometry 'dominux terminal')"

I3_SOCKPATH=$(i3 --get-socketpath 2>/dev/null || true)
[ -n "$I3_SOCKPATH" ] || fail "i3 did not publish its IPC socket path"
export I3SOCK=$I3_SOCKPATH
mark "I3_SOCKPATH $I3_SOCKPATH"
sleep 2
i3-msg -t get_tree >/tmp/i3-tree.json 2>>"$LOG"
mark "I3_TREE_READY $(wc -c </tmp/i3-tree.json 2>/dev/null || echo 0) bytes"
mark "SESSION_READY"
mark "THEME_ROOT $(xprop -root _XROOTPMAP_ID 2>&1 | tr '\n' ' ')"
mark "THEME_FEH $(ps -o pid,args 2>/dev/null | grep -c '[f]eh ')"
mark "THEME_CACHE $(ls /root/.cache/dominux 2>&1 | tr '\n' ' ')"
printf 'DOMINUX_MARKER: I3_TREE_B64_BEGIN\n' >"$CONSOLE"
base64 -w0 /tmp/i3-tree.json >"$CONSOLE"
printf '\nDOMINUX_MARKER: I3_TREE_B64_END\n' >"$CONSOLE"

wait "$SESSION_PID"
mark "SESSION_EXITED $?"
sleep 3600
