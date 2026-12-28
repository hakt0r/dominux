#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
SITE=$ROOT/site
DIST=$SITE/dist
BUILD_RELEASE=$ROOT/dist/release

VERSION=
TARBALL=
DEPLOY=1
DRY_RUN=0
NODE=node1
HOST=dominux.hktr.de

usage() {
  cat <<'EOF'
usage: deploy-site.sh [options]

  --version V      release version (default: dist/release/latest.json or DOMINUX_VERSION)
  --tarball PATH   release artifact (default: dist/release/dominux-$VERSION-linux-$ARCH)
  --no-deploy      stage and verify only
  --dry-run        stage and verify, print the push commands, do not deploy
  --node NAME      deploy node (default: node1)
  --host HOST      app host (default: dominux.hktr.de)
EOF
}

say() {
  printf '%s\n' "$*"
}

die() {
  printf 'deploy-site: %s\n' "$*" >&2
  exit 1
}

json_string() {
  _key=$1
  _file=$2
  tr '\n' ' ' < "$_file" |
    sed -n 's/.*"'"$_key"'"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' |
    head -n 1
}

json_escape() {
  printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr '\n' ' '
}

need_value() {
  [ "$#" -ge 2 ] || die "$1 needs a value"
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version) need_value "$@"; VERSION=$2; shift 2 ;;
    --tarball) need_value "$@"; TARBALL=$2; shift 2 ;;
    --no-deploy) DEPLOY=0; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    --node) need_value "$@"; NODE=$2; shift 2 ;;
    --host) need_value "$@"; HOST=$2; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

if [ -z "$VERSION" ]; then
  if [ -n "${DOMINUX_VERSION:-}" ]; then
    VERSION=$DOMINUX_VERSION
  elif [ -f "$BUILD_RELEASE/latest.json" ]; then
    VERSION=$(json_string version "$BUILD_RELEASE/latest.json")
  fi
fi
[ -n "$VERSION" ] || die "no version; pass --version or create dist/release/latest.json"

case "$VERSION" in
  *[!A-Za-z0-9._-]*) die "unsafe version string: $VERSION" ;;
esac

