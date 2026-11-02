# Handoff — dominux

`main` @ `84be568`. Hardware: `user1@host1.local`, Meteor Lake-P, 2880×1800 eDP @120 Hz, prime scanout.
Gate, from `/home/anx/Code/jsrex`: `target/release/jsrex test 'projects/dominux/tests/**/*.test.js'` → **95 files / 899 tests, 0 failed**.

host1 runs the working tree built as `0.6.2`:
`rsync` the tree to host1, then `JSREX=/home/user1/bin/jsrex-release sh scripts/build-standalone.sh` and
`dist/standalone/bin/dominux install --yes`. `install` is version-keyed: bump `src/version.js` or remove
`~/.local/share/dominux/versions/<v>` to redeploy the same version.

## Fixed, verified on hardware

- **Clicks reached no managed window, so no tray menu could open.** i3 puts a **passive `ButtonPress` grab with`pointerMode = Sync`**
  on every managed client and expects the server to replay the press with `AllowEvents(ReplayPointer)`; dominux wired
  `CORE.AllowEvents` to a no-op, so i3 took the press and the click vanished. Override-redirect windows (the launcher) were
  unaffected, which is why the launcher worked while the bar looked dead. `AllowEvents` now freezes the pointer for a Sync grab,
  queues motion/button events and replays them to the client under the pointer (`src/server/grabs.js`, `src/server/input.js`).
  Second, unrelated: `GetWindowAttributes` reported a **snapshot** of `mapState` taken at map time, so a client mapped before
  its frame stayed `IsUnviewable` forever; map state is now derived from the live ancestor chain (`windows.map_state`), which is
  also what the compositor and hit test use. Verified on host1: a right-click on `wifi` opens the network menu (640 px wide) and
  the bar survives; `Map State: IsViewable` for both the bar and its i3 frame.

- **A right-click on a tray item used to kill the bar, and the popup was scaled twice.** Two independent faults:
  (1) `libatk-bridge` segfaults in `spi_register_object_to_path()` when it cannot reach an AT-SPI bus, which is the
  state of the session at boot — the shim now sets `NO_AT_BRIDGE=1`/`GTK_A11Y=none`; (2) the popup is a GTK client, so GTK
  multiplied every size and position by `Gdk/WindowScalingFactor` while `src/tray/kit.js` already scaled the menu by the display
  record — a 320x120 menu at 2x landed at 640x240 and twice the requested offset, i.e. off-screen. The shim now pins
  `GDK_SCALE=1`/`GDK_DPI_SCALE=1` so the popup is a device-pixel surface like the launcher, and the kit keeps doing the scaling.
  Teardown also detaches the widgets before destroying them, so a queued blit idle cannot touch a freed surface.
  `DOMINUX_BAR_TRACE=1` logs every click with its hit, which is how all of this was found.

- **Tray menus are resident and the right size.** The native popup used to be destroyed on close, so every right-click rebuilt a
  GTK window, a `GtkOffscreenWindow`, a `WebKitWebView` and a fresh HTML load + snapshot. Close now hides (the window, view and
  rendered snapshot stay alive), the shim caches the rendered document + size (a reopen with the same document is a map, no WebKit),
  and a new `dx_popup_prefetch(html, w, h)` renders a menu hidden so the click path is a pure map. `src/tray/kit.js` grew
  `menu_metrics(milli)` and the host passes the session scale, so menus are 320x120 at 1x and 640x240 at 2x instead of always 1x.
- **Wayland outputs are told the scale.** `apply_wayland_scale` now also sends `dxwl_output` (integer scale + physical size) so
  clients that only read `wl_output` — not `wp_fractional_scale_v1` — see the change.
- **Magnify mode (opt-in, `magnify: true`).** `src/server/view.js` maps a **logical** coordinate space: the setup reply and RandR
  report `physical / scale`, the compositor paints every window box scaled up, input maps back down, and `state.scale` is held at
  1x so clients that honour XSETTINGS do not also scale themselves. Off by default and byte-identical when off; the logical-size
  path is not exercised by any session profile yet.

- **Live UI scale, end to end.** One record (`src/display.js`, `$XDG_RUNTIME_DIR/dominux/display.json`, milli-units) is the only
  source of truth; `dominux display scale 1.5` writes it and `dominux display` reads it. The server re-reads it every 250 ms and
  publishes it to both worlds: **XSETTINGS** (`src/server/xsettings.js` owns `_XSETTINGS_S0` on a server window and publishes
  `Gdk/WindowScalingFactor`, `Gdk/UnscaledDPI`, `Xft/DPI`, `Xft/HintStyle`, `Gtk/CursorThemeSize`, plus root `RESOURCE_MANAGER`)
  and **Wayland** (`wp_fractional_scale_v1` preferred scale re-sent to every surface in 120ths). The bar and the resident
  launcher read the same file: the launcher daemon rebuilds its surface and painter in place within 500 ms, so `$mod+d` at 1x
  and at 2x come from one process with no restart. Verified live on host1: property serial 2→3 and `Gdk/WindowScalingFactor`
  1→2 on change, `xrdb -query` following, and the same launcher daemon showing 760 px then 1520 px.

  `DOMINUX_DISPLAY` carries the path into every session child, because the server runs with the ambient `XDG_RUNTIME_DIR`
  (`/run/user/1000`) while the session's children get the private one.

