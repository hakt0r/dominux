# dominux site

The homepage at `https://dominux.hktr.de` plus the release installer. Plain
HTML, hand-written CSS, one inline script and one small module for the live
feature tour. No CDN, no webfonts, no framework, no telemetry, no third-party
requests.

## Files

| File | Role |
| --- | --- |
| `index.html` | the page: logo, wordmark, spec emblems, install card, latest build, feature tour, features, trust, footer |
| `styles.css` | the whole visual system |
| `tour.css` | feature carousel layout, active icon and slide transitions |
| `tour.js` | feature carousel keyboard, swipe and icon navigation |
| `assets/features/` | live dominux 0.12.1 screenshots (WebP) + `manifest.json` captions/proof notes |
| `assets/features/demo.*` | boot-to-desktop demo video, 800×600: `demo.webm` (VP9), `demo.mp4` (H.264) and `demo-poster.webp`, the first carousel item |
| `assets/logo.svg` | the gremlin with its doodles, vector, used by the project README |
| `assets/logo_plain.svg` | the gremlin without the doodles, used by the homepage |
| `assets/logo_mono.svg` | the mono stencil, used as the favicon |
| `assets/logo_mono.png` | the same stencil, 472×490, the PNG/touch fallback |
| `assets/logo.png` | the doodled gremlin, 512×512, kept for the README |
| `app/index.js` | the deployed jsrex entry; wraps `staticHandler` with security and cache headers |
| `install.sh` | the auditable POSIX installer |
| `dist/` | generated staging tree; never edit, never commit |

`app/index.js` is copied to `index.js` at the root of `dist/`, so
`staticHandler` serves `index.html` for `/` and everything else from the same
directory.

## The manifest

`/latest.json` is a single flat object:

```json
{
  "version": "0.12.3",
  "url": "https://dominux.hktr.de/releases/dominux-0.12.3-linux-x86_64.gz",
  "sha256": "…64 hex…",
  "size": 12345678,
  "builtAt": "2026-12-25T12:00:00Z",
  "commit": "89b68f1",
  "notes": "optional one-line note"
}
```

`url` is absolute and is what both the page and the installer download.
`/SHA256SUMS` is published beside the manifest and carries the same digest.
A release is a single gzipped executable; the installer decompresses and runs
it. Legacy `.tar.gz` releases are still accepted by the installer.

## Install

```sh
curl -fsSL https://dominux.hktr.de/install.sh | sh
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
scripts/deploy-site.sh --version 0.12.3
# or: make site
```

The script stages `site/dist/` (page, styles, `assets/`, installer, `index.js`,
the `.gz` artifact under `releases/`, `latest.json` and `SHA256SUMS`), verifies
the staged artifact against the manifest, then mints a short-lived deploy token
and pushes:

```sh
jsrex token mint node1 --preset deploy --ttl 3600
jsrex deploy site/dist --host dominux.hktr.de --node node1 --entry index.js
```

Without `--tarball`, the script uses `dist/release/dominux-$VERSION-linux-x86_64.gz`
when it exists, otherwise the artifact named by `dist/release/latest.json`
(for example `dominux-0.12.3-linux-x86_64.gz`). The staged manifest is
regenerated from the artifact, keeping `builtAt`, `commit` and `notes` from the
build when present.

After the push it checks `https://dominux.hktr.de/latest.json` and performs a
`HEAD` on the artifact URL. `--no-deploy` stops after staging; `--dry-run`
prints the two push commands without running them.

## Headers

`app/index.js` sets `x-content-type-options: nosniff`,
`referrer-policy: no-referrer` and a CSP that allows only same-origin assets,
inline styles and the one inline script. `/releases/*` is immutable for a year;
`/latest.json` and `/SHA256SUMS` are `no-store`.