if [ -z "$TARBALL" ]; then
  ARCH=$(uname -m)
  TARBALL=$BUILD_RELEASE/dominux-$VERSION-linux-$ARCH
  if [ ! -f "$TARBALL" ] && [ -f "$BUILD_RELEASE/latest.json" ]; then
    MANIFEST_TARBALL=$(json_string url "$BUILD_RELEASE/latest.json")
    if [ -n "$MANIFEST_TARBALL" ]; then
      TARBALL=$BUILD_RELEASE/${MANIFEST_TARBALL##*/}
    fi
  fi
fi
[ -f "$TARBALL" ] || die "artifact not found: $TARBALL"
chmod 0755 "$TARBALL"
command -v sha256sum >/dev/null 2>&1 || die "missing dependency: sha256sum"

TARBALL_NAME=${TARBALL##*/}
SHA=$(sha256sum "$TARBALL" | awk '{print $1}')
SIZE=$(wc -c < "$TARBALL" | tr -d ' ')
URL=https://$HOST/releases/$TARBALL_NAME

BUILT_AT=
COMMIT=
NOTES=
SRC_LATEST=$BUILD_RELEASE/latest.json
if [ -f "$SRC_LATEST" ]; then
  BUILT_AT=$(json_string builtAt "$SRC_LATEST")
  if [ -z "$BUILT_AT" ]; then
    BUILT_AT=$(json_string date "$SRC_LATEST")
  fi
  COMMIT=$(json_string commit "$SRC_LATEST")
  NOTES=$(json_string notes "$SRC_LATEST")
fi
if [ -z "$BUILT_AT" ]; then
  BUILT_AT=$(date -u +%Y-%m-%dT%H:%M:%SZ)
fi
if [ -z "$COMMIT" ]; then
  COMMIT=$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || true)
fi

say "staging $DIST"
rm -rf "$DIST"
mkdir -p "$DIST/releases"

cp "$SITE/index.html" "$DIST/index.html"
cp "$SITE/styles.css" "$DIST/styles.css"
cp "$SITE/tour.css" "$DIST/tour.css"
cp "$SITE/tour.js" "$DIST/tour.js"
cp "$SITE/install.sh" "$DIST/install.sh"
cp "$SITE/app/index.js" "$DIST/index.js"
cp -R "$SITE/assets" "$DIST/assets"
cp "$TARBALL" "$DIST/releases/$TARBALL_NAME"
chmod 0644 "$DIST/install.sh"
chmod 0755 "$DIST/releases/$TARBALL_NAME"

printf '{"version":"%s","url":"%s","sha256":"%s","size":%s,"builtAt":"%s","commit":"%s","notes":"%s"}\n' \
  "$(json_escape "$VERSION")" \
  "$(json_escape "$URL")" \
  "$SHA" \
  "$SIZE" \
  "$(json_escape "$BUILT_AT")" \
  "$(json_escape "$COMMIT")" \
  "$(json_escape "$NOTES")" > "$DIST/latest.json"

if [ -f "$BUILD_RELEASE/SHA256SUMS" ]; then
  cp "$BUILD_RELEASE/SHA256SUMS" "$DIST/SHA256SUMS"
  if ! awk -v name="$TARBALL_NAME" '$2 == name || $2 == "*" name { found = 1 } END { exit found ? 0 : 1 }' "$DIST/SHA256SUMS"; then
    printf '%s  %s\n' "$SHA" "$TARBALL_NAME" >> "$DIST/SHA256SUMS"
  fi
else
  printf '%s  %s\n' "$SHA" "$TARBALL_NAME" > "$DIST/SHA256SUMS"
fi

[ -s "$DIST/index.js" ] || die "staging has no index.js"
[ -s "$DIST/index.html" ] || die "staging has no index.html"
[ -s "$DIST/styles.css" ] || die "staging has no styles.css"
[ -s "$DIST/tour.css" ] || die "staging has no tour.css"
[ -s "$DIST/tour.js" ] || die "staging has no tour.js"
[ -s "$DIST/assets/logo.svg" ] || die "staging has no assets/logo.svg"
[ -s "$DIST/assets/features/manifest.json" ] || die "staging has no feature screenshots"
[ -s "$DIST/install.sh" ] || die "staging has no install.sh"

STAGED_SHA=$(sha256sum "$DIST/releases/$TARBALL_NAME" | awk '{print $1}')
[ "$STAGED_SHA" = "$SHA" ] || die "staged tarball digest does not match the built tarball"
MANIFEST_SHA=$(json_string sha256 "$DIST/latest.json")
[ "$MANIFEST_SHA" = "$SHA" ] || die "latest.json sha256 does not match the tarball"
MANIFEST_VERSION=$(json_string version "$DIST/latest.json")
[ "$MANIFEST_VERSION" = "$VERSION" ] || die "latest.json version does not match $VERSION"

say ""
say "  version  $VERSION"
say "  artifact $TARBALL_NAME ($SIZE bytes)"
say "  sha256   $SHA"
say "  url      $URL"
say "  commit   ${COMMIT:--}"
say "  built    $BUILT_AT"
say "  latest   $DIST/latest.json"
say "  sums     $DIST/SHA256SUMS"
say ""
say "staging verified"

if [ "$DRY_RUN" -eq 1 ]; then
  say ""
  say "dry run: not deploying"
  say "  jsrex token mint $NODE --preset deploy --ttl 3600"
  say "  jsrex deploy $DIST --host $HOST --node $NODE --entry index.js"
  exit 0
fi

if [ "$DEPLOY" -eq 0 ]; then
  say "no-deploy: stopping before the push"
  exit 0
fi

command -v jsrex >/dev/null 2>&1 || die "jsrex not found"
command -v curl >/dev/null 2>&1 || die "missing dependency: curl"

say ""
say "minting a deploy token for $NODE"
jsrex token mint "$NODE" --preset deploy --ttl 3600

say "deploying $DIST to $HOST"
jsrex deploy "$DIST" --host "$HOST" --node "$NODE" --entry index.js

work=$(mktemp -d "${TMPDIR:-/tmp}/dominux-deploy.XXXXXX") || die "cannot create a temporary directory"
cleanup() {
  rm -rf "$work"
}
trap cleanup EXIT HUP INT TERM

REMOTE=$work/latest.json
curl -fsS "https://$HOST/latest.json" -o "$REMOTE" || die "cannot fetch https://$HOST/latest.json"
REMOTE_SHA=$(json_string sha256 "$REMOTE")
[ "$REMOTE_SHA" = "$SHA" ] || die "remote latest.json sha256 is $REMOTE_SHA, expected $SHA"
REMOTE_VERSION=$(json_string version "$REMOTE")
[ "$REMOTE_VERSION" = "$VERSION" ] || die "remote latest.json version is $REMOTE_VERSION, expected $VERSION"
curl -fsSI "$URL" >/dev/null || die "tarball HEAD failed: $URL"

say ""
say "verified https://$HOST/latest.json and $URL"
