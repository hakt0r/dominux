#!/bin/sh
set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
CANONICAL=${DOMINUX_HOMEPAGE:-https://dominux.hktr.de}
BASE=${DOMINUX_MIRROR_BASE:-https://hakt0r.github.io/dominux}
REMOTE=${DOMINUX_MIRROR_REMOTE:-github}
SOURCE=$ROOT/site/dist
TARGET=$ROOT/site/dist-mirror
VERSION=
DRY_RUN=0
CANONICALS=

usage() {
  cat <<'EOF'
usage: site-mirror.sh stage|publish [options]

  --source DIR      staged canonical site (default: site/dist)
  --target DIR      mirror staging tree (default: site/dist-mirror)
  --base URL        public mirror base (default: https://hakt0r.github.io/dominux)
  --canonical URL   canonical homepage base to rewrite (repeatable)
  --remote NAME     git remote for gh-pages (default: github)
  --version V       release version for the mirror commit
  --dry-run         publish: print the push commands, do not push
EOF
}

say() {
  printf '%s\n' "$*"
}

die() {
  printf 'site-mirror: %s\n' "$*" >&2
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

rewrite_file() {
  _file=$1
  _from=$2
  _to=$3
  _pattern=$(printf '%s' "$_from" | sed 's/[.]/\\./g')
  _replacement=$(printf '%s' "$_to" | sed 's/[\\&|]/\\&/g')
  sed "s|$_pattern|$_replacement|g" "$_file" > "$_file.tmp"
  mv "$_file.tmp" "$_file"
}

rewrite_tree() {
  for _file in "$TARGET/index.html" "$TARGET/install.sh" "$TARGET/latest.json"; do
    for _canonical in $CANONICALS; do
      rewrite_file "$_file" "$_canonical" "$BASE"
    done
  done
}

verify_mirror() {
  [ -f "$TARGET/.nojekyll" ] || die "mirror has no .nojekyll"
  [ -s "$TARGET/SHA256SUMS" ] || die "mirror has no SHA256SUMS"
  [ -s "$TARGET/assets/logo.svg" ] || die "mirror has no assets"
  _url=$(json_string url "$TARGET/latest.json")
  case "$_url" in
    "$BASE"/releases/*) ;;
    *) die "mirror latest.json url is not under $BASE: $_url" ;;
  esac
  _artifact=${_url##*/}
  [ -s "$TARGET/releases/$_artifact" ] || die "mirror has no artifact: releases/$_artifact"
  grep -Fq "HOMEPAGE=\${DOMINUX_HOMEPAGE:-$BASE}" "$TARGET/install.sh" ||
    die "mirror install.sh does not default to $BASE"
  for _canonical in $CANONICALS; do
    if grep -Fq "$_canonical" "$TARGET/index.html" "$TARGET/install.sh" "$TARGET/latest.json"; then
      die "mirror still points at $_canonical"
    fi
  done
}

stage() {
  [ -d "$SOURCE" ] || die "staged site not found: $SOURCE"
  [ -s "$SOURCE/index.html" ] || die "staged site has no index.html"
  [ -s "$SOURCE/latest.json" ] || die "staged site has no latest.json"
  rm -rf "$TARGET"
  mkdir -p "$TARGET"
  cp -R "$SOURCE/." "$TARGET/"
  : > "$TARGET/.nojekyll"
  rewrite_tree
  verify_mirror
  say "mirror staged $TARGET"
  say "  base     $BASE"
  say "  artifact $(json_string url "$TARGET/latest.json")"
  say "  manifest $TARGET/latest.json"
}

cleanup() {
  if [ -n "${work:-}" ] && [ -d "$work" ]; then
    rm -rf "$work"
  fi
}
trap cleanup EXIT HUP INT TERM

publish() {
  [ -d "$TARGET" ] || die "mirror staging not found: $TARGET"
  [ -s "$TARGET/index.html" ] || die "mirror staging has no index.html"
  command -v git >/dev/null 2>&1 || die "missing dependency: git"
  _url=$(git -C "$ROOT" remote get-url "$REMOTE" 2>/dev/null) ||
    die "git remote not found: $REMOTE"
  if [ "$DRY_RUN" -eq 1 ]; then
    say "dry run: not pushing"
    say "  git push --force $_url HEAD:refs/heads/gh-pages"
    exit 0
  fi
  work=$(mktemp -d "${TMPDIR:-/tmp}/dominux-mirror.XXXXXX") ||
    die "cannot create a temporary directory"
  cp -R "$TARGET/." "$work/"
  git -C "$work" init -q
  git -C "$work" symbolic-ref HEAD refs/heads/gh-pages
  git -C "$work" add -A
  git -C "$work" -c user.name='dominux site' \
    -c user.email='dominux-site@users.noreply.github.com' \
    -c commit.gpgsign=false \
    commit -q -m "site: dominux ${VERSION:-mirror}"
  git -C "$work" push --force "$_url" HEAD:refs/heads/gh-pages
  say "published $REMOTE gh-pages from $TARGET"
}

action=
if [ "$#" -gt 0 ]; then
  case "$1" in
    stage|publish) action=$1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown action: $1" ;;
  esac
fi

while [ "$#" -gt 0 ]; do
  case "$1" in
    --source) need_value "$@"; SOURCE=$2; shift 2 ;;
    --target) need_value "$@"; TARGET=$2; shift 2 ;;
    --base) need_value "$@"; BASE=$2; shift 2 ;;
    --canonical) need_value "$@"; CANONICALS="$CANONICALS $2"; shift 2 ;;
    --remote) need_value "$@"; REMOTE=$2; shift 2 ;;
    --version) need_value "$@"; VERSION=$2; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) die "unknown argument: $1" ;;
  esac
done

[ -n "$action" ] || { usage >&2; exit 1; }
if [ -z "$CANONICALS" ]; then
  CANONICALS=$CANONICAL
fi

if [ "$action" = stage ]; then
  BASE=${BASE%/}
  stage
else
  publish
fi