- **The launcher is resident.** `dominux launcher --daemon` keeps the X connection, window, keymap, fonts
  and catalog alive; `$mod+d` toggles a **pre-painted** window, so showing costs one `PutImage` + `MapWindow`
  batch plus the keymap grab (1.1 ms of X traffic measured against a local X server). The toggle itself is a
  stamped file plus a rename, not a socket: the client must never `dlopen` the shim, because loading
  libdominux pulls in GTK/WebKit and cost **112 ms per activation** on host1 (measured with `strace -r`).
  Activation on host1 went **320 ms → 136–178 ms**; what is left is the compiled binary's own start-up
  (`dominux version` is 126 ms, `jsrex eval 1` is 20 ms) — a runtime concern, not a window one. Escape now
  hides instead of exiting; a cold start still works and becomes resident itself. Catalog scans are cached
  in `$XDG_CACHE_HOME/dominux/catalog.json` (cold `catalog` 166 ms → 6 ms). `DOMINUX_LAUNCHER_TRACE=1`
  prints per-phase deltas. Two wire bugs fixed on the way: `UngrabKeyboard` needs its 4-byte `time`
  (an empty body made the server answer BadRequest and desync the connection), and the client was missing
  `UnmapWindow`/`UngrabKeyboard`.

- **Backgrounds no longer paint over client pixels.** `MapWindow` used to re-fill a window the client had
  already presented into (white default, background-None ignored, i3 containers filling the workspace).
  Per-flip capture of a Zed start: full screen white (mean 247/255) then black, before; 26.75–26.99 with no
  frame-to-frame change >1.5, after.
- **RENDER clipping.** One clip attribute (region ⇄ depth-1 mask, `None` clears), clip origin lives on the
  picture, masks are sampled in destination coordinates, depth-1 pixmaps keep a CPU shadow. A differential
  probe against Xvfb is byte-identical; htop/byobu static parts and scroll clears are both correct.
- **Present copy order.** The copy waits for the client's fence page and the dma-buf write fence (both
  bounded), and a copy that cannot happen is reported instead of being "completed". *Unproven for any
  flicker*: it removes a real race, nothing more.
- **Input.** Interactive `xkill` works (grabbed events carry `child`, the grab cursor is installed and
  restored, a dead grabber's grabs are released). `Mod+Shift+q` = `xkill`, `Mod+q` = WM_DELETE.
- **Zed (GPUI) no longer aborts.** Its own crash log said `client.rs:1314:76 index out of bounds: the len
  is 0 but the index is 0`, which is `event.buttons[0]` in the XI2 Leave handler: our Enter/Leave bodies
  wrote `buttons_len = 0`, so the first pointer leave killed the editor. Enter/Leave/Raw now carry a real
  button array and Raw motion its valuator mask.
- **Pointer no longer snaps to the top-left.** Every absolute axis report used to mark the device as moved,
  so a resting touchscreen reporting `ABS_MT_POSITION 0,0` warped the pointer to the origin on every
  report. Touch presence is tracked now; a direct device only moves the pointer during a live touch.

## Open

1. **Intermittent whole-desktop freeze.** A terminal stops redrawing, the pointer stops updating, and
   `Mod+q`/xkill do nothing because the server itself is stalled (it was responsive minutes later). A tick
   over 120 ms now logs `slow tick` with per-phase timings — catch it there. Prime suspects: blocking GPU
   waits in `src/backend/vk/submit.js` (`vkWaitForFences` 5 s, `vkDeviceWaitIdle`), the serial present
   pump in `src/server/present.js`, or an await that outlives its client.
2. Moving or unmapping a window leaves stale pixels on the root (damage coverage in
   `src/backend/compositor.js` / `src/server/damage.js`).
3. Core GC clip rectangles are unimplemented; depth-1 masks written with `PutImage` or by scaled
   composites have no shadow yet (`src/server/bitmap.js`); an unreadable mask deliberately draws
   unclipped rather than hiding the surface.

## Working on host1

- Root without a password: tmux session `0` is already root (`sudo su`).
- `sh /home/user1/bin/hwreset.sh` (absolute path only) unwedges the session; never put `dominux`/`domtrace`
  in a `pkill -f` pattern.
- Screenshots: `DISPLAY=:1 import -window root ppm:/tmp/x.ppm` — never `xwd -root`, its full-screen
  GetImage reply comes back partly black. Synthetic input: `DISPLAY=:1 xte '…'`.
- Zed: `python3 /tmp/zedlaunch.py /usr/libexec/zed-editor` (borrows the bar process's env).
- Frame-level truth: `.debug/framedump.js` plus the `commit_prime` hook dumps one PPM per scanned-out
  frame; keep it out of commits.

## Rules

- Keep the gate green; every file you touch is yours.
- No instrumentation survives a commit. Do not commit or push unless asked.
- `src/bar`, `src/launcher`, `src/tray`, `src/dbus`, `src/notify` may carry another agent's work — leave it.
