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

Heavy services (pipewire, dbus, portals, keyrings) are intentionally not
vendored: their package names differ per distribution and their update cadence
is faster than the release channel. `docs/BUNDLES.md` has the mapping.
