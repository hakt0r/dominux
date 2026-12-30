#!/bin/sh
# desktop-ctl.sh — stop or restore the desktop display manager for KMS tests.
#
#   desktop-ctl.sh stop  [--user NAME] [--card /dev/dri/card1] [--vt N] [--dry-run]
#   desktop-ctl.sh start [--dry-run]
#   desktop-ctl.sh status [--user NAME] [--card /dev/dri/card1]
#
# `stop` stops greetd and terminates the user's graphical (wayland/x11) logind
# sessions, then waits until the DRM card has no holders. It never runs a broad
# pkill and never terminates remote (SSH) sessions. Run it as root.

set -eu

TAG=desktop-ctl
USER_NAME=${SUDO_USER:-$(id -un)}
CARD=/dev/dri/card1
VT=
DRY_RUN=0

log() { printf '%s: %s\n' "$TAG" "$*"; }
warn() { printf '%s: WARN: %s\n' "$TAG" "$*" >&2; }
die() { printf '%s: %s\n' "$TAG" "$*" >&2; exit 1; }

usage() {
    sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//'
    exit "${1:-0}"
}

cmd=${1:-}
[ $# -gt 0 ] && shift
case $cmd in
    stop|start|status) ;;
    -h|--help|help) usage 0 ;;
    *) usage 1 ;;
esac

while [ $# -gt 0 ]; do
    case $1 in
        --user) [ $# -ge 2 ] || die "--user needs a value"; USER_NAME=$2; shift 2 ;;
        --card) [ $# -ge 2 ] || die "--card needs a value"; CARD=$2; shift 2 ;;
        --vt) [ $# -ge 2 ] || die "--vt needs a value"; VT=$2; shift 2 ;;
        --dry-run) DRY_RUN=1; shift ;;
        -h|--help) usage 0 ;;
        *) die "unknown argument: $1" ;;
    esac
done

run_cmd() {
    if [ "$DRY_RUN" -eq 1 ]; then
        printf '%s: dry-run: %s\n' "$TAG" "$*"
        return 0
    fi
    "$@"
}

require_root() {
    [ "$DRY_RUN" -eq 1 ] && return 0
    [ "$(id -u)" -eq 0 ] || die "must run as root (sudo or ssh root@host)"
}

greetd_active() {
    command -v systemctl >/dev/null 2>&1 || return 1
    systemctl is-active --quiet greetd.service 2>/dev/null
}

graphical_sessions() {
    command -v loginctl >/dev/null 2>&1 || return 0
    loginctl list-sessions --no-legend 2>/dev/null | while read -r id rest; do
        [ -n "$id" ] || continue
        name=$(loginctl show-session "$id" -p Name --value 2>/dev/null || true)
        [ "$name" = "$USER_NAME" ] || continue
        type=$(loginctl show-session "$id" -p Type --value 2>/dev/null || true)
        remote=$(loginctl show-session "$id" -p Remote --value 2>/dev/null || true)
        [ "$remote" = "yes" ] && continue
        case $type in
            wayland|x11) printf '%s\n' "$id" ;;
        esac
    done
}

card_holders() {
    [ -e "$CARD" ] || return 0
    command -v fuser >/dev/null 2>&1 || return 0
    fuser "$CARD" 2>/dev/null | awk '{ for (i = 1; i <= NF; i++) if ($i ~ /^[0-9]+$/) print $i }' || true
}

wait_card_free() {
    [ -e "$CARD" ] || return 0
    command -v fuser >/dev/null 2>&1 || { warn "fuser missing; cannot verify $CARD holders"; return 0; }
    waited=0
    while [ "$waited" -lt 50 ]; do
        holders=$(card_holders)
        [ -z "$holders" ] && return 0
        sleep 0.2
        waited=$((waited + 1))
    done
    holders=$(card_holders)
    if [ -n "$holders" ]; then
        warn "$CARD is still held by pid(s): $holders"
        fuser -v "$CARD" 2>&1 >&2 || true
        return 1
    fi
    return 0
}

do_stop() {
    require_root
    if greetd_active; then
        log "stopping greetd.service"
        run_cmd systemctl stop greetd.service
    else
        log "greetd.service is not active"
    fi

    if command -v loginctl >/dev/null 2>&1; then
        sessions=$(graphical_sessions || true)
        if [ -n "$sessions" ]; then
            for id in $sessions; do
                log "terminating graphical session $id for $USER_NAME"
                run_cmd loginctl terminate-session "$id"
            done
        else
            log "no graphical $USER_NAME session is logged in"
        fi
    fi

    if [ "$DRY_RUN" -eq 0 ]; then
        waited=0
        while [ "$waited" -lt 50 ]; do
            remaining=$(graphical_sessions || true)
            [ -z "$remaining" ] && break
            sleep 0.2
            waited=$((waited + 1))
        done
        remaining=$(graphical_sessions || true)
        if [ -n "$remaining" ]; then
            warn "graphical session(s) still present after terminate: $remaining"
            die "could not terminate the graphical session cleanly"
        fi
        if ! wait_card_free; then
            die "$CARD still has DRM holders; stop the desktop manually and re-run"
        fi
        if [ -n "$VT" ] && command -v chvt >/dev/null 2>&1; then
            log "switching VT to $VT"
            run_cmd chvt "$VT" || warn "chvt $VT failed"
        fi
    fi
    log "desktop stopped; $CARD is free for dominux"
}

do_start() {
    require_root
    if ! command -v systemctl >/dev/null 2>&1; then
        die "systemctl is unavailable; start the display manager by hand"
    fi
    log "starting greetd.service"
    run_cmd systemctl start greetd.service
    if [ "$DRY_RUN" -eq 0 ]; then
        if greetd_active; then
            log "greetd.service is active again"
        else
            die "greetd.service did not become active"
        fi
    fi
}

do_status() {
    if command -v systemctl >/dev/null 2>&1; then
        state=$(systemctl is-active greetd.service 2>/dev/null || true)
        printf 'greetd.service: %s\n' "${state:-unknown}"
    fi
    if command -v loginctl >/dev/null 2>&1; then
        printf 'sessions for %s:\n' "$USER_NAME"
        loginctl list-sessions --no-legend 2>/dev/null | while read -r id rest; do
            name=$(loginctl show-session "$id" -p Name --value 2>/dev/null || true)
            [ "$name" = "$USER_NAME" ] || continue
            type=$(loginctl show-session "$id" -p Type --value 2>/dev/null || true)
            remote=$(loginctl show-session "$id" -p Remote --value 2>/dev/null || true)
            printf '  id=%s type=%s remote=%s\n' "$id" "$type" "$remote"
        done
    fi
    if [ -e "$CARD" ]; then
        holders=$(card_holders || true)
        printf '%s holders: %s\n' "$CARD" "${holders:-none}"
    else
        printf '%s: missing\n' "$CARD"
    fi
}

case $cmd in
    stop) do_stop ;;
    start) do_start ;;
    status) do_status ;;
esac
