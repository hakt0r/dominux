# Handoff — dominux desktop on DRM

Branch `main`. Host `user1@host1.local`: Intel Meteor Lake-P, 2880x1800 eDP at **120 Hz**, **244 DPI**, prime scanout.
Gate: `target/release/jsrex test 'projects/dominux/tests/**/*.test.js'` -> **52 files / 482 tests, 0 failed**.

## Xfr low-hanging fruit: network transparency, hierarchy, input filter

Xfr's differentiators were re-read and the cheap ones landed:

- **TCP transport** (`src/server/loop.js`, `native/dominux_shim.c`).
  `-listen tcp` binds `0.0.0.0:(6000 + display)` with `-port` override;
  `-nolisten tcp|unix` removes one; `-listen all` binds both. Accepted sockets
  get `TCP_NODELAY`. `dx_socket_tcp`, `dx_bind_tcp`, `dx_set_nodelay`,
  `dx_peer_addr` are the only new shim symbols. The lock file is unix-only.
- **Access control** (`src/server/access.js`, `src/server/core/hosts.js`).
  `ChangeHosts`/`ListHosts`/`SetAccessControl` back `xhost`; enabled by default;
  unix clients and TCP loopback are always admitted; other TCP peers need an
  entry. Verified with `xhost` from a non-loopback LAN address (refused, added,
  allowed, removed, refused, `xhost +` allowed) and with a real
  `MIT-MAGIC-COOKIE-1` file (correct cookie opens the TCP display, a wrong one
  is refused).
- **XInput2 hierarchy** (`src/ext/xinput.js`). `XIChangeHierarchy` now does
  `AddMaster` (pointer/keyboard pair), `RemoveMaster` (honours `return_mode`),
  `AttachSlave`, `DetachSlave`. `HierarchyChanged` is still not emitted and
  routing still targets the core pair, so `xinput create-master/attach` works
  but does not create a second live seat.
- **Seat/input split** (`src/config.js`, `src/backend/evdev.js`). `-input
  eventN,NAME,PATH` filters evdev devices per instance, so two GPUs plus two
  input sets are two seats today. One card with two outputs is not split yet.
- Docs: `docs/NETWORK.md`, `docs/CLI.md`, `docs/PROTOCOL.md`, `README.md`,
  `ROADMAP.md`. Tests: `tests/access.test.js`, `tests/hosts.test.js`,
  `tests/config-listen.test.js`, `tests/xinput-hierarchy.test.js`.

Not taken: live window migration, uinput forwarding, per-master routing,
SaveSet retention, namespaces. The first three need multiseat plumbing; the
last two are protocol completeness rather than Xfr-only features.

## Pacing is nominal on every client path (0.3.3)

One panel clock (`vblank.js`, anchored on `DRM_EVENT_FLIP_COMPLETE`, 120.00 Hz)
drives all four mechanisms, measured on hardware with probes kept in `scripts/`:

| path | probe | result |
| --- | --- | --- |
| GLX swap interval | `vsyncprobe.c` (local) | 8.333 ms = **120.00 fps**, 0 late; interval 2 = 60.00; interval 0 = 496 fps |
| XPresent | `presentprobe.c` | immediate **120.00 fps**, scheduled target **0 µs** error, divisor 2/3 = 60.00/40.00 fps, `NotifyMSC` 6 per 51 ms |
| Wayland | `wlframe-client.c` | `wl_surface.frame` **120.02 Hz**, presented interval 8333 µs, vsync error 79.7 µs; `wp_presentation` reports `refresh_nsec` 8333333 |
| XSync | `syncprobe.c` | alarm per counter bump (90/90), absolute MSC alarm on the requested vblank, `_NET_WM_SYNC_REQUEST` 20/20 |

