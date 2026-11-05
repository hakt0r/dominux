#!/bin/sh
# Stage the test-only pieces for the full two-stage boot into an unpacked
# initramfs. It edits only build/initramfs, never rootfs/, src/ or tools/.
#
#   scripts/session-stage.sh [STAGE_DIR] [--hold SEC] [--transport MODE]
#
# What it installs, in the initramfs root (outside the chroot):
#   * Linux-PAM and pam_permit at their absolute runtime paths, plus
#     /etc/pam.d/dominux with pam_permit on every stack, so any password logs in;
#   * /etc/passwd and /etc/group with the human account the greeter offers;
#   * the greeter entry wrapper and the font probe under
#     /usr/lib/dominux/scripts/ (src/ is already staged by make-initramfs);
#   * the Nerd Font where src/bar/typeface.js looks, if make-initramfs missed it.
# Inside the app rootfs at /sysroot:
#   * the i3 config (no i3bar block), the session runner and its terminal payload;
#   * the same Nerd Font for the bar.
# Finally it patches /init with scripts/session-init.inc at the stock client
# anchor, leaving the stock server and splash start untouched.

set -eu

PROJECT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
STAGE=${1:-"$PROJECT/build/initramfs"}
[ "$#" -gt 0 ] && shift
HOLD=8
TRANSPORT=auto
CLIENT_ICD=lvp_icd.json

while [ "$#" -gt 0 ]; do
    case $1 in
        --hold)
            [ "$#" -ge 2 ] || { echo "session-stage: --hold needs a value" >&2; exit 1; }
            HOLD=$2
            shift 2
            ;;
        --transport)
            [ "$#" -ge 2 ] || { echo "session-stage: --transport needs a value" >&2; exit 1; }
            TRANSPORT=$2
            shift 2
            ;;
        --client-icd)
            [ "$#" -ge 2 ] || { echo "session-stage: --client-icd needs a value" >&2; exit 1; }
            CLIENT_ICD=$2
            shift 2
            ;;
        *)
            echo "session-stage: unknown argument: $1" >&2
            exit 1
            ;;
    esac
done

case $HOLD in
    ''|*[!0-9]*) echo "session-stage: --hold must be a whole number" >&2; exit 1 ;;
esac
case $TRANSPORT in
    auto|gpu|putimage) ;;
    *) echo "session-stage: --transport must be auto, gpu or putimage" >&2; exit 1 ;;
esac

[ -d "$STAGE" ] || { echo "session-stage: no staging dir at $STAGE" >&2; exit 1; }
[ -f "$STAGE/init" ] || { echo "session-stage: no init at $STAGE/init" >&2; exit 1; }
[ -d "$STAGE/sysroot" ] || { echo "session-stage: $STAGE/sysroot is missing; build with --rootfs" >&2; exit 1; }

PAM_LIB=/usr/lib/x86_64-linux-gnu/libpam.so.0
PAM_MODULE=/usr/lib/x86_64-linux-gnu/security/pam_permit.so
FONT_NAME=SauceCodeProNerdFontMono-Regular.ttf
FONT_SRC="$PROJECT/contrib/bundle/fonts/$FONT_NAME"

[ -f "$PAM_LIB" ] || { echo "session-stage: missing $PAM_LIB" >&2; exit 1; }
[ -f "$PAM_MODULE" ] || { echo "session-stage: missing $PAM_MODULE" >&2; exit 1; }
[ -f "$FONT_SRC" ] || { echo "session-stage: missing $FONT_SRC" >&2; exit 1; }

copy_absolute() {
    src=$1
    dest="$STAGE$src"
    mkdir -p "$(dirname "$dest")"
    cp -L "$src" "$dest"
}

stage_pam() {
    copy_absolute "$PAM_LIB"
    ldd "$PAM_LIB" | sed -n 's/.*=> \(\/[^ ]*\).*/\1/p; s/^[[:space:]]*\(\/[^ ]*\) (.*/\1/p' |
        while IFS= read -r dep; do
            [ -n "$dep" ] && copy_absolute "$dep"
        done
    copy_absolute "$PAM_MODULE"
    mkdir -p "$STAGE/etc/pam.d"
    cat >"$STAGE/etc/pam.d/dominux" <<'EOF'
auth     required pam_permit.so
account  required pam_permit.so
password required pam_permit.so
session  required pam_permit.so
EOF
    chmod 0644 "$STAGE/etc/pam.d/dominux"
}

