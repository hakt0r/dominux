#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
RELEASE_DIR=$ROOT/dist/release
VERSION=
REPO=${DOMINUX_RELEASE_REPO:-hakt0r/dominux}
NOTES=
TARGET=
DRY_RUN=0
FORCE=0

usage() {
  cat <<'EOF'
usage: publish-release.sh [options]

  --version V        release version (default: dist/release/latest.json)
  --release-dir DIR  build output directory (default: dist/release)
  --repo OWNER/REPO  GitHub repository (default: DOMINUX_RELEASE_REPO or hakt0r/dominux)
  --notes TEXT       release notes (default: latest.json notes)
  --target REF       commit/tag for a new release (default: latest.json commit)
  --force            replace existing assets with the same name
  --dry-run          validate and print the upload plan, do not call the API

environment:
  GITHUB_TOKEN, GH_TOKEN   GitHub API token (falls back to `gh auth token`)
  DOMINUX_RELEASE_REPO     default repository
EOF
}

say() {
  printf '%s\n' "$*"
}

die() {
  printf 'publish-release: %s\n' "$*" >&2
  exit 1
}

need_value() {
  [ "$#" -ge 2 ] || die "$1 needs a value"
}

json_string() {
  _key=$1
  _file=$2
  tr '\n' ' ' < "$_file" |
    sed -n 's/.*"'"$_key"'"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' |
    head -n 1
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    --version) need_value "$@"; VERSION=$2; shift 2 ;;
    --release-dir) need_value "$@"; RELEASE_DIR=$2; shift 2 ;;
    --repo) need_value "$@"; REPO=$2; shift 2 ;;
    --notes) need_value "$@"; NOTES=$2; shift 2 ;;
    --target) need_value "$@"; TARGET=$2; shift 2 ;;
    --force) FORCE=1; shift ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

MANIFEST=$RELEASE_DIR/latest.json
[ -f "$MANIFEST" ] || die "missing manifest: $MANIFEST"
MANIFEST_VERSION=$(json_string version "$MANIFEST")
if [ -z "$VERSION" ]; then
  VERSION=$MANIFEST_VERSION
fi
[ -n "$VERSION" ] || die "manifest has no version"
[ "$VERSION" = "$MANIFEST_VERSION" ] || die "manifest is $MANIFEST_VERSION, not $VERSION"
case "$VERSION" in
  *[!A-Za-z0-9._-]*) die "unsafe version string: $VERSION" ;;
esac
case "$REPO" in
  */*/*) die "repository must be OWNER/REPO: $REPO" ;;
  */*) ;;
  *) die "repository must be OWNER/REPO: $REPO" ;;
esac

