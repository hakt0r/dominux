# bundle drop-ins

The release ships no desktop binaries beyond `jsrex` and the native shim. A
component is resolved in this order:

1. **inherit** — in a nested session, the host's dbus address, sound socket or
   bus service is used as-is.
2. **system** — a binary on `PATH` (`i3`, `rofi`, `alacritty`, `dbus-daemon`, …).
3. **bundle** — a drop-in at `share/dominux/contrib/bundle/<component>/<binary>`.
4. **missing** — reported by `dominux session --plan`.

That keeps the tarball small and makes an air-gapped install possible: put a
statically linked `rofi` in `bundle/launcher/rofi`, or an `i3` in
`bundle/wm/i3`, and the session uses it without touching the host.

```sh
mkdir -p ~/.local/share/dominux/current/share/dominux/contrib/bundle/launcher
cp ./rofi ~/.local/share/dominux/current/share/dominux/contrib/bundle/launcher/
dominux session --bundle --plan
```

The id is the component id from `tools/session/components.js`. Name the file
exactly as the resolver expects (`rofi`, `i3`, `dbus-daemon`, …).

## fonts

`bundle/fonts/` is a special asset, not a component binary. It ships four
SauceCodePro Nerd Font Mono faces plus `LICENSE.txt` (about 9.1 MB):

| File | Bytes |
| --- | --- |
| `SauceCodeProNerdFontMono-Regular.ttf` | 2 392 200 |
| `SauceCodeProNerdFontMono-Bold.ttf` | 2 388 728 |
| `SauceCodeProNerdFontMono-Italic.ttf` | 2 352 368 |
| `SauceCodeProNerdFontMono-BoldItalic.ttf` | 2 355 036 |
| `LICENSE.txt` | 4 578 |

At session start `tools/session/fonts.js` copies the faces to
`${XDG_DATA_HOME:-$HOME/.local/share}/fonts/dominux/` and runs `fc-cache -f`
when fontconfig is present. The user needs no root, and the bundled copy is
installed even when the same family already exists system-wide, so the desktop
looks the same on every host. Bundling the Mono family keeps the tarball lean:
the upstream distribution is ~100 MB of every weight and width.

Heavy services (pipewire, dbus, portals, keyrings) are intentionally not
vendored: their package names differ per distribution and their update cadence
is faster than the release channel. `docs/BUNDLES.md` has the mapping.