stage_accounts() {
    cat >"$STAGE/etc/passwd" <<'EOF'
root:x:0:0:root:/root:/bin/sh
dominux:x:1000:1000:dominux:/home/dominux:/bin/sh
EOF
    cat >"$STAGE/etc/group" <<'EOF'
root:x:0:
tty:x:5:
video:x:44:
dominux:x:1000:
EOF
    mkdir -p "$STAGE/home/dominux"
    chmod 0644 "$STAGE/etc/passwd" "$STAGE/etc/group"
}

stage_scripts() {
    mkdir -p "$STAGE/usr/lib/dominux/scripts" "$STAGE/usr/lib/dominux/tools/dm" \
        "$STAGE/sysroot/usr/lib/dominux/scripts"
    cp "$PROJECT/scripts/session-greeter.js" "$STAGE/usr/lib/dominux/scripts/session-greeter.js"
    cp "$PROJECT/scripts/session-fontprobe.js" "$STAGE/usr/lib/dominux/scripts/session-fontprobe.js"
    cp "$PROJECT/scripts/session-fontprobe.js" "$STAGE/sysroot/usr/lib/dominux/scripts/session-fontprobe.js"
    cp "$PROJECT/scripts/session-bar.js" "$STAGE/sysroot/usr/lib/dominux/scripts/session-bar.js"
    # The bar's wgpu texture cannot be sampled by the server as a cross-device
    # venus blob. Shadow only the frame transport: mmap the export and PutImage.
    cp "$PROJECT/scripts/session-bar-present.js" "$STAGE/sysroot/usr/lib/dominux/src/bar/present.js"
    # src/greeter/surface.js and users.js reach these two pure modules; the rest
    # of tools/ is not staged, so copy exactly what the greeter imports.
    cp "$PROJECT/tools/dm/xauth.js" "$STAGE/usr/lib/dominux/tools/dm/xauth.js"
    cp "$PROJECT/tools/dm/users.js" "$STAGE/usr/lib/dominux/tools/dm/users.js"
    chmod 0644 "$STAGE/usr/lib/dominux/scripts/session-greeter.js" \
        "$STAGE/usr/lib/dominux/scripts/session-fontprobe.js" \
        "$STAGE/sysroot/usr/lib/dominux/scripts/session-fontprobe.js" \
        "$STAGE/sysroot/usr/lib/dominux/scripts/session-bar.js" \
        "$STAGE/sysroot/usr/lib/dominux/src/bar/present.js" \
        "$STAGE/usr/lib/dominux/tools/dm/xauth.js" "$STAGE/usr/lib/dominux/tools/dm/users.js"
}

stage_font() {
    for root in "$STAGE" "$STAGE/sysroot"; do
        mkdir -p "$root/usr/lib/dominux/contrib/bundle/fonts"
        cp "$FONT_SRC" "$root/usr/lib/dominux/contrib/bundle/fonts/$FONT_NAME"
    done
}

# The chroot runs the real `dominux session` through jsrex, so it needs the
# whole tools/ tree and the theme/wallpaper assets, not just the greeter's
# modules. The shim also sits at /usr/lib/libdominux.so.1: the CLI derives an
# installed lib dir from /usr/bin/jsrex, and the bar is handed that path.
stage_cli() {
    share="$STAGE/sysroot/usr/lib/dominux"
    rm -rf "$share/tools" "$share/contrib"
    mkdir -p "$share" "$STAGE/sysroot/usr/lib" "$STAGE/sysroot/etc/pam.d"
    cp -R "$PROJECT/tools" "$share/tools"
    cp -R "$PROJECT/contrib" "$share/contrib"
    cp "$PROJECT/native/libdominux.so.1" "$STAGE/sysroot/usr/lib/libdominux.so.1"
    cp "$PROJECT/native/libdominux.so.1" "$STAGE/sysroot/usr/lib/libdominux.so"
    chmod 0755 "$STAGE/sysroot/usr/lib/libdominux.so.1" "$STAGE/sysroot/usr/lib/libdominux.so"
    cp "$STAGE/etc/pam.d/dominux" "$STAGE/sysroot/etc/pam.d/dominux"
    chmod 0644 "$STAGE/sysroot/etc/pam.d/dominux"
    mkdir -p "$STAGE/sysroot/home/dominux"
}

