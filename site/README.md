# dominux site

The homepage at `https://dominux.hktr.de`, mirrored to GitHub Pages at
`https://hakt0r.github.io/dominux/`, plus the release installer. Plain HTML,
hand-written CSS, one inline script and one small module for the live feature
tour. No CDN, no webfonts, no framework, no telemetry, no third-party requests.
All page asset URLs are relative, so the same tree serves both the canonical
root and the GitHub Pages subpath.

## Files

| File | Role |
| --- | --- |
| `index.html` | the page: logo, wordmark, spec emblems, install card, latest build, feature tour, features, trust, footer |
| `styles.css` | the whole visual system |
| `tour.css` | feature carousel layout, active icon and slide transitions |
| `tour.js` | feature carousel keyboard, swipe and icon navigation |
| `assets/features/` | live dominux 0.12.12 screenshots (WebP) + `manifest.json` captions/proof notes |
| `assets/features/demo.*` | boot-to-desktop demo video, 800×600: `demo.webm` (VP9), `demo.mp4` (H.264) and `demo-poster.webp`, the first carousel item |
| `assets/logo.svg` | the gremlin with its doodles, vector, used by the project README |
| `assets/logo_plain.svg` | the gremlin without the doodles, used by the homepage |
| `assets/logo_mono.svg` | the mono stencil, used as the favicon |
| `assets/logo_mono.png` | the same stencil, 472×490, the PNG/touch fallback |
| `assets/logo.png` | the doodled gremlin, 512×512, kept for the README |
| `app/index.js` | the deployed jsrex entry; wraps `staticHandler` with security and cache headers |
| `install.sh` | the auditable POSIX installer |
| `dist/` | generated canonical staging tree; never edit, never commit |
| `dist-mirror/` | generated GitHub Pages mirror tree; never edit, never commit |

`app/index.js` is copied to `index.js` at the root of `dist/`, so
`staticHandler` serves `index.html` for `/` and everything else from the same
directory.

## The manifest

`/latest.json` is a single flat object:

```json
{
  "version": "0.12.12",
  "url": "https://github.com/hakt0r/dominux/releases/download/v0.12.12/dominux-0.12.12-linux-x86_64.gz",
  "sha256": "…64 hex…",
  "size": 12345678,
  "builtAt": "2026-12-25T12:00:00Z",
  "commit": "89b68f1",
  "notes": "optional one-line note"
}
```

`url` is absolute and is what both the page and the installer download. The
artifact lives on GitHub Releases; `/SHA256SUMS` is published beside the
manifest and in the same release, carrying the same digest. A release is a
single gzipped executable; the installer decompresses and runs it. Legacy
`.tar.gz` releases are still accepted by the installer.

The canonical manifest points at `https://dominux.hktr.de` for its own URL and
at GitHub Releases for the artifact. The mirror staging step rewrites the page
install snippet and the installer default base to the mirror base, while
leaving the GitHub Releases artifact URL unchanged.

## Install

```sh
curl -fsSL https://dominux.hktr.de/install.sh | sh
# or from the GitHub Pages mirror:
curl -fsSL https://hakt0r.github.io/dominux/install.sh | sh
```

The installer resolves `latest.json`, validates the fields, downloads the
release, refuses a SHA-256 mismatch, installs it under
`~/.local/share/dominux/versions/<version>/bin/dominux`, swaps the `current`
symlink, and links `~/.local/bin/dominux`.

Overrides: `PREFIX`, `DOMINUX_VERSION`, `DOMINUX_HOMEPAGE`, `DOMINUX_URL`,
`DOMINUX_SHA256`, `DOMINUX_LATEST_URL`, `--dry-run`, `--manager`,
`--bootsplash`, `--now`, `--force`. No root is required by default; `--manager`
and `--bootsplash` write system files and need root (`--dry-run` prints the
plan, `--now` starts the display manager, `--force` overrides plymouth
detection). When `DOMINUX_VERSION` names a version other than latest, the
installer derives the artifact name from the manifest and reads the digest from
the published `SHA256SUMS`.

## Deploy

Build and stage the release first (`docs/RELEASE.md`), then:

```sh
sh scripts/deploy-site.sh --version 0.12.12
# or: make site
```

The script stages `site/dist/` (page, styles, `assets/`, installer, `index.js`,
`latest.json` and `SHA256SUMS`), verifies the manifest against the built
artifact, publishes the artifact to GitHub Releases, then mints a short-lived
deploy token and pushes to the canonical host. Set the deploy node in the environment (or
pass `--node`):

```sh
NODE=${DOMINUX_DEPLOY_NODE:?set DOMINUX_DEPLOY_NODE}
jsrex token mint "$NODE" --preset deploy --ttl 3600
jsrex deploy site/dist --host dominux.hktr.de --node "$NODE" --entry index.js
```

Without `--tarball`, the script uses `dist/release/dominux-$VERSION-linux-x86_64.gz`
when it exists, otherwise the artifact named by `dist/release/latest.json`
(for example `dominux-0.12.12-linux-x86_64.gz`). The staged manifest is
regenerated from the artifact, keeping `builtAt`, `commit` and `notes` from the
build when present.

`scripts/publish-release.sh` creates (or reuses) the GitHub Release tagged
`v<version>` and uploads the artifact, `SHA256SUMS`, `latest.json`, any
`.minisig` files and any rig tarball named by `SHA256SUMS`. It needs
`GITHUB_TOKEN`, `GH_TOKEN` or `gh auth token`; `--dry-run` validates and lists
the assets without calling the API, `--force` replaces existing assets, and
`--no-release` on `deploy-site.sh` skips the upload.

The same run publishes the static mirror: `scripts/site-mirror.sh` stages
`site/dist-mirror/` (a copy of `dist/` with the canonical base rewritten to
`https://hakt0r.github.io/dominux` in `index.html`, `install.sh` and
`latest.json`, plus `.nojekyll`), verifies the mirror, and force-pushes it as a
generated orphan `gh-pages` branch to the `github` remote from a temporary git
repository. The working tree and `main` are never touched. The mirror carries
the page, assets, `install.sh`, `latest.json` and `SHA256SUMS`; the artifact
itself is served from GitHub Releases.

After the canonical push it checks `https://dominux.hktr.de/latest.json` and
performs a `HEAD` on the release asset URL. It then pushes `gh-pages` and
checks `https://hakt0r.github.io/dominux/latest.json`; if Pages is not enabled
yet the release still succeeds and prints the one-time enable hint (repository
Settings → Pages → Deploy from branch `gh-pages` / root, or the Pages API).
`--no-mirror` skips the mirror, `--no-deploy` stages both trees without
pushing, `--dry-run` prints the release and both push commands, and
`--no-release` skips the GitHub Release upload. Overrides:
`DOMINUX_DEPLOY_NODE`, `DOMINUX_MIRROR_BASE`, `DOMINUX_MIRROR_REMOTE`,
`DOMINUX_RELEASE_REPO`, `DOMINUX_VERSION`, `--host`, `--mirror-base`,
`--mirror-remote`, `--release-repo`.

## Headers

`app/index.js` sets `x-content-type-options: nosniff`,
`referrer-policy: no-referrer` and a CSP that allows only same-origin assets,
inline styles and the one inline script. `/latest.json` and `/SHA256SUMS` are
`no-store`.