Fixes this round: presents queued to the next vblank, unclamped `target_msc`,
real `Copy`/`Flip` mode, `IdleNotify` held until the CRTC is off the pixmap,
Wayland frame callbacks paced to vblanks with a time-domain target, `wp_presentation`,
XSync deadline publishing (alarms no longer need page flips), a closed client's
Present eid is released, `nested.js`/headless tick XSync, and the engine watchdog
honours a declared blocking poll (`expectBlock`) so an idle session is silent.

Note: `i3` on this box is built without `libxcb-sync`, so **i3 itself never uses**
`_NET_WM_SYNC_REQUEST`; the server side is complete and proven by `syncprobe`.

## Previous round — gaming/video performance

Measured on host1, real DRM session, `--session dominux`, 2880x1800 @ 120 Hz:

| | before | after |
| --- | --- | --- |
| OpenGL | **no GLX at all** (`No matching fbConfigs`) | `direct rendering: Yes`, Mesa iris, GL 4.6 |
| `glxgears` | — | **116–120 fps** (vsync to the real panel refresh) |
| panel refresh seen by clients | `0.03 Hz` (fake 60 Hz Present clock) | **119.9996 fps**, RANDR dotclock fixed |
| `mpv --vo=x11` 1080p60 | **hung forever** (no MIT-SHM Completion) | plays, exits, ~60 fps |
| `mpv --vo=gpu` fullscreen 1080p60 | 6 drops, ~20 % server CPU | **0–1 drops**, **~12 %** server CPU |
| direct scanout | — | fullscreen client buffer flips the primary plane (`fb=568`), composed fallback |
| idle server CPU | 4.7 % | **1.1 %** |
| compositor cost, moving rect | full-screen repaint + 20 MB transfer + GPU wait | damage-only compose, cached wallpaper, damage-sized copy, no per-frame wait |

What made it work:

- **GLX/DRI3.** `GLX_TEXTURE_TARGET` had the wrong protocol values (`Bit2D=0x1`);
  Mesa compares `BIND_TO_TEXTURE_TARGETS` and rejected every FBConfig. Also
  fixed the `DRI3.PixmapFromBuffers` four-slot wire layout.
- **Present.** Real vblank clock (`src/backend/vblank.js`) anchored on
  `DRM_EVENT_FLIP_COMPLETE`; `target_msc`/divisor/remainder honoured.
- **RANDR providers.** `RRGetProviders`/`RRGetProviderInfo` report one
  `modesetting` provider; without it **mpv disables XPresent** (its
  `has_mesa` heuristic) and never reaches the present path.
- **Direct scanout** (`src/backend/direct.js`, `scanout.js`): fullscreen,
  borderless, no occluding sibling, no ink cursor → KMS framebuffer on the
  client's dma-buf and a page flip; safe exit on any damage/geometry change.
  `DOMINUX_DIRECT_SCANOUT=0` or `"directScanout": false` disables it.
- **Damage-driven compositor** (`compositor.js` + `damage.js`): scene snapshot
  dirties old+new boxes for move/resize/unmap/z-order, wallpaper is rasterised
  once, `renderer.transfer` copies only damage rects, no `flush({wait:true})`.
- **Lifetime bugs.** MIT-SHM `sendEvent`/Completion was never implemented (mpv
  spun), `SetCloseDownMode(RetainPermanent)` was ignored (wallpaper vanished
  when `feh` exited), `DRI3.close` could close a reused fd (42 % idle spin),
  and client dma-bufs are now pinned across async import/readback.
- **Engine.** `op_os_read` treated its 30 s deadline as EOF and closed the
  child's pipe; the session runner then SIGPIPE-killed the server on its next
  log line (the `direct scanout` message when mpv went fullscreen). The pipe now
  stays open on timeout and the runner retries; every child exit is logged with
  code and signal.

Closed since the measurements above:

- **Hardware cursor.** i915 only accepts square power-of-two cursor widths of
  64/128/256 with pitch `width * 4`; the buffer was 32×32, so `CURSOR2`
  answered `EINVAL` and every session fell back to the software cursor. The
  plane is now sized from `DRM_CAP_CURSOR_WIDTH/HEIGHT`, installed as an
  overlay, and direct scanout stays active while the pointer is visible
  (`DOMINUX_HW_CURSOR=0` forces the old path). Fullscreen 1080p60 with the
  pointer moving: **~12.5 %** of one core, 1 dropped frame in 10 s, versus
  ~30 % composed.
- **Captures before the first client frame** compose the scene (wallpaper, bar,
  window frame) instead of replaying a client buffer. `import -window root`
  150 ms into a fullscreen `mpv` returns the wallpaper, not black.
- **Idle wakeups.** `server/loop.js` now sleeps up to 60 s when no fd, present
  deadline or repeat timer is pending, and only yields to the engine after an
  iteration that saw work. The server's main thread measured **0 jiffies in
  30 s**; the loop is silent when nothing changes.
- **Closed stdout.** `op_core_print` routes through a fallible write: `EPIPE`
  drops the line instead of aborting (`console.log` inside a V8 callback used to
  escalate a panic into a non-unwinding abort). `jsrex eval '…console.log…' |
  head -2` exits 0.

Remaining, engine-level: none for idle. The `jsrex-ring-driver` thread used
to park on 1–2 ms slices and cost ~0.5 % of a core continuously with a silent
server loop; it now blocks in `io_uring_enter` until a completion or a `poke`,
measured at 0 jiffies and 0 wakeups per 30 s idle.

## Previous round (0.3.0, waylandX complete)

- **dmabuf.** `zwp_linux_dmabuf_v1` (linear, plane 0) with `dxwl_buffer_fd`
  handing the X side a duplicated plane fd; the mapper imports it through the
  DRI3 path and falls back to the shm copy when the import is refused.
- **Popups and subsurfaces.** `xdg_popup` becomes an override-redirect child of
  the root at parent+offset; subsurfaces paint into the parent window with
  ancestor clipping. Verified: the client's popup appeared at `120x80+30+40`.
- **Decoration and scale.** `zxdg_decoration_manager_v1` answers server-side
  (`mode=2` in the protocol — i3 draws the frame) and
  `wp_fractional_scale_v1.preferred_scale` follows the session DPI.
- **Clipboard both ways.** `wl_data_device_manager` v3: `xclip` on the X side
  read the Wayland client's selection (`WAYLAND-TO-X-HELLO`), and the client
  read `X-TO-WAYLAND-HELLO` back after `xclip -i`. INCR on the X side. Drag and
  drop is still a no-op.
- **`dxwl_dyn_post_event` bug.** The `?` nullable marker consumed an argument
  slot, so nullable objects (e.g. `data_device.selection`) were marshalled as
  NULL.
- Open: drag-and-drop, `zwp_primary_selection`, touch, and a Wayland-shaped
  `xdg_app_id`→desktop-entry lookup for icons.

## Previous round (0.2.5, waylandX)

- **dominux now speaks Wayland.** A libwayland client connects to
  `$XDG_RUNTIME_DIR/dominux-<display>-wayland`, its `xdg_toplevel` becomes a real
  X window that i3 manages, `wl_shm` commits are copied into the window, and
  `xdg_surface.configure` follows the X size. Verified: `"waylandX hello"` in
  `xwininfo`, its `0xFF3366CC` buffer at the right pixels in `import`.
- **Input reaches it.** `wl_keyboard` carries an XKB keymap built from the
  server's own keymap; `wl_pointer` gets enter/motion/button/axis. `xte` on the
  X side produced `key 30`, `dep=1` for Shift, button 272, axis -120.
- **`rt:ffi` gained callbacks.** `lib.callback(sig, fn)` hands a C trampoline to
  native code and delivers recorded invocations to the handler. The trampolines
  are a fixed pool (no libffi) and delivery is one tick later — the engine holds
  `OpState` for the whole body of an op, so a native call cannot nest back into
  JS. Listeners work; comparators (`qsort`) do not.