stage_clockfix() {
    cc=${CC:-cc}
    command -v "$cc" >/dev/null 2>&1 || { echo "session-stage: $cc is required for scripts/clockfix.c" >&2; exit 1; }
    "$cc" -shared -fPIC -O2 -Wl,--version-script="$PROJECT/scripts/clockfix.map" \
        -o "$STAGE/usr/lib/dominux/libclockfix.so" "$PROJECT/scripts/clockfix.c"
    cp "$STAGE/usr/lib/dominux/libclockfix.so" "$STAGE/sysroot/usr/lib/dominux/libclockfix.so"
    chmod 0755 "$STAGE/usr/lib/dominux/libclockfix.so" "$STAGE/sysroot/usr/lib/dominux/libclockfix.so"
}

stage_shim_deps() {
    # The shim links WebKitGTK/JavaScriptCore for the launcher popup. The app
    # rootfs predates that dependency, so the chroot cannot dlopen the shim
    # until the missing closure is present. Copy only what the rootfs lacks;
    # every file is already staged in the initramfs root by make-initramfs.
    ldd "$PROJECT/native/libdominux.so.1" |
        sed -n 's/.*=> \(\/[^ ]*\).*/\1/p; s/^[[:space:]]*\(\/[^ ]*\) (.*/\1/p' |
        while IFS= read -r dep; do
            copy_missing_from_stage "$dep"
        done
}

# WebKitGTK spawns its UI/network/GPU helpers out of process. The bar's tray
# menu host creates a webview, so without these binaries the first webview
# aborts the whole bar (SIGABRT) even when no menu is ever opened.
WEBKIT_DIR=/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1

copy_dependency() {
    dep=$1
    [ -n "$dep" ] || return 0
    [ -e "$STAGE/sysroot$dep" ] && return 0
    if [ -e "$STAGE$dep" ]; then
        mkdir -p "$(dirname "$STAGE/sysroot$dep")"
        cp -L "$STAGE$dep" "$STAGE/sysroot$dep"
        return 0
    fi
    [ -e "$dep" ] || return 0
    mkdir -p "$(dirname "$STAGE/sysroot$dep")"
    cp -L "$dep" "$STAGE/sysroot$dep"
}