URL=$(json_string url "$MANIFEST")
SHA=$(json_string sha256 "$MANIFEST")
MANIFEST_NOTES=$(json_string notes "$MANIFEST")
COMMIT=$(json_string commit "$MANIFEST")
TAG=v$VERSION
ARTIFACT=${URL##*/}
ARTIFACT=${ARTIFACT%%\?*}
[ -n "$ARTIFACT" ] || die "manifest has no artifact url"
ARTIFACT_PATH=$RELEASE_DIR/$ARTIFACT
[ -f "$ARTIFACT_PATH" ] || die "artifact not found: $ARTIFACT_PATH"
command -v sha256sum >/dev/null 2>&1 || die "missing dependency: sha256sum"
ACTUAL=$(sha256sum "$ARTIFACT_PATH" | awk '{print $1}')
[ "$ACTUAL" = "$SHA" ] || die "artifact digest $ACTUAL does not match manifest $SHA"

ASSETS=
add_asset() {
  [ -f "$1" ] || return 0
  case " $ASSETS " in
    *" $1 "*) ;;
    *) ASSETS="${ASSETS:+$ASSETS }$1" ;;
  esac
}
add_asset "$ARTIFACT_PATH"
if [ -f "$RELEASE_DIR/SHA256SUMS" ]; then
  add_asset "$RELEASE_DIR/SHA256SUMS"
  while read -r _digest _name; do
    _name=${_name#\*}
    add_asset "$RELEASE_DIR/$_name"
  done < "$RELEASE_DIR/SHA256SUMS"
fi
add_asset "$MANIFEST"
add_asset "$ARTIFACT_PATH.minisig"
add_asset "$RELEASE_DIR/SHA256SUMS.minisig"

TOKEN=${GITHUB_TOKEN:-${GH_TOKEN:-}}
if [ -z "$TOKEN" ] && command -v gh >/dev/null 2>&1; then
  TOKEN=$(gh auth token 2>/dev/null || true)
fi
NOTES=${NOTES:-$MANIFEST_NOTES}
TARGET=${TARGET:-$COMMIT}

if [ "$DRY_RUN" -eq 1 ]; then
  say "dry run: would publish dominux $VERSION to $REPO"
  say "  tag      $TAG"
  say "  target   ${TARGET:--}"
  say "  url      $URL"
  say "  manifest $MANIFEST"
  for asset in $ASSETS; do
    say "  upload   ${asset##*/} ($(wc -c < "$asset" | tr -d ' ') bytes)"
  done
  say "  force    $FORCE"
  exit 0
fi

[ -n "$TOKEN" ] || die "no GitHub token; set GITHUB_TOKEN, GH_TOKEN or authenticate gh"
command -v curl >/dev/null 2>&1 || die "missing dependency: curl"
command -v jq >/dev/null 2>&1 || die "missing dependency: jq"

API=https://api.github.com/repos/$REPO
UPLOAD=https://uploads.github.com/repos/$REPO
work=$(mktemp -d "${TMPDIR:-/tmp}/dominux-publish.XXXXXX") || die "cannot create a temporary directory"
cleanup() {
  rm -rf "$work"
}
trap cleanup EXIT HUP INT TERM

api_code() {
  _method=$1
  _path=$2
  _out=$3
  shift 3
  curl -sS --retry 3 --retry-delay 2 -o "$_out" -w '%{http_code}' -X "$_method" \
    -H "Authorization: Bearer $TOKEN" \
    -H 'Accept: application/vnd.github+json' \
    -H 'X-GitHub-Api-Version: 2022-11-28' \
    "$API$_path" "$@"
}

code=$(api_code GET "/releases/tags/$TAG" "$work/release.json")
if [ "$code" = 404 ]; then
  jq -n --arg tag "$TAG" --arg name "dominux $VERSION" --arg body "$NOTES" --arg target "$TARGET" \
    '{tag_name: $tag, name: $name, body: $body, draft: false, prerelease: false}
      + (if $target == "" then {} else {target_commitish: $target} end)' > "$work/create.json"
  code=$(api_code POST /releases "$work/release.json" \
    -H 'Content-Type: application/json' --data-binary "@$work/create.json")
  [ "$code" = 201 ] || die "creating release $TAG failed (HTTP $code): $(tr '\n' ' ' < "$work/release.json")"
elif [ "$code" != 200 ]; then
  die "looking up release $TAG failed (HTTP $code): $(tr '\n' ' ' < "$work/release.json")"
fi

RELEASE_ID=$(jq -r '.id // empty' "$work/release.json")
[ -n "$RELEASE_ID" ] || die "release $TAG has no id"
say "release $TAG (id $RELEASE_ID) at https://github.com/$REPO/releases/tag/$TAG"

code=$(api_code GET "/releases/$RELEASE_ID/assets" "$work/assets.json")
[ "$code" = 200 ] || die "listing release assets failed (HTTP $code): $(tr '\n' ' ' < "$work/assets.json")"

for asset in $ASSETS; do
  name=${asset##*/}
  existing=$(jq -r --arg name "$name" '.[] | select(.name == $name) | .id' "$work/assets.json" | head -n 1)
  if [ -n "$existing" ]; then
    if [ "$FORCE" -ne 1 ]; then
      say "  exists   $name"
      continue
    fi
    code=$(api_code DELETE "/releases/assets/$existing" "$work/delete.json")
    [ "$code" = 204 ] || die "removing asset $name failed (HTTP $code): $(tr '\n' ' ' < "$work/delete.json")"
  fi
  code=$(curl -sS --retry 3 --retry-delay 2 -o "$work/upload.json" -w '%{http_code}' -X POST \
    -H "Authorization: Bearer $TOKEN" \
    -H 'Accept: application/vnd.github+json' \
    -H 'X-GitHub-Api-Version: 2022-11-28' \
    -H 'Content-Type: application/octet-stream' \
    --data-binary "@$asset" \
    "$UPLOAD/releases/$RELEASE_ID/assets?name=$name")
  [ "$code" = 201 ] || die "uploading $name failed (HTTP $code): $(tr '\n' ' ' < "$work/upload.json")"
  say "  uploaded $name"
done

say ""
say "published dominux $VERSION to GitHub Releases"
say "  $URL"
if curl -fsSI -L --retry 3 --max-time 30 "$URL" >/dev/null 2>&1; then
  say "verified $URL"
else
  say "warning: $URL is not reachable yet"
fi
