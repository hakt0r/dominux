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
MIRROR=1
NODE=${DOMINUX_DEPLOY_NODE:-}
HOST=dominux.hktr.de
MIRROR_BASE=${DOMINUX_MIRROR_BASE:-https://hakt0r.github.io/dominux}
MIRROR_REMOTE=${DOMINUX_MIRROR_REMOTE:-github}
MIRROR_DIST=$SITE/dist-mirror
MIRROR_SCRIPT=$ROOT/scripts/site-mirror.sh
RELEASE_REPO=${DOMINUX_RELEASE_REPO:-hakt0r/dominux}
RELEASE_SCRIPT=$ROOT/scripts/publish-release.sh
PUBLISH_RELEASE=1

usage() {
  cat <<'EOF'
usage: deploy-site.sh [options]

  --version V      release version (default: dist/release/latest.json or DOMINUX_VERSION)
  --tarball PATH   release artifact (default: dist/release/dominux-$VERSION-linux-$ARCH)
  --no-deploy      stage and verify only
  --dry-run        stage and verify, print the push commands, do not deploy
  --node NAME      deploy node (default: DOMINUX_DEPLOY_NODE)
  --host HOST      app host (default: dominux.hktr.de)
  --no-mirror      skip the GitHub Pages gh-pages mirror
  --mirror-base URL  public mirror base (default: https://hakt0r.github.io/dominux)
  --mirror-remote NAME  git remote for gh-pages (default: github)
  --release-repo OWNER/REPO  GitHub repository for the artifact (default: hakt0r/dominux)
  --no-release     do not publish the artifact to GitHub Releases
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
    --no-mirror) MIRROR=0; shift ;;
    --node) need_value "$@"; NODE=$2; shift 2 ;;
    --host) need_value "$@"; HOST=$2; shift 2 ;;
    --mirror-base) need_value "$@"; MIRROR_BASE=$2; shift 2 ;;
    --mirror-remote) need_value "$@"; MIRROR_REMOTE=$2; shift 2 ;;
    --release-repo) need_value "$@"; RELEASE_REPO=$2; shift 2 ;;
    --no-release) PUBLISH_RELEASE=0; shift ;;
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
URL=https://github.com/$RELEASE_REPO/releases/download/v$VERSION/$TARBALL_NAME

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
if [ -z "$COMMIT" ] || ! git -C "$ROOT" merge-base --is-ancestor "$COMMIT" HEAD 2>/dev/null; then
  COMMIT=$(git -C "$ROOT" rev-parse HEAD 2>/dev/null || true)
fi

say "staging $DIST"
rm -rf "$DIST"
mkdir -p "$DIST"

cp "$SITE/index.html" "$DIST/index.html"
cp "$SITE/styles.css" "$DIST/styles.css"
cp "$SITE/tour.css" "$DIST/tour.css"
cp "$SITE/tour.js" "$DIST/tour.js"
cp "$SITE/install.sh" "$DIST/install.sh"
cp "$SITE/app/index.js" "$DIST/index.js"
cp -R "$SITE/assets" "$DIST/assets"
chmod 0644 "$DIST/install.sh"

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

MANIFEST_SHA=$(json_string sha256 "$DIST/latest.json")
[ "$MANIFEST_SHA" = "$SHA" ] || die "latest.json sha256 does not match the tarball"
MANIFEST_VERSION=$(json_string version "$DIST/latest.json")
[ "$MANIFEST_VERSION" = "$VERSION" ] || die "latest.json version does not match $VERSION"
MANIFEST_URL=$(json_string url "$DIST/latest.json")
[ "$MANIFEST_URL" = "$URL" ] || die "latest.json url is $MANIFEST_URL, expected $URL"

if [ "$MIRROR" -eq 1 ]; then
  [ -f "$MIRROR_SCRIPT" ] || die "missing mirror script: $MIRROR_SCRIPT"
  sh "$MIRROR_SCRIPT" stage \
    --source "$DIST" \
    --target "$MIRROR_DIST" \
    --base "$MIRROR_BASE" \
    --canonical "https://dominux.hktr.de" \
    --canonical "https://$HOST"
fi

