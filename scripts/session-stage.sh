#!/bin/sh
# Stage the two-stage boot pieces. It edits only build/initramfs (stage 1) and
# the desktop rootfs (stage 2), never rootfs/, src/ or tools/.
#
#   scripts/session-stage.sh [STAGE_DIR] [--hold SEC] [--transport MODE]
#                            [--desktop DIR] [--jsrex PATH]
#
# Stage 1 (the initramfs root) gets what the splash and the greeter need:
#   * Linux-PAM and pam_permit at their absolute runtime paths, plus
#     /etc/pam.d/dominux with pam_permit on every stack, so any password logs in;
#   * /etc/passwd and /etc/group with the human account the greeter offers;
#   * the greeter entry wrapper and the font probe under
#     /usr/lib/dominux/scripts/ (src/ is already staged by make-initramfs);
#   * the Nerd Font where src/bar/typeface.js looks.
#
# Stage 2 (the desktop rootfs, a disk image or an embedded /sysroot) gets the
# runtime and the session pieces: jsrex, src/, tools/, contrib/, the native
# shim, the clock_gettime shim, the ICD mirror, the session runner and its
# terminal payload.
#
# Finally it patches /init with scripts/session-init.inc at the stock client
# anchor, leaving the stock server and splash start untouched.

set -eu

PROJECT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
REPO=$(CDPATH= cd -- "$PROJECT/../.." && pwd)
STAGE=${1:-"$PROJECT/build/initramfs"}
[ "$#" -gt 0 ] && shift
DESKTOP=
JSREX="$REPO/target/release/jsrex"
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
        --desktop)
            [ "$#" -ge 2 ] || { echo "session-stage: --desktop needs a value" >&2; exit 1; }
            DESKTOP=$2
            shift 2
            ;;
        --jsrex)
            [ "$#" -ge 2 ] || { echo "session-stage: --jsrex needs a value" >&2; exit 1; }
            JSREX=$2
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
[ -n "$DESKTOP" ] || DESKTOP="$STAGE/sysroot"
[ -d "$DESKTOP" ] || { echo "session-stage: desktop rootfs missing at $DESKTOP" >&2; exit 1; }
[ -x "$JSREX" ] || { echo "session-stage: jsrex binary not found at $JSREX" >&2; exit 1; }

PAM_LIB=/usr/lib/x86_64-linux-gnu/libpam.so.0
PAM_MODULE=/usr/lib/x86_64-linux-gnu/security/pam_permit.so
FONT_NAME=SauceCodeProNerdFontMono-Regular.ttf
FONT_SRC="$PROJECT/contrib/bundle/fonts/$FONT_NAME"
SHIM="$PROJECT/native/libdominux.so.1"
WEBKIT_DIR=/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1

[ -f "$PAM_LIB" ] || { echo "session-stage: missing $PAM_LIB" >&2; exit 1; }
[ -f "$PAM_MODULE" ] || { echo "session-stage: missing $PAM_MODULE" >&2; exit 1; }
[ -f "$FONT_SRC" ] || { echo "session-stage: missing $FONT_SRC" >&2; exit 1; }
[ -f "$SHIM" ] || { echo "session-stage: missing $SHIM (run make -C native)" >&2; exit 1; }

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
    mkdir -p "$STAGE/etc/pam.d" "$DESKTOP/etc/pam.d"
    cat >"$STAGE/etc/pam.d/dominux" <<'EOF'
auth     required pam_permit.so
account  required pam_permit.so
password required pam_permit.so
session  required pam_permit.so
EOF
    cp "$STAGE/etc/pam.d/dominux" "$DESKTOP/etc/pam.d/dominux"
    chmod 0644 "$STAGE/etc/pam.d/dominux" "$DESKTOP/etc/pam.d/dominux"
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

# Stage 1 only: the greeter runs outside the chroot, so its imports have to
# live in the initramfs root even when the desktop rootfs is a disk image.
stage_greeter() {
    mkdir -p "$STAGE/usr/lib/dominux/scripts"
    cp "$PROJECT/scripts/session-greeter.js" "$STAGE/usr/lib/dominux/scripts/session-greeter.js"
    cp "$PROJECT/scripts/session-fontprobe.js" "$STAGE/usr/lib/dominux/scripts/session-fontprobe.js"
    rm -rf "$STAGE/usr/lib/dominux/tools"
    cp -R "$PROJECT/tools" "$STAGE/usr/lib/dominux/tools"
    chmod 0644 "$STAGE/usr/lib/dominux/scripts/session-greeter.js" \
        "$STAGE/usr/lib/dominux/scripts/session-fontprobe.js"
}

