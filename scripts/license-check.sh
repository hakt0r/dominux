#!/bin/sh
# License and notice coverage check for dominux native components and vendors.
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd -P)
ROOT=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd -P)
NATIVE=$ROOT/native
MANIFEST=$NATIVE/libs.manifest
VENDOR_MANIFEST=$NATIVE/vendor/manifest.json
NOTICES=$ROOT/THIRD_PARTY_NOTICES.md
JSREX_ROOT=${JSREX_ROOT:-$(CDPATH= cd -- "$ROOT/../.." && pwd -P)}
STAGE=
LOG=

usage() {
    cat <<'EOF'
usage: scripts/license-check.sh [options]

  --stage DIR   also verify the staged release tree DIR
  --log FILE    append license audit lines to FILE
  -h, --help    this text
EOF
}

while [ $# -gt 0 ]; do
    case $1 in
        --stage)
            [ $# -ge 2 ] || { echo "license-check: --stage needs a value" >&2; exit 2; }
            STAGE=$2
            shift 2
            ;;
        --stage=*) STAGE=${1#--stage=}; shift ;;
        --log)
            [ $# -ge 2 ] || { echo "license-check: --log needs a value" >&2; exit 2; }
            LOG=$2
            shift 2
            ;;
        --log=*) LOG=${1#--log=}; shift ;;
        -h|--help) usage; exit 0 ;;
        *) echo "license-check: unknown argument: $1" >&2; exit 2 ;;
    esac
done
if [ -n "${AUDIT_LOG:-}" ] && [ -z "$LOG" ]; then LOG=$AUDIT_LOG; fi
if [ -n "$STAGE" ]; then
    case $STAGE in
        /*) ;;
        *) STAGE=$ROOT/$STAGE ;;
    esac
fi

command -v jq >/dev/null 2>&1 || { echo "license-check: jq is required" >&2; exit 1; }
TMP=$(mktemp -d 2>/dev/null || mktemp -d -t dominux-license)
trap 'rm -rf "$TMP"' EXIT HUP INT TERM

errors=0
fail() {
    echo "license-check: FAIL: $*" >&2
    errors=$((errors + 1))
}

emit() {
    printf '%s\n' "$*"
    if [ -n "$LOG" ]; then
        printf '%s\n' "$*" >>"$LOG"
    fi
}

has_license_file() {
    dir=$1
    for f in "$dir"/LICENSE "$dir"/LICENSE.* "$dir"/COPYING "$dir"/COPYING.*; do
        if [ -f "$f" ] && [ -s "$f" ]; then
            return 0
        fi
    done
    return 1
}

check_license_expression() {
    name=$1
    license=$2
    linkage=$3
    if [ -z "$license" ]; then
        fail "$name: missing SPDX license in vendor manifest"
        return
    fi
    upper=$(printf '%s' "$license" | tr '[:lower:]' '[:upper:]')
    if printf '%s' "$upper" | grep -Eq '(^|[^L])GPL|AGPL|SSPL|BUSL|PROPRIETARY|NO-LICENSE'; then
        fail "$name: forbidden license '$license'"
        return
    fi
    case "$upper" in
        *LGPL*|*MPL-2.0*|*AFL*)
            case "$linkage" in
                dlopen|separate*|system*|dynamic*) ;;
                *)
                    fail "$name: conditional license '$license' requires a separate-so/dlopen marker (linkage=$linkage)"
                    return
                    ;;
            esac
            if ! grep -Eqi 'relink|source offer|corresponding source' "$NOTICES" 2>/dev/null; then
                fail "$name: conditional license '$license' needs a relink/source-offer note in THIRD_PARTY_NOTICES.md"
            fi
            ;;
    esac
    case "$upper" in
        *MIT*|*BSD*|*ISC*|*APACHE-2.0*|*APACHE*|*ZLIB*|*CC0*|*UNLICENSE*|*0BSD*|*BSL-1.0*|*PUBLIC\ DOMAIN*|*PD*|*LGPL*|*MPL-2.0*|*AFL*)
            ;;
        *)
            fail "$name: license '$license' is not on the allowed list"
            ;;
    esac
}

check_notices() {
    label=$1
    notices=$2
    manifest=$3
    vendor_manifest=$4
    if [ ! -s "$notices" ]; then
        fail "$label: missing THIRD_PARTY_NOTICES.md"
        return
    fi
    if ! grep -Fq 'jsrex/third-party-notices.md' "$notices"; then
        fail "$label: THIRD_PARTY_NOTICES.md does not reference jsrex/third-party-notices.md"
    fi
    if ! grep -Eq 'V8' "$notices" || ! grep -Eq 'ICU' "$notices"; then
        fail "$label: THIRD_PARTY_NOTICES.md is missing the jsrex V8/ICU attribution"
    fi
    jq -r '.libraries[] | .name' "$manifest" >"$TMP/libnames" 2>/dev/null || {
        fail "$label: cannot read $manifest"
        return
    }
    while IFS= read -r name; do
        [ -n "$name" ] || continue
        if ! grep -Fq "$name" "$notices"; then
            fail "$label: THIRD_PARTY_NOTICES.md has no row for $name"
        fi
    done <"$TMP/libnames"
    jq -r '.vendors[]? | [.name, (.license // .spdx // "")] | @tsv' "$vendor_manifest" >"$TMP/vendornames" 2>/dev/null || {
        fail "$label: cannot read $vendor_manifest"
        return
    }
    while IFS='	' read -r name license; do
        [ -n "$name" ] || continue
        if ! grep -Fq "$name" "$notices"; then
            fail "$label: THIRD_PARTY_NOTICES.md has no row for vendor $name"
        fi
        if [ -n "$license" ] && ! grep -Fq "$license" "$notices"; then
            fail "$label: THIRD_PARTY_NOTICES.md does not record the license for vendor $name ($license)"
        fi
    done <"$TMP/vendornames"
}

[ -f "$MANIFEST" ] || { echo "license-check: missing $MANIFEST" >&2; exit 1; }
[ -f "$VENDOR_MANIFEST" ] || { echo "license-check: missing $VENDOR_MANIFEST" >&2; exit 1; }
jq -e '.version == 1 and (.libraries | type == "array")' "$MANIFEST" >/dev/null || {
    echo "license-check: invalid $MANIFEST" >&2
    exit 1
}
jq -e '.version == 1 and (.vendors | type == "array")' "$VENDOR_MANIFEST" >/dev/null || {
    echo "license-check: invalid $VENDOR_MANIFEST" >&2
    exit 1
}

jq -r '.libraries[] | [.name, (.license // .spdx // ""), (.feature // "")] | @tsv' "$MANIFEST" >"$TMP/libs"
while IFS='	' read -r name license feature; do
    [ -n "$name" ] || continue
    check_license_expression "$name" "$license" "static"
done <"$TMP/libs"

jq -r '.vendors[]? | [.name, (.version // ""), (.license // .spdx // ""), (.linkage // ""), (.source_sha256 // .sha256 // "")] | @tsv' "$VENDOR_MANIFEST" >"$TMP/vendors"
vendor_count=0
while IFS='	' read -r name version license linkage srchash; do
    [ -n "$name" ] || continue
    vendor_count=$((vendor_count + 1))
    dir=$NATIVE/vendor/$name
    if [ ! -d "$dir" ]; then
        fail "$name: vendor directory missing: $dir"
    elif ! has_license_file "$dir"; then
        fail "$name: vendor directory has no LICENSE"
    fi
    check_license_expression "$name" "$license" "$linkage"
    emit "third-party: $name $version $license $linkage src-sha256=$srchash"
done <"$TMP/vendors"

if [ -d "$NATIVE/vendor" ]; then
    find "$NATIVE/vendor" -mindepth 1 -maxdepth 1 -type d >"$TMP/vdirs"
    while IFS= read -r dir; do
        [ -n "$dir" ] || continue
        base=${dir##*/}
        if ! jq -e --arg n "$base" '.vendors[]? | select(.name == $n)' "$VENDOR_MANIFEST" >/dev/null 2>&1; then
            if has_license_file "$dir"; then
                :
            else
                fail "$base: vendor directory has no LICENSE"
            fi
            fail "$base: vendor directory is not listed in native/vendor/manifest.json"
        fi
    done <"$TMP/vdirs"
