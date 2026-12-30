# Third-party notices

dominux is distributed under the MIT + No Capture License (MITNC-1.1) (see [`LICENSE`](./LICENSE)).
This file records attribution and provenance for the components embedded in or
loaded by a dominux release; it is validated against `native/libs.manifest` and
`native/vendor/manifest.json` by `scripts/license-check.sh`.

## dominux native libraries

All dominux native libraries are built from dominux's own C sources and carry
the dominux MITNC-1.1 license.

| Component | Version | Upstream URL | Source SHA-256 | SPDX | Linkage | Path | Patches |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `libdominux.so.1` (`libdominux.so`) | dominux | local repository | pinned by git commit | LicenseRef-MITNC-1.1 | built as a shared library, embedded | [`native/dominux_shim.c`](./native/dominux_shim.c) | none |
| `libdominux-wl.so.1` (`libdominux-wl.so`) | dominux | local repository | pinned by git commit | LicenseRef-MITNC-1.1 | built as a shared library, embedded; statically links vendored `wayland` (MIT) and `libffi` (MIT) | [`native/wayland/`](./native/wayland) | none |
| `libdominux-popup.so.1` (`libdominux-popup.so`) | dominux | local repository | pinned by git commit | LicenseRef-MITNC-1.1 | built as a shared library, embedded; optional runtime `dlopen` of system GTK 3 / WebKitGTK 4.1 | [`native/popup/`](./native/popup) | none |
| `libdominux-audio.so.1` (`libdominux-audio.so`) | dominux | local repository | pinned by git commit | LicenseRef-MITNC-1.1 | built as a shared library, embedded; optional runtime `dlopen` of system ALSA (`libasound.so.2`, not redistributed) | [`native/audio/`](./native/audio) | none |
| `libdominux-bt.so.1` (`libdominux-bt.so`) | dominux | local repository | pinned by git commit | LicenseRef-MITNC-1.1 | built as a shared library, embedded; no BlueZ, `libbluetooth` or kernel headers copied or linked | [`native/bt/`](./native/bt) | none |
| `libdominux-icon.so.1` (`libdominux-icon.so`) | dominux | local repository | pinned by git commit | LicenseRef-MITNC-1.1 | built as a shared library, embedded; statically links vendored `stb_image` (MIT) and `nanosvg` (Zlib) | [`native/icon/`](./native/icon) | none |

`libdominux-popup.so.1` is the single rung-e exception: on a host that has
GTK 3 and WebKitGTK 4.1 it loads those system-provided libraries through its
ELF `NEEDED` entries (GTK 3, WebKitGTK 4.1, libsoup, glib, gobject, cairo,
gdk, javascriptcoregtk, X11). They are not redistributed by dominux and remain
under their own upstream licenses. Without them the popup feature is not built
and all other dominux features continue to work.

## jsrex runtime

A dominux release embeds the jsrex runtime, compiled from the sibling jsrex
workspace. Its complete attribution is shipped verbatim as
[`jsrex/third-party-notices.md`](./jsrex/third-party-notices.md); the jsrex MITNC-1.1
license is shipped as `jsrex/LICENSE`.

| Component | Version | Upstream URL | Source SHA-256 | SPDX | Linkage | Path | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| jsrex runtime | jsrex pin | sibling jsrex workspace | pinned by git commit | LicenseRef-MITNC-1.1 | embedded runtime | `jsrex/third-party-notices.md`, `jsrex/LICENSE` | see jsrex notices |
| V8 | embedded | https://v8.dev/ | pinned by jsrex | BSD-3-Clause | statically linked in jsrex runtime | jsrex notices | JavaScript engine |
| ICU | embedded | https://icu.unicode.org/ | pinned by jsrex | Unicode-3.0 | statically linked in jsrex runtime | jsrex notices | Unicode data and i18n |
| `deno_core` and Rust crates | pinned | https://crates.io/ | pinned by jsrex `Cargo.lock` | MIT / Apache-2.0 / BSD / ISC | statically linked in jsrex runtime | jsrex notices | see `jsrex/third-party-notices.md` |
| vendored JavaScript modules | pinned | see jsrex notices | pinned by jsrex | MIT / Apache-2.0 | embedded assets | jsrex notices | preact, signals-core, htm, h3, hls.js |

## Vendored native libraries

Vendored native code lives under `native/vendor/<name>/` with its upstream
`LICENSE`, `NOTICE` (when present) and `SOURCE` provenance pinned by SHA-256.
The machine-readable list is [`native/vendor/manifest.json`](./native/vendor/manifest.json).

| Component | Version | Upstream URL | Source SHA-256 | SPDX | Linkage | Path | Patches |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `stb_image` | 2.34 (21866938dc82) | https://github.com/nothings/stb | `dfc2aadda6295f67f677587773f25e5bf8c8ad427ed0db7c518525c91e72e020` | MIT (dual MIT / Public Domain, MIT elected) | static in `libdominux-icon.so.1` | [`native/vendor/stb_image/`](./native/vendor/stb_image) | none |
| `nanosvg` | 239e102ec2c6 | https://github.com/memononen/nanosvg | `e34fd5d084be106cea972d19ce5d27fd96d17ba89f8d06bdceee058420c8b2b0` | Zlib | static in `libdominux-icon.so.1` | [`native/vendor/nanosvg/`](./native/vendor/nanosvg) | none |
| `wayland` (libwayland-server) | 1.26.0 | https://gitlab.freedesktop.org/wayland/wayland | `56b3a985cbfe17a926e3bcf037e4d374f44eaa33f3a4b364549dddf0d324cebc` | MIT (Expat) | static in `libdominux-wl.so.1` | [`native/vendor/wayland/`](./native/vendor/wayland) | none |
| `libffi` | 3.4.6 | https://github.com/libffi/libffi | `b0dea9df23c863a7a50e825440f3ebffabd65df1497108e5d437747843895a4e` | MIT | static in `libdominux-wl.so.1` | [`native/vendor/libffi/`](./native/vendor/libffi) | none |

LGPL-licensed libraries are not statically linked into a dominux library: they
must be loaded from the system with `dlopen` or shipped as a separate,
replaceable shared object with corresponding source and a relinking/source
offer recorded here. GPL, AGPL, SSPL and BUSL code is never shipped.