# Stage 2: everything the session process needs. The CLI resolves an installed
# lib dir from /usr/bin/jsrex, so the shim also sits at /usr/lib; the bar is
# handed that path.
stage_runtime() {
    share="$DESKTOP/usr/lib/dominux"
    rm -rf "$share/tools" "$share/contrib" "$share/src"
    mkdir -p "$DESKTOP/usr/bin" "$DESKTOP/usr/lib" "$share" "$share/scripts" "$share/native"
    cp "$JSREX" "$DESKTOP/usr/bin/jsrex"
    chmod 0755 "$DESKTOP/usr/bin/jsrex"
    cp -R "$PROJECT/src" "$share/src"
    cp -R "$PROJECT/tools" "$share/tools"
    cp -R "$PROJECT/contrib" "$share/contrib"
    cp "$PROJECT/scripts/session-fontprobe.js" "$share/scripts/session-fontprobe.js"
    cp "$PROJECT/scripts/session-bar.js" "$share/scripts/session-bar.js"
    cp "$PROJECT/scripts/session-greeter.js" "$share/scripts/session-greeter.js"
    cp "$SHIM" "$share/libdominux.so.1"
    cp "$SHIM" "$share/libdominux.so"
    cp "$SHIM" "$DESKTOP/usr/lib/libdominux.so.1"
    cp "$SHIM" "$DESKTOP/usr/lib/libdominux.so"
    chmod 0755 "$share/libdominux.so.1" "$share/libdominux.so" \
        "$DESKTOP/usr/lib/libdominux.so.1" "$DESKTOP/usr/lib/libdominux.so"
    mkdir -p "$DESKTOP/home/dominux"
}

stage_vm_support() {
    modules="$(dirname "$JSREX")/modules"
    if [ -d "$modules" ]; then
        rm -rf "$STAGE/usr/bin/modules" "$DESKTOP/usr/bin/modules"
        cp -R "$modules" "$STAGE/usr/bin/modules"
        cp -R "$modules" "$DESKTOP/usr/bin/modules"
    fi
    for root in "$STAGE" "$DESKTOP"; do
        mkdir -p "$root/usr/lib/dominux/native"
        cp -L "$PROJECT"/native/libdominux*.so* "$root/usr/lib/dominux/native/"
    done
}

stage_software_vk() {
    for root in "$STAGE" "$DESKTOP"; do
        file="$root/usr/lib/dominux/src/backend/vulkan.js"
        [ -f "$file" ] || continue
        grep -q '0x10005' "$file" && continue
        sed -i 's/^const card_matches = (device, card) => {$/const card_matches = (device, card) => {\n  if (Number(device.vendorID) === 0x10005 \&\& Number(device.deviceID) === 0) return true/' "$file"
    done
}

stage_font() {
    for root in "$STAGE" "$DESKTOP"; do
        mkdir -p "$root/usr/lib/dominux/contrib/bundle/fonts"
        cp "$FONT_SRC" "$root/usr/lib/dominux/contrib/bundle/fonts/$FONT_NAME"
    done
}

stage_clockfix() {
    cc=${CC:-cc}
    command -v "$cc" >/dev/null 2>&1 || { echo "session-stage: $cc is required for scripts/clockfix.c" >&2; exit 1; }
    mkdir -p "$STAGE/usr/lib/dominux" "$DESKTOP/usr/lib/dominux"
    "$cc" -shared -fPIC -O2 -Wl,--version-script="$PROJECT/scripts/clockfix.map" \
        -o "$STAGE/usr/lib/dominux/libclockfix.so" "$PROJECT/scripts/clockfix.c"
    cp "$STAGE/usr/lib/dominux/libclockfix.so" "$DESKTOP/usr/lib/dominux/libclockfix.so"
    chmod 0755 "$STAGE/usr/lib/dominux/libclockfix.so" "$DESKTOP/usr/lib/dominux/libclockfix.so"
}