say ""
say "  version  $VERSION"
say "  artifact $TARBALL_NAME ($SIZE bytes)"
say "  sha256   $SHA"
say "  url      $URL"
say "  commit   ${COMMIT:--}"
say "  built    $BUILT_AT"
say "  latest   $DIST/latest.json"
say "  sums     $DIST/SHA256SUMS"
if [ "$MIRROR" -eq 1 ]; then
  say "  mirror   $MIRROR_DIST -> $MIRROR_REMOTE gh-pages"
  say "  base     $MIRROR_BASE"
fi
say ""
say "staging verified"

if [ "$DRY_RUN" -eq 1 ]; then
  say ""
  say "dry run: not deploying"
  if [ "$PUBLISH_RELEASE" -eq 1 ]; then
    say "  sh scripts/publish-release.sh --version $VERSION --release-dir $BUILD_RELEASE --repo $RELEASE_REPO --target $COMMIT"
  fi
  say "  jsrex token mint ${NODE:-<node>} --preset deploy --ttl 3600"
  say "  jsrex deploy $DIST --host $HOST --node ${NODE:-<node>} --entry index.js"
  if [ "$MIRROR" -eq 1 ]; then
    say "  sh scripts/site-mirror.sh publish --target $MIRROR_DIST --remote $MIRROR_REMOTE --version $VERSION"
  fi
  exit 0
fi

if [ "$DEPLOY" -eq 0 ]; then
  say "no-deploy: stopping before the push"
  exit 0
fi

[ -n "$NODE" ] || die "no deploy node; pass --node or set DOMINUX_DEPLOY_NODE"
command -v jsrex >/dev/null 2>&1 || die "jsrex not found"
command -v curl >/dev/null 2>&1 || die "missing dependency: curl"
if [ "$MIRROR" -eq 1 ]; then
  command -v git >/dev/null 2>&1 || die "missing dependency: git"
fi

if [ "$PUBLISH_RELEASE" -eq 1 ]; then
  [ -f "$RELEASE_SCRIPT" ] || die "missing release script: $RELEASE_SCRIPT"
  say ""
  say "publishing the artifact to GitHub Releases ($RELEASE_REPO)"
  sh "$RELEASE_SCRIPT" --version "$VERSION" --release-dir "$BUILD_RELEASE" --repo "$RELEASE_REPO" --target "$COMMIT"
fi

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
REMOTE_URL=$(json_string url "$REMOTE")
[ "$REMOTE_URL" = "$URL" ] || die "remote latest.json url is $REMOTE_URL, expected $URL"
curl -fsSI -L "$URL" >/dev/null || die "tarball HEAD failed: $URL"

say ""
say "verified https://$HOST/latest.json and $URL"

if [ "$MIRROR" -eq 1 ]; then
  say ""
  say "publishing mirror to $MIRROR_REMOTE gh-pages"
  sh "$MIRROR_SCRIPT" publish \
    --target "$MIRROR_DIST" \
    --remote "$MIRROR_REMOTE" \
    --version "$VERSION"
  say ""
  say "verifying $MIRROR_BASE/latest.json"
  if curl -fsS --max-time 15 "$MIRROR_BASE/latest.json" -o "$work/mirror-latest.json" 2>/dev/null; then
    MIRROR_SHA=$(json_string sha256 "$work/mirror-latest.json")
    MIRROR_VERSION=$(json_string version "$work/mirror-latest.json")
    MIRROR_URL=$(json_string url "$work/mirror-latest.json")
    if [ "$MIRROR_SHA" = "$SHA" ] && [ "$MIRROR_VERSION" = "$VERSION" ] && [ "$MIRROR_URL" = "$URL" ]; then
      say "verified $MIRROR_BASE/latest.json"
    else
      say "warning: mirror latest.json is $MIRROR_VERSION/$MIRROR_SHA ($MIRROR_URL), expected $VERSION/$SHA ($URL)"
    fi
  else
    say "warning: $MIRROR_BASE/latest.json is not reachable yet"
    say "enable GitHub Pages once: Settings -> Pages -> Deploy from a branch -> gh-pages / (root)"
  fi
fi