- **Enter/leave are per client.** The host was sending surface objects to every
  client's keyboard/pointer; a second client made libwayland log a protocol bug.
- Still open: `xdg_popup` is accepted and ignored, no dmabuf, no data-device
  (clipboard/DnD), no subsurfaces, no xdg-decoration or fractional scale.

## Previous round (0.2.4, single binary)

- **A release is one binary.** `build-release.sh` compiles `scripts/standalone.js` once and ships
  `dominux-<version>-linux-<arch>.gz` (33 MB): runtime, CLI, server, source tree, `contrib/` fonts,
  wallpaper, theme and the native shim are all inside it. No tree, no second executable, no manifest.
- **One entry, two roles.** `standalone.js` imports `boot()` from `src/main.js` and dispatches on argv:
  `dominux-server` or `--server` runs the X server, anything else the CLI. `src/main.js` self-runs only
  when it is the entry, so `jsrex run src/main.js` still works; `session.js` spawns `<exe> --server`.
- **The binder no longer kills a compiled CLI.** `rt:serve` binds only an entry that exports `fetch` or
  `create`; a compiled CLI is left alone (`jsrex` 60513203). Without it every dominux command exited
  with `the entry exports undefined as fetch`.
- **Shim.** `install` writes the embedded `libdominux.so.1` into `versions/<v>/lib`; the server finds it
  via `DOMINUX_SHIM` (set by session), then `../lib` next to the executable, then the old candidates.
- **`current` actually moves.** `mv -f tmp current` dereferenced the symlink (it points at a directory),
  so installs of 0.2.3 still ran 0.1.x/0.2.1. Now `mv -fT` with a fallback, stale `.current.*` reaped,
  and the installer warns when the linked binary reports the wrong version.
- **The compiler must not live in the compile tree** — it embedded itself and doubled the artifact.
- **Deploy nodes no longer cap a bundle at 64 MiB.** `js/rt/deploy/bundle.js` default is a 512 MiB
  sanity bound, `rt:gateway` forwards `maxBytes`/`maxFiles`, and node1's entry names the limit. The
  runtime on node1 was replaced (`bin/jsrex.bak.20261031c` is the rollback) and a 67 MB bundle now
  deploys and serves there. The release is still gzipped because 33 MB downloads better than 82 MB,
  not because of a limit.
- Live release: 0.2.4, sha256 `5a0bc972…427ef`, https://dominux.hktr.de.
- node1 runs jsrex `95eb7558`; `jsrex deploy --list --node node1` is the health check, `bin/jsrex.bak.*`
  are the rollbacks.

Running sessions are not restarted by an install: the lock still showed a 0.2.3 session on :2 after
0.2.4 was installed, so `dominux session --stop` then start is the switch.

## Previous round (0.2.3, deployed)

- **The installer no longer leaves `current` behind.** `mv -f tmp current` dereferenced the `current`
  symlink (it points at a directory), so the temp link landed *inside* the old version tree and
  `current` stayed on the previous release — an install of 0.2.3 still ran 0.2.1. The link is now
  replaced with `mv -fT` (falling back to `rm` + `mv`), stale `.current.*` links are reaped, and the
  installer reports if the linked binary's `version` disagrees with what it installed.

- **Idle is silent and input is immediate.** The prime scanout called SETCRTC for every damaged frame
  (~9 ms), and the loop composed on a timer. It now modesets once, composes only on drawable/cursor
  damage, and polls at the next key-repeat deadline. Measured on host1: **0 user+sys ticks over 10 s idle**
  (was ~3.6 % CPU), and a keypress renders within 0.2 s. `xev` confirms keys are delivered; typed text
  and `cat` output persist across commands.
- **A window's prompt no longer disappears.** `ChangeWindowAttributes` repainted the whole window whenever
  a background field was present, even unchanged (xterm re-sets its background). It now repaints only on
  a real change.