stage_webkit() {
    [ -d "$WEBKIT_DIR" ] || return 0
    dest="$STAGE/sysroot$WEBKIT_DIR"
    mkdir -p "$dest"
    for helper in WebKitNetworkProcess WebKitWebProcess WebKitGPUProcess; do
        [ -f "$WEBKIT_DIR/$helper" ] || continue
        cp -L "$WEBKIT_DIR/$helper" "$dest/$helper"
        ldd "$WEBKIT_DIR/$helper" |
            sed -n 's/.*=> \(\/[^ ]*\).*/\1/p; s/^[[:space:]]*\(\/[^ ]*\) (.*/\1/p' |
            while IFS= read -r dep; do
                copy_dependency "$dep"
            done
    done
    # The launcher's popup is a webview; without the injected bundle WebKit
    # loads the page but never runs the scripts that paint it.
    if [ -d "$WEBKIT_DIR/injected-bundle" ]; then
        mkdir -p "$dest/injected-bundle"
        for module in "$WEBKIT_DIR"/injected-bundle/*.so; do
            [ -f "$module" ] || continue
            cp -L "$module" "$dest/injected-bundle/$(basename "$module")"
            ldd "$module" |
                sed -n 's/.*=> \(\/[^ ]*\).*/\1/p; s/^[[:space:]]*\(\/[^ ]*\) (.*/\1/p' |
                while IFS= read -r dep; do
                    copy_dependency "$dep"
                done
        done
    fi
}

copy_missing_from_stage() {
    dep=$1
    [ -n "$dep" ] || return 0
    [ -e "$STAGE/sysroot$dep" ] && return 0
    [ -e "$STAGE$dep" ] || return 0
    mkdir -p "$(dirname "$STAGE/sysroot$dep")"
    cp -L "$STAGE$dep" "$STAGE/sysroot$dep"
}

stage_icd() {
    # The chroot clients may use a different ICD from the server (venus for the
    # bar's exportable dma-bufs, lavapipe elsewhere). Mirror every ICD json
    # staged in the initramfs root, plus its driver and its dependency closure.
    for json in "$STAGE"/usr/share/vulkan/icd.d/*.json; do
        [ -f "$json" ] || continue
        name=$(basename "$json")
        dest="$STAGE/sysroot/usr/share/vulkan/icd.d/$name"
        if [ -f "$dest" ]; then
            continue
        fi
        mkdir -p "$(dirname "$dest")"
        cp "$json" "$dest"
        driver=$(sed -n 's/.*"library_path"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$json" | sed -n '1p')
        case $driver in
            /*)
                copy_missing_from_stage "$driver"
                if [ -e "$STAGE/sysroot$driver" ]; then
                    ldd "$STAGE/sysroot$driver" 2>/dev/null |
                        sed -n 's/.*=> \(\/[^ ]*\).*/\1/p; s/^[[:space:]]*\(\/[^ ]*\) (.*/\1/p' |
                        while IFS= read -r dep; do
                            copy_missing_from_stage "$dep"
                        done
                fi
                ;;
        esac
    done
    printf '%s\n' "$CLIENT_ICD" >"$STAGE/etc/dominux-client-icd"
    cp "$STAGE/etc/dominux-client-icd" "$STAGE/sysroot/etc/dominux-client-icd"
    chmod 0644 "$STAGE/etc/dominux-client-icd" "$STAGE/sysroot/etc/dominux-client-icd"
}

stage_session() {
    mkdir -p "$STAGE/sysroot/usr/local/bin" "$STAGE/sysroot/etc/i3" "$STAGE/sysroot/var/log"
    # rootfs/init chroots into dominux-session when it exists, before it ever
    # starts the stock server. That session starts its own server, which is the
    # flow this rig must not use: remove the staged entry so init falls through
    # to the stock server/splash path and our hook runs at the client anchor.
    rm -f "$STAGE/sysroot/usr/bin/dominux-session"
    cp "$PROJECT/scripts/session-session.sh" "$STAGE/sysroot/usr/local/bin/dominux-sessioncheck"
    cp "$PROJECT/scripts/session-terminal.sh" "$STAGE/sysroot/usr/local/bin/dominux-sessioncheck-terminal"
    cp "$PROJECT/scripts/session-i3.conf" "$STAGE/sysroot/etc/i3/sessioncheck.conf"
    chmod 0755 "$STAGE/sysroot/usr/local/bin/dominux-sessioncheck" \
        "$STAGE/sysroot/usr/local/bin/dominux-sessioncheck-terminal"
    chmod 0644 "$STAGE/sysroot/etc/i3/sessioncheck.conf"
}

stage_settings() {
    echo "$HOLD" >"$STAGE/etc/dominux-session-hold"
    echo "$TRANSPORT" >"$STAGE/etc/dominux-session-transport"
    chmod 0644 "$STAGE/etc/dominux-session-hold" "$STAGE/etc/dominux-session-transport"
}

stage_pam
stage_accounts
stage_scripts
stage_cli
stage_font
stage_clockfix
stage_shim_deps
stage_webkit
stage_icd
stage_session
stage_settings
sh "$PROJECT/scripts/patch-init.sh" "$STAGE" "$PROJECT/scripts/session-env.inc" dominux-session-env \
    'export LD_LIBRARY_PATH=/usr/lib/dominux'
sh "$PROJECT/scripts/patch-init.sh" "$STAGE" "$PROJECT/scripts/session-init.inc" dominux-session
echo "session-stage: staged PAM, the greeter wrapper and the session into $STAGE (hold=${HOLD}s, transport=$TRANSPORT)"