fi

if [ ! -f "$JSREX_ROOT/third-party-notices.md" ]; then
    fail "jsrex notices missing: $JSREX_ROOT/third-party-notices.md"
fi

check_notices "repo" "$NOTICES" "$MANIFEST" "$VENDOR_MANIFEST"

if [ -n "$STAGE" ]; then
    if [ ! -s "$STAGE/THIRD_PARTY_NOTICES.md" ]; then
        fail "stage $STAGE: missing THIRD_PARTY_NOTICES.md"
    fi
    if [ ! -f "$STAGE/native/libs.manifest" ]; then
        fail "stage $STAGE: missing native/libs.manifest"
    fi
    if [ ! -f "$STAGE/jsrex/third-party-notices.md" ]; then
        fail "stage $STAGE: missing jsrex/third-party-notices.md"
    fi
    if [ -f "$JSREX_ROOT/LICENSE-MIT" ] && [ ! -f "$STAGE/jsrex/LICENSE-MIT" ]; then
        fail "stage $STAGE: missing jsrex/LICENSE-MIT"
    fi
    if [ ! -f "$STAGE/modules/modules.manifest" ]; then
        fail "stage $STAGE: missing modules/modules.manifest"
    fi
    if [ -f "$STAGE/native/libs.manifest" ] && [ -s "$STAGE/THIRD_PARTY_NOTICES.md" ]; then
        stage_vendor_manifest=$VENDOR_MANIFEST
        if [ -f "$STAGE/native/vendor/manifest.json" ]; then
            stage_vendor_manifest=$STAGE/native/vendor/manifest.json
        fi
        check_notices "stage" "$STAGE/THIRD_PARTY_NOTICES.md" "$STAGE/native/libs.manifest" "$stage_vendor_manifest"
    fi
    if [ "$vendor_count" -gt 0 ]; then
        while IFS='	' read -r name version license linkage srchash; do
            [ -n "$name" ] || continue
            if ! has_license_file "$STAGE/native/vendor/$name"; then
                fail "stage $STAGE: vendor license missing for $name"
            fi
        done <"$TMP/vendors"
    fi
fi

if [ "$errors" -ne 0 ]; then
    echo "license-check: $errors problem(s) found" >&2
    exit 1
fi
lib_count=$(jq -r '.libraries | length' "$MANIFEST")
echo "license-check: ok ($lib_count libraries, $vendor_count vendors)"