- **Keybindings trimmed** to what was asked: media keys, `mod+q` kill, `--release mod+Shift+q` xkill,
  arrow focus/move, plus the previous defaults. The layout/resize-mode/ten-workspace/launcher changes are
  reverted. `GrabKey` now parses ownerEvents and the key from the correct request bytes.
- **Large uploads work.** The TLS client streams request bodies over h1/h2 with a bounded 256 KB queue
  and flow control, and `push_bundle` streams bundles over 4 MB. The 62.3 MB 0.2.3 tarball deploys.
- **Compile binder** (bundle v2 markers, `--config`): a compiled entry that exports `fetch`/`create`
  binds its own listener; an entry that exports neither is skipped, so the dominux CLI/server still run.
- Live release: 0.2.3, sha256 `2896d31c…37614`, https://dominux.hktr.de.

## Previous round (0.2.3 notes)

- **A window's prompt no longer disappears.** `ChangeWindowAttributes` called `window_background`
  whenever a background field was present, even when the value was unchanged; clients such as xterm
  re-set their background, which filled the window and erased the prompt. The repaint now happens only
  on a real change. Verified with timed captures: the prompt and typed output persist.
- **The generated i3 config carries the preferred keys**: ten workspaces (`mod+0`), arrow focus/move,
  `mod+h/v` splits, `mod+s/w/e` layouts, a resize mode on `mod+r`, `mod+q` kill and `--release
  mod+Shift+q` xkill, media/display/screenshot bindings (only when the tool exists), and
  `rofi -modi drun,run -show run`.
- XTEST keys are delivered to the focused xterm (verified with `xev`); terminal colours match the theme
  (`#08080f`). Remaining shell oddities are the user's zsh line editor, not the server.

## Previous round (0.2.2)

- **XKB notifications are framed correctly.** Events now use the extension's `firstEvent` as the
  response type with the xkbType in byte 1; we were sending `firstEvent + subcode`, so every client
  discarded them. rofi never saw `StateNotify`, kept Mod4 latched from the keypress that launched it,
  and its unmodified Return/Escape bindings never matched: Enter fell through to text insertion and
  Escape did nothing. Verified with a uinput keyboard: Enter launches, Escape closes.
- **Release 0.2.2 is live** at https://dominux.hktr.de (62 MB, sha256
  `fc1837c5…ec2d11`). It ships the compiled `bin/dominux` + `bin/dominux-server`. `bin/jsrex` is
  omitted from the desktop tarball (`--no-runtime`); `--rig` still includes it. The deploy endpoint
  resets large uploads, so the release stays under ~64 MB.
- **`fetch` takes `timeoutMs`** (default 30 s, capped at 1 h) and the bundle push asks for 10 minutes.

## Previous round (64e20a5)

- **Menus get the keyboard.** `GrabKeyboard`/`GrabPointer` were stubs that replied `Success` and stored
  nothing, so rofi held a grab it never received keys for and looked hung. Active keyboard/pointer grabs
  are now real: routing before passive grabs/focus, time checks, `Success`/`AlreadyGrabbed`/
  `NotViewable`/`InvalidTime`, owner-only ungrab, and a grab is dropped when its client or window goes
  away. Verified by driving rofi on :1: `Super+d`, type `xterm`, select XTerm, Enter launches it.
- **`jsrex compile` is the shipping path.** `bin/dominux` (CLI) and `bin/dominux-server` are standalone
  executables; release/install/session prefer them and fall back to `jsrex run` in a dev checkout.
  `scripts/build-standalone.sh` and `make standalone` build them. Two runtime fixes were required:
  compiled bundles now receive argv, and embedded asset reads strip `EMBEDDED_ROOT`.