has_webkit() {
    [ -e "$DESKTOP/usr/lib/x86_64-linux-gnu/libwebkit2gtk-4.1.so.0" ]
}

copy_dependency() {
    dep=$1
    [ -n "$dep" ] || return 0
    [ -e "$DESKTOP$dep" ] && return 0
    if [ -e "$STAGE$dep" ]; then
        mkdir -p "$(dirname "$DESKTOP$dep")"
        cp -L "$STAGE$dep" "$DESKTOP$dep"
        return 0
    fi
    [ -e "$dep" ] || return 0
    mkdir -p "$(dirname "$DESKTOP$dep")"
    cp -L "$dep" "$DESKTOP$dep"
}

# Only for a desktop rootfs that predates WebKit. A real distro image carries
# the helpers and the injected bundle itself.
stage_webkit() {
    has_webkit && return 0
    [ -d "$WEBKIT_DIR" ] || return 0
    dest="$DESKTOP$WEBKIT_DIR"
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

stage_shim_deps() {
    has_webkit && return 0
    ldd "$SHIM" |
        sed -n 's/.*=> \(\/[^ ]*\).*/\1/p; s/^[[:space:]]*\(\/[^ ]*\) (.*/\1/p' |
        while IFS= read -r dep; do
            copy_dependency "$dep"
        done
}

stage_icd() {
    for json in "$STAGE"/usr/share/vulkan/icd.d/*.json; do
        [ -f "$json" ] || continue
        name=$(basename "$json")
        dest="$DESKTOP/usr/share/vulkan/icd.d/$name"
        if [ -f "$dest" ]; then
            continue
        fi
        mkdir -p "$(dirname "$dest")"
        cp "$json" "$dest"
        driver=$(sed -n 's/.*"library_path"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$json" | sed -n '1p')
        case $driver in
            /*)
                copy_dependency "$driver"
                ;;
        esac
    done
    if [ -d "$DESKTOP/etc" ]; then
        printf '%s\n' "$CLIENT_ICD" >"$DESKTOP/etc/dominux-client-icd"
        chmod 0644 "$DESKTOP/etc/dominux-client-icd"
    fi
}

stage_session() {
    mkdir -p "$DESKTOP/usr/local/bin" "$DESKTOP/etc/i3" "$DESKTOP/var/log"
    # rootfs/init chroots into dominux-session when it exists, before the stock
    # server starts. This rig starts the server in stage 1, so remove it.
    rm -f "$DESKTOP/usr/bin/dominux-session"
    cp "$PROJECT/scripts/session-session.sh" "$DESKTOP/usr/local/bin/dominux-sessioncheck"
    cp "$PROJECT/scripts/session-terminal.sh" "$DESKTOP/usr/local/bin/dominux-sessioncheck-terminal"
    cp "$PROJECT/scripts/session-i3.conf" "$DESKTOP/etc/i3/sessioncheck.conf"
    chmod 0755 "$DESKTOP/usr/local/bin/dominux-sessioncheck" \
        "$DESKTOP/usr/local/bin/dominux-sessioncheck-terminal"
    chmod 0644 "$DESKTOP/etc/i3/sessioncheck.conf"
}

stage_settings() {
    echo "$HOLD" >"$STAGE/etc/dominux-session-hold"
    echo "$TRANSPORT" >"$STAGE/etc/dominux-session-transport"
    chmod 0644 "$STAGE/etc/dominux-session-hold" "$STAGE/etc/dominux-session-transport"
}

stage_pam
stage_accounts
stage_greeter
stage_runtime
stage_vm_support
if [ "$CLIENT_ICD" = virtio_icd.json ]; then
    stage_software_vk
fi
stage_font
stage_clockfix
stage_webkit
stage_shim_deps
stage_icd
stage_session
stage_settings
sh "$PROJECT/scripts/patch-init.sh" "$STAGE" "$PROJECT/scripts/session-env.inc" dominux-session-env \
    'export LD_LIBRARY_PATH=/usr/lib/dominux'
sh "$PROJECT/scripts/patch-init.sh" "$STAGE" "$PROJECT/scripts/session-init.inc" dominux-session
echo "session-stage: staged stage 1 into $STAGE and the session into $DESKTOP (hold=${HOLD}s, transport=$TRANSPORT)"