- **Bundled font.** SauceCodePro Nerd Font Mono (4 faces, 9.1 MB, with licence) lives in
  `contrib/bundle/fonts/`, is installed per session into `~/.local/share/fonts/dominux`, and is used by
  i3, xterm and rofi. Verified at 1:1: Powerline, box-drawing and braille glyphs render (emoji still
  needs a host emoji font).

## What is fixed and verified on host1

- **HiDPI desktop.** The panel is 244 DPI while i3/rofi had 96-DPI metrics, so the bar and text looked
  broken and unreadable. The session now queries the server's DPI with `xdpyinfo`, publishes `Xft.dpi`,
  and scales pixel metrics (bar height 61, gaps 20/10, borders 5) while font sizes stay in points.
  The bar has a real background (`#12121d`), the focused workspace is a cyan-outlined chip with a white
  label, and status text is clean at 1:1. Captures confirm it.
- **No "black windows" / lost updates.** The optimal->linear export copy was verified byte-for-byte against
  the render image: a full-frame readback of `exportImage` differs from the root capture by a normalized
  `3.7e-5`. Rendering and blitting are correct. A ticker terminal updates cleanly for minutes; the
  "black xterm" seen earlier was the host's zsh prompt using glyphs the selected font does not draw
  (the Nerd Font is installed; xterm still needs the right `faceName`). The session's own xterm and
  the bundled rofi render correctly.
- **Physical input.** `user1` is now in the `input` group (993). After a restart the server opens all
  **18/18** `/dev/input/event*` devices. XTEST works, and real keystrokes/Super+d reached the session.
- **Component resolution.** Portals and keyrings installed under `/usr/libexec` are now resolved to
  their absolute paths instead of being reported missing (the session and `doctor` share the probe).
- **Display manager.** Resolved previous manager, idempotent switch/restore, detached restore from the
  greeter, `enable-now`/`restore-now` TUI verbs, copy-pasteable docs.
- **Session lifecycle.** One runtime directory per session+display, stale sockets reaped, bounded daemon
  restarts, `--stop` kills every recorded child.
- **Scanout fallback.** New `-scanout cpu` server flag forces the CPU scanout path (useful on lavapipe
  or when prime import misbehaves).

## Reproduce / inspect on host1

```sh
# deploy the worktree (not the installed release)
tar -cf - --exclude=.git --exclude=build --exclude=dist . \
  | ssh user1@host1.local 'tar -C /home/user1/.local/share/dominux/dev -xf -'

# start
LD_LIBRARY_PATH=/home/user1/.local/share/dominux/versions/0.2.1/lib \
  /home/user1/.local/share/dominux/versions/0.2.1/bin/jsrex run \
  /home/user1/.local/share/dominux/dev/tools/dominux.js session --backend drm --session dominux

# inspect
DISPLAY=:1 xdpyinfo | grep resolution          # -> 244x241 dots per inch
DISPLAY=:1 xwininfo -root -tree | grep i3bar   # -> 2880x61+0+0
DISPLAY=:1 import -window root /tmp/shot.png
DISPLAY=:1 xte 'keydown Super_L' 'key Return' 'keyup Super_L'   # terminal
DISPLAY=:1 xte 'keydown Super_L' 'key d' 'keyup Super_L'        # launcher

# stop
.../jsrex run .../dev/tools/dominux.js session --stop
```

Logs: `~/.local/state/dominux/dominux.log`, session stdout in `/tmp/dominux-session.out`, `dominux doctor`.

## Notes for the next agent

- `import -window root` reads the rooted render image; to inspect what KMS scans out, read back
  `state.backend.exportImage` (they were verified identical here, so a difference would be meaningful).
- Do not render into the linear exported dmabuf (ANV hangs); render optimal, then transfer.
- The zsh prompt on host1 uses Powerline/box glyphs. If they look missing in the session's xterm, point
  `*faceName` at `SauceCodePro Nerd Font Mono`; this is font selection, not a compositor bug.
- Keep the gate green; every file you touch is yours.
- Commit/push/release only when asked.
