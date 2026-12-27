# Daily-driver verification harness

Eight scenarios — video, gaming, browsing, vsync, fencing/updates, artifacts, input,
fd — driven by `projects/dominux/scripts/daily/`. Every test is non-interactive,
starts its own isolated `dominux session` (no WM, no bar, no components), and
stops it on exit.

Target rig: `host2` (Arch/CachyOS, NVIDIA RTX 3060, `/dev/dri/card1` +
`/dev/dri/renderD128`, greetd + Hyprland, user `lea`, root SSH available).
The harness itself is portable; pass the card/render node explicitly.

## Theoretical model (what the tests are actually measuring)

```
client (X11/XCB/GLX/Vulkan/Vulkan-WSI/VAAPI)
  │  wire requests: PutImage, RENDER, DRI3 PixmapFromBuffer, PresentPixmap, GLX SwapBuffers
  ▼
rt:x11/server/{connection,dispatch,core/*,ext/*}       wire parsing, resources, ext state
  ▼
src/server/{state,hooks,drawables,render_ops,present,damage-frame}.js
  │  present queue, fence waits, damage dirty set, render ops
  ▼
src/backend/{compositor,vk/*,scanout,direct,modeset,display,vblank,nested}.js
  │  compose into scanout image (or sample a presented dma-buf in place)
  ▼
DRM/KMS atomic commit + PAGE_FLIP (real KMS)   |   host X window + XPutImage (nested)
```

- **Present pipeline.** `PresentPixmap` enters `src/server/present.js`. A copy or
  sampling present is composed into an export buffer and completes when that frame
  flips (`flipDone` → `complete_present`); in multi-head mode a frame token spans
  every head carrying the frame, and source retention/idle-fence release waits on
  `heads_flipping` so no head is still scanning the source. A fullscreen 24-bit (or
  opaque-declared 32-bit) dma-buf pixmap may pass `present_direct` in
  `src/backend/direct.js` and flip the primary plane directly (`Flip` completion
  mode, `directPending`). GLX `SwapBuffers` and EGL/DRI3 swaps eventually issue the
  same Present/DRI3 path.
- **Clock.** `src/backend/vblank.js` anchors MSC/UST on real `DRM_EVENT_FLIP_COMPLETE`
  events and extrapolates by the mode's panel period between flips. `NotifyMSC`
  and `CompleteNotify` read that clock. In **nested** mode there is no DRM flip:
  `present.js` completes from a timer/vblank clock (`flip_driven` is false), so
  cadence is functional only, not a tear-free measurement.
- **Fences.** `PresentPixmap` may carry `wait_fence` (a DRI3 xshmfence page imported
  through `DRI3 FenceFromFD`) and `idle_fence`. `present_ready` gates delivery on
  `fence_done` (page value advanced past the imported value) plus the dma-buf
  implicit sync file (`present-fence.js`). On completion/retirement the server
  writes 1 to the idle fence page and emits `PresentIdleNotify`.
- **Damage / repaint.** Protocol draws call `mark_damage`; `damage-frame.js` turns
  pending damage into screen rectangles; `compositor.js` recomposes only those
  rectangles and `display.js` flips them. Window move/resize/unmap must damage both
  the vacated and the new region, and unmap must repaint what was underneath. In
  multi-head, root damage is composed once into the virtual-root image and each
  intersecting head blits its crop; the splash frame and splash-damage box are
  sized to the primary head, while the wallpaper cache spans the root.
- **Direct-scanout rules (`src/backend/scanout.js`).** Eligible only when KMS is live
  (`directEnabled`, not nested/headless), the window is mapped, depth 24 or opaque-
  32, borderless, has no mapped children or sibling above, covers the whole screen
  (or sits under full-screen ancestors), no software cursor is visible, and the
  pixmap depth/bpp/size/stride match. Any failure repaints through the compositor.
  Direct scanout is also refused while more than one head is active; the layout
  must return to a single active head first.
- **Capture.** `GetImage` and MIT-SHM `ShmGetImage` are deferred to a readback queue;
  `compose_for_readback` syncs a direct-scanned surface first, so screenshots see the
  live picture. Hardware/proxied cursors are not part of the readback image.
- **Cursor and refresh queries.** XFixes `GetCursorImage`/`GetCursorImageAndName`
  serialize the active `state.cursorPixels` (straight BGRA to premultiplied ARGB)
  with a change serial, so screenshot/recording tools that use XFixes see the sprite.
  `XFree86-VidModeExtension` reports the active mode from `hooks.ext.vidmode.mode`
  for Mesa/Chromium `glXGetMscRateOML`.

## Build and deploy on the test box

Do **not** build on Debian and copy binaries across distros; build on `host2`.
The Rust `jsrex` runtime is needed only at build time (`jsrex compile`).
On the test box you need: `gcc`, `pkgconf`, `libx11` headers, `libxext` headers
(for `XShmGetImage`), optionally `mesa`/`gbm` headers (for `direct-probe`),
`libxi` headers (for `xi2-probe`), and Linux `uinput.h` (for `uinput-probe`), plus
the test apps (`ffmpeg` with `ffplay`, `vainfo`, `glxinfo`, `glxgears`, `vkcube`,
`firefox`, `chromium`, optionally `mpv`, `vkmark`, and a VA-API driver such as
`libva-nvidia-driver`).

```sh
# from the jsrex checkout, copy the project to the test box
rsync -az --delete --exclude build --exclude dist --exclude target \
  --exclude 'native/*.o' --exclude 'native/*.so*' \
  projects/dominux/ lea@host2:dominux-src/

# on host2, as lea (JSREX must be an Arch-built jsrex binary/PATH entry)
cd ~/dominux-src
make -C native
JSREX=/path/to/jsrex sh scripts/build-standalone.sh
dist/standalone/bin/dominux install --yes --no-service
~/.local/bin/dominux doctor
~/.local/bin/dominux version
```

When `rt-*` modules changed (built into `target/release/modules/`), copy them
into the installed version after `install`:

```sh
rsync -az target/release/modules/ \
  lea@host2:.local/share/dominux/versions/<version>/bin/modules/
```

`dominux install` is version-keyed and refuses to overwrite a live version. To
redeploy the same version, bump `src/version.js` or remove
`~/.local/share/dominux/versions/<version>` before `install --yes`. The runner's
`--deploy` does these steps over SSH (rsync, `make -C native`,
`build-standalone.sh`, version-dir removal, `install --yes`) when given
`--jsrex /path/to/jsrex` (the path on the target). It never touches an installed
version while a session is running.

The JS test suite and Rust gate are separate; this harness only runs on a live
display:

```sh
target/release/jsrex test 'projects/dominux/tests/**/*.test.js'   # codec/unit gate
sh scripts/check.sh                                               # Rust + syntax gate
```

## Nested vs real KMS

**Nested** (`--mode nested`) is `dominux session --nested` on the host X display
(Hyprland's XWayland on `host2`). It uses the software compositor and presents into
a host X window. It is safe for protocol, pixel, capture, browse, video-normal and
fencing tests. It cannot exercise DRM flips, direct scanout, hardware cursor, or
Vulkan/dma-buf import (`nested` has no server Vulkan context); the scripts print
`SKIP` for KMS-only checks instead of claiming a pass.

Host display discovery, over SSH from `lea@host2`:

```sh
# Inside a Hyprland terminal, note DISPLAY and XAUTHORITY (if set):
env | grep -E '^(DISPLAY|XAUTHORITY)='
# Then from your workstation, pass them explicitly:
sh scripts/daily/run-daily.sh --remote lea@host2 --mode nested \
  `--host-display :0 --xauthority /run/user/1000/... --tests video,vsync,fencing,artifacts`

`--tests` accepts `video,gaming,browsing,vsync,fencing,artifacts,input,fd`;
`all` now runs all eight scenarios.
```

If `--host-display`/`--xauthority` are omitted, `sessionctl.sh` scans
`/tmp/.X11-unix/X*` for a socket other than the test display. Pass them explicitly
when XWayland requires a cookie.

**Real KMS** (`--mode kms`) needs DRM master and the seat. Stop greetd and the
user's graphical session first, run the tests as `lea` (not root), then restore
greetd. `desktop-ctl.sh` does this safely:

```sh
# what the runner does via root SSH (--root-remote root@host2) or sudo:
sh scripts/daily/desktop-ctl.sh status --user lea --card /dev/dri/card1
sudo sh scripts/daily/desktop-ctl.sh stop --user lea --card /dev/dri/card1 --vt 2
# ... run tests as lea ...
sudo sh scripts/daily/desktop-ctl.sh start      # restores greetd (back to login screen)
```

Equivalent manual commands:

```sh
ssh root@host2 'systemctl stop greetd.service'
ssh root@host2 'loginctl list-sessions --no-legend'
# For each lea wayland/x11 session (never your SSH session, Remote=yes):
ssh root@host2 'loginctl show-session <id> -p Name -p Type -p Remote --value'
ssh root@host2 'loginctl terminate-session <id>'
ssh root@host2 'fuser -v /dev/dri/card1'        # must be empty before starting
```

`desktop-ctl.sh stop` filters on `Name=lea`, `Type=wayland|x11`, `Remote!=yes`, waits
for the card to have no holders, and fails with the holders listed if it cannot
release it. It never uses a broad `pkill` and never kills `remote` sessions.
Never put `dominux`/`domtrace` in a `pkill -f` pattern (it matches the SSH shell);
use `pgrep -f "[d]ominux --server" | xargs -r kill -9`.

For a real seat/VT, log in on tty (or `chvt 2` and start from there); a server
started from SSH still acquires DRM master when the card is free, but real evdev
input needs the `input` group or a logind seat ACL (`dominux doctor` reports both).
Synthetic XTEST input used by the harness does not need evdev. Check permissions:

```sh
ls -l /dev/dri/card1 /dev/dri/renderD128
id -nG lea            # video/render for KMS; input for evdev
```

Always restore greetd when done. The runner's EXIT trap does this even on failure
when `--stop-greetd` was used.

## Running the harness

```sh
# local, nested (host X display; safe)
sh scripts/daily/run-daily.sh --local --mode nested --display 44 \
  --host-display :0 --tests all

# local, real KMS (sudo/stop-greetd prepares the desktop and restores it)
sudo -v   # if sudo needs a timestamp for -n
sh scripts/daily/run-daily.sh --local --mode kms --stop-greetd \
  --card /dev/dri/card1 --render-node /dev/dri/renderD128 --tests all

# remote, nested, script copy only (dominux already installed on host2)
sh scripts/daily/run-daily.sh --remote lea@host2 --mode nested \
  --host-display :0 --tests vsync,fencing,artifacts

# remote, real KMS, full deploy + all tests (root SSH stops/restarts greetd)
sh scripts/daily/run-daily.sh --remote lea@host2 --root-remote root@host2 \
  --mode kms --stop-greetd --card /dev/dri/card1 \
  --render-node /dev/dri/renderD128 --deploy --jsrex /path/on/host2/jsrex \
  --tests all
```

Useful flags: `--frames N` (vsync cadence frames), `--refresh HZ` (override xrandr),
`--duration SEC` (video/game), `--game-cmd 'CMD ...'` (run a game binary under a
private process group for `--duration`), `--require-vaapi` (fail instead of skipping
missing VA-API), `--tests a,b,c`, `--run-dir/--out-dir/--build-dir`. Each run prints
a `DAILY SUMMARY` and leaves logs/artifacts in the run directory. Remote evidence is
kept under `/tmp/dominux-daily.*` on the target (printed at the end).

The harness builds C probes with `scripts/daily/build-probes.sh` into the build dir
(`gcc -Wall -Wextra`, X11 headers required; `capture-probe` uses XShm when the
headers exist; `direct-probe` is optional and reports SKIP without gbm headers;
`xi2-probe` and `uinput-probe` are optional and skip with a hint without libXi /
`linux/uinput.h`).
Run individual probes/tests against an already running session:

```sh
D=:44
DISPLAY=$D scripts/daily/... # or:
DOMINUX_DAILY_DISPLAY=$D sh scripts/daily/test-vsync.sh --mode kms --log /path/to/dominux.log
```

## Scenario procedures, expectations and failure signatures

### 1. Video playback (`test-video.sh`)

- **Normal path (SHM/PutImage).** Generates a 640×360 testsrc2 clip with `ffmpeg`;
  plays it with `ffplay` under `SDL_VIDEODRIVER=x11 SDL_RENDER_DRIVER=software`
  (`XPutImage`/MIT-SHM PutImage) or `mpv --vo=x11`. `capture-probe watch` must see
  changing non-black frames while it plays; `ffmpeg -f x11grab` captures the root
  through MIT-SHM `ShmGetImage`. Expected: `video-normal ok`, `x11grab capture ok`.
- **VAAPI/DRM path.** KMS only. `vainfo` must report decode profiles; `ffmpeg
  -hwaccel vaapi -vaapi_device /dev/dri/renderD128 ... -f null -` decodes; then
  `mpv --hwdec=vaapi --vo=gpu` plays and the log must report VAAPI/hardware
  decoding while frames change on screen. Missing VA-API driver or `mpv` prints
  `SKIP` (or fails with `--require-vaapi`). Nested prints SKIP with the reason.
- **Failure signatures.** Playback window stays black/uniform → PutImage upload or
  `drawables.js`/`render_ops.js`; x11grab frozen (same frame every time) → MIT-SHM
  `ShmGetImage` path (`js/rt/x11/server/ext/mitshm.js`, stale-frame regression);
  mpv/Vulkan present stripes/corruption → `present.js`/`present-source.js`/DRI3
  import (`dri3.js`, `drawables.js`); VAAPI decode error → driver, not dominux.

### 2. Gaming performance (`test-gaming.sh`)

- `glxinfo -B` must report an OpenGL renderer; `glxgears` is timed vsynced and
  unlocked (reports FPS from its own `frames in ... FPS` line); `vkcube -c 240
  --width 800 --height 600` must complete 240 frames (timeout 30s), and in KMS its
  average must exceed 25% of the panel refresh; `vkmark` runs if installed.
- **Direct scanout.** In KMS, `direct-probe --frames 120` presents fullscreen gbm
  dma-bufs, requires `CompleteNotify` mode `Flip`, verifies the server log contains
  `direct scanout`, checks flip cadence, and exercises leaving/returning to direct
  scanout (overlay, second buffer) and unmap restoration.
- Optional `--game-cmd 'binary args'` runs a game in its own session for
  `--duration` while `capture-probe watch` requires changing frames, then kills the
  group. For Steam: start the game normally, or pass a game binary wrapper in
  `--game-cmd`; `steam -applaunch <id>` returns immediately and is not a reliable
  process-group handle, so the harness does not kill Steam automatically. While the
  game runs you can run `capture-probe watch --require-change` and
  `cadence-probe` from another shell.
- **Failure signatures.** `glxinfo`/`glxgears` GLX errors → GLX extension surface
  (`js/rt/x11/server/ext/glx.js`); `vkcube` fails/times out → Vulkan WSI/XCB Present
  path (`present.js`, `ext/present.js`); fullscreen present reports `Copy`/`Suboptimal`
  → direct scanout guard in `scanout.js`/`direct.js` (check the server log line
  `direct scanout failed`/`rejected` while running with `-verbose`); dropped MSC or
  low fps → `display.js` flip pacing, `vblank.js`, `direct.js`.

### 3. Browsing (`test-browsing.sh`)

Serves a local HTTP site and runs Firefox and Chromium (fresh profiles, X11 forced,
process-group cleanup) through three phases each:

1. **Render:** a green `#00ff00` page with black text and an animated box. Expect
   `wait-color 0,255,0` ≥ 5000 px, then `watch --require-change` seeing the box
   animate. A screenshot PPM is saved on failure.
2. **Scroll:** a tall red/blue/green page. Expect red first, then XTEST wheel down
   at `(500,400)` reaches blue, and before/after PPM snapshots differ.
3. **Video:** muted autoplay looping WebM/MP4 in a `<video>`; expect changing
   non-black frames over 4 s.

- **Failure signatures.** Page stays blank/background → renderer/compositor
  (`compositor.js`, `render_ops.js`, RENDER glyph/picture paths); Chromium startup
  logs ANGLE/GLX errors or GPU process dies → GLX ES profile and pbuffer handling
  (`ext/glx.js`, Chromium present-race regression); no scroll → pointer/button routing
  (`server/input.js`, `ext/xtest.js`, `hooks.input`); video frozen → browser decode
  or dma-buf present path. Nested runs are slower; raise `--timeout`.

### 4. Vsync / tear-free (`test-vsync.sh`, `cadence-probe`)

`cadence-probe` measures the vblank period from two scheduled `NotifyMSC`
completions (or `--refresh-hz`), then presents one pixmap per `target_msc =
previous_msc + 1` and checks `CompleteNotify`:

- no duplicated MSC (same frame reported twice),
- no dropped frames (`msc` delta > 1) or missed `target_msc` (thresholds
  `--max-drops`, `--max-late`),
- mean interval within `--tolerance`% of the panel period, and `max_us` not late,
- `target_msc = now + 6` lands on exactly that MSC; `divisor=2` produces aligned
  even MSC steps.

In KMS it also runs `direct-probe --frames N`, repeating the same pacing on the
fullscreen Flip path and requiring the `direct scanout` log line. Expected in KMS:
`CADENCE RESULT PASS`, `DIRECT RESULT PASS`, zero drops/duplicates, mean ~= period.
In nested the thresholds are relaxed (timer-driven clock); the script prints that
mode's note. Server log lines `present failed` fail the test; `slow tick` warns
(pointing at `server/loop.js` timing; a slow tick in an idle server is a regression).

- **Failure signatures.** Duplicate MSC or cadence at half rate → `present.js`
  schedule (`present_lead`, mark/queue), `display.js` export-buffer pacing;
  `Copy` instead of `Flip` on fullscreen → `scanout.js` eligibility / `direct.js`;
  UST/MSC drift or target misses → `vblank.js` anchoring, `display.js` flip
  completion; late intervals → compose/submit stalls (`vk/submit.js` `vkWaitForFences`
  or `vkDeviceWaitIdle`, `server/present.js` fence pump).

### 5. Fencing and updates (`test-fencing.sh`, `fence-probe`, `update-probe`)

- **`fence-probe`:** creates two shared-memory fence pages, imports them through
  `DRI3 FenceFromFD`, then:
  - presents with `wait_fence`: no `CompleteNotify` within 100 ms while the page is
    0; after writing 1 to the page, completion arrives (well under the 250 ms
    `FENCE_WAIT_MS` fallback);
  - presents with `idle_fence`: `CompleteNotify` + `PresentIdleNotify` carry the
    expected pixmap and fence id, and the idle page is triggered (value ≥ 1).
- **`update-probe`:** on a fullscreen backdrop it maps a window, moves it, grows and
  shrinks it, and unmaps it, asserting every exposed pixel matches the backdrop or
  window colour (>0 stale pixels fails with coordinate/colour); also creates a DAMAGE
  object and requires a `DamageNotify` overlapping the drawn rectangle.
- **dma-buf import/sync:** in KMS, `direct-probe --frames 1` imports linear gbm
  dma-bufs via `DRI3 PixmapFromBuffer`, presents them, and reads the pixels back,
  exercising `present-fence.js` implicit sync-file handling and `dri3-gpu.js`.
- **Failure signatures.** `wait_fence` ignored → `present.js` `present_ready` /
  `present-fence.js` `fence_done`; never completing after signal → fence map or
  pump stalled; idle fence page stays 0 or wrong id → `present.js` `trigger_fence`/
  `notify_idle`; stale pixels after move/resize/unmap → `damage-frame.js`/
  `compositor.js` damage coverage (`tests/scene-damage.test.js`, `update-probe`);
  missing DamageNotify → `ext/damage.js` flush.

### 6. No artifacts (`test-artifacts.sh`, `capture-probe`, `alpha-probe`, `cursor-probe`)

- **`capture-probe capture`:** paints a four-colour 32 px cell pattern with
  `XPutImage`, checks every pixel through `XGetImage`, then MIT-SHM
  `XShmGetImage`, repaints a second pattern, and checks `XShmGetImage` returns the
  live frame (stale-frame regression).
- **`alpha-probe`:** depth-32 premultiplied half-red over a blue backdrop must read
  ≈ (128,0,127); opaque depth-32 and depth-24 windows must replace it. Skipped (77)
  only if no depth-32 visual.
- **`update-probe`:** repeats stale-pixel checks for move/resize/unmap.
- **`cursor-probe`:** hides the cursor for reference, warps between positions and
  changes shape (`XC_xterm`), requiring the old position to return to the solid
  backdrop. With a hardware or host-proxied cursor plane the cursor is not in
  GetImage, so the probe prints `SKIP` and exits 77. The runner starts the artifacts
  session with `DOMINUX_HW_CURSOR=0` so KMS exercises the software cursor; run in
  nested or with the env var to test cursor trails.
- **Direct scanout transitions (KMS):** `direct-probe` checks Flip, readback while
  direct, overlay leaving direct, return to Flip with a second buffer, and unmap
  restoring the backdrop — no stale direct-scanout pixels.
- **SHAPE 1.1 (`shape-probe`, pass 4):** optional dedicated-session probe (not
  one of the eight harness scenarios; see §10). It maps a blue backdrop and a
  red window with a two-rectangle bounding shape plus a smaller input shape,
  then checks red/blue pixels with `XGetImage`, pointer targeting and clicks
  with `XQueryPointer`/XTEST, `ShapeNotify`, `ShapeMask(None)` removal and a
  depth-1 `ShapeMask` rectangle. Build with `build-probes.sh --only shape-probe`
  (requires libXext headers; libXtst enables the click checks).
- **Failure signatures.** Colour/stride/channel mismatch → `drawables.js`/
  `render_ops.js` upload/readback or `mitshm.js`; stale `ShmGetImage` → MIT-SHM
  readback queue (`render_ops.js` `flush_readbacks`, stale-frame regression); wrong alpha →
  compositor `over` blending/depth-32 opaqueness; cursor trail → `damage-frame.js`
  `backend.cursorBox` (cursor-trail regression); stale pixels after unmap/direct →
  `compositor.js`/`scanout.js`/`direct.js`; shaped window shows
  red outside its bounding rectangles or is invisible/click-through over its
  whole box → `js/rt/x11/server/ext/shape.js` (explicit vs `None`/empty mask),
  `shapes.js`, `backend/compositor.js` `shape_clips`, `server/input.js`
  `input_contains`.

### 7. Input, XKB, XFixes and VidMode (`test-input.sh`)

- **Keyboard.** When `/etc/default/keyboard` is `de`/`deadacute` and
  `libxkbcommon-x11`/`libxcb` headers exist, `scripts/xkbprobe.c` is compiled into
  the build dir and run: core keyboard device, `xkb_x11_keymap_new_from_device`
  compile, layout `German (dead acute)`, ä/ö/ü/ß/€/dead_acute,
  ISO_Level3_Shift on keycode 108, AltGr→€ level 3, Shift→A, Caps Lock toggle.
  The server log must contain `"layout":"de"` and `"variant":"deadacute"`.
  Other layouts print `SKIP` for the keyboard subtest (override the source with
  `DOMINUX_XKB_SOURCE`).
- **Pointer Enter/Leave (`enter-probe`).** Parent/child/sibling windows with
  Enter/Leave/motion masks: parent→child yields Leave(parent,
  detail=Inferior, child=child) + Enter(child, detail=Ancestor); child→parent
  yields Leave(child, Ancestor) + Enter(parent, Inferior); sibling warps yield
  Nonlinear Leave/Enter on the two children and no events on the parent.
  Event coordinates match the warp destination, Enter precedes Motion, and
  QueryPointer reports the deepest child at the destination.
- **XFixes / VidMode (`xfixes-probe`).** `XFixesGetCursorImage` returns nonzero
  dimensions, hotspot inside the sprite, nonzero pixels and the pointer
  position; an XFixesCreateRegion/FetchRegion round-trip preserves rectangles;
  `XFixesQueryVersion` is 6.0; `XFree86-VidModeExtension` 2.2 reports the active
  1920×1080/60 Hz mode line (dotclock/htotal/vtotal) and at least one mode.
  Skips when libXfixes/xf86vmode headers are missing.
- **Failure signatures.** Wrong layout/symbols → `/etc/default/keyboard` parsing
  or XKB keymap model/GetMap (`ext/xkb*.js`); wrong crossing detail/child →
  `core/pointer-focus.js` crossing plan; missing/stale XFixes cursor reply →
  `ext/xfixes-cursor.js`; missing VidMode → `ext/vidmode.js`; Chromium logs
  `XFree86-VidModeExtension missing` / `glXGetMscRateOML failed` when the
  mode-line reply is absent.

### 8. File-descriptor stability (`test-fd.sh`, `fd-probe.sh`, `fd-cycle`)

- Warm up lazily loaded driver/Vulkan descriptors, then sample
  `/proc/<server-pid>/fd` (total, `memfd:dominux-fence`, `dmabuf`/`dma-buf`).
  Run 200 X client connect/create/unmap/close cycles, 2
  `direct-probe --frames 1` DRI3/Present cycles and a short `vkcube --c 30`
  (skipped in nested), then sample again. Pass requires total delta ≤ 2 and no
  residual fence/dmabuf descriptors.
- Evidence: `out/fd/fd-baseline*.txt`, `fd-final*.txt`, `fd-cycle.log`,
  `fd-direct-*.log`, `fd-vkcube.log`, `fd-probe.log`.
- **Failure signatures.** Growing fence/dmabuf fds → DRI3 fence/pixmap release
  or `fds.js` pending-close path; growing total → per-connection or shim leaks;
  stale closes can also break an unrelated accepted client socket (see
  `DAILY-RUN.md`, Fix pass 2: Vulkan dmabuf import ownership).

### 9. Device model, hotplug, scroll valuators and VT handshake (pass 3)

These checks need a root-owned dedicated KMS server so it can read all
`/dev/input/event*` and `/dev/uinput`, while X clients run as `lea`. Stop greetd
and start the server without `-xkb-*` flags so `/etc/default/keyboard` supplies
the layout:

```sh
ssh root@host2 'systemctl stop greetd'
ssh root@host2 'setsid /home/lea/.local/bin/dominux --server -noauth \
  -card /dev/dri/card1 -nosplash -logverbose debug \
  -logfile /tmp/dominux-pass3.log :1 \
  >/tmp/dominux-pass3.out 2>&1 </dev/null & sleep 2; chmod 666 /tmp/.X11-unix/X1'
```

Build the probes (on host2, or let `run-daily` build them) and check the model:

```sh
sh ~/dominux-src/scripts/daily/build-probes.sh --only xi2-probe --force
sh ~/dominux-src/scripts/daily/build-probes.sh --only uinput-probe --force
DISPLAY=:1 ~/dominux-src/scripts/daily/build/xi2-probe devices
DISPLAY=:1 ~/dominux-src/scripts/daily/build/xi2-probe query 99   # expect BadDevice
```

- `xi2-probe devices` expects core masters 2/3, synthetic slaves 4/5 with **no**
  Scroll class, and real slaves id >= 6 with their classes (host2's physical mouse
  id 18 has valuators 0–3 and a vertical Scroll class increment 1/120; keyboard
  interfaces have no Scroll class). `xi2-probe query <id>` prints a concrete
  device; an unknown id 99 must report XInput `BadDevice` (first-error base + 0).
- Hotplug: run `xi2-probe monitor --seconds 24` as `lea` in the background, then
  from root `/home/lea/dominux-src/scripts/daily/build/uinput-probe --seconds 12
  --hold --scroll --name dominux-hotplug`. The monitor should show
  `HierarchyChanged` (flags `0x14` add / `0x28` remove), `DeviceChanged` (master 2
  / sourceid of the new slave), motion/key events, scroll valuator 2 accumulating
  `40 → 80 → 120`, legacy button 4 at the 120 detent, horizontal valuator 3 and
  button 7, and a synthetic `ButtonRelease button=1` when the held device is
  destroyed. `xi2-probe devices` during the run lists ids >= 6 and after the run
  no longer does.
- VT handshake: `chvt 2; sleep 1; chvt 1` as root; check
  `/sys/class/tty/tty0/active` (tty1 → tty2 → tty1) and **stderr**
  (`/tmp/dominux-pass3.out`). The startup line is `dominux: VT console <path>;
  VT <n>; VT_PROCESS set|not set`. With `VT_PROCESS` set, expect
  `dominux: VT released` then `dominux: VT acquired`; when the console could not
  be opened or `VT_PROCESS` was refused, the sysfs active-VT watcher logs
  `dominux: VT left; presentation paused` then `dominux: VT acquired` (or
  `VT acquire: DRM master refused`). The `-logfile` sink does not receive these
  lines (`open_vt` logs them to stderr). Run a `cadence-probe --frames 30
  --refresh-hz 60.00` afterwards to prove presentation resumed.
- `test-input.sh` runs standalone as `lea` against `:1` with `--log`; it covers
  XKB `de/deadacute`, Enter/Leave, XFixes 6.0 and VidMode 2.2. `test-fd.sh`
  standalone must run as root when the server is root-owned (it reads
  `/proc/<pid>/fd` and `kill -0`s the pid); the harness session is `lea`-owned
  and runs unprivileged.
- Optional Chromium hi-res scroll check: serve a tall red/blue page, launch
  Chromium as `lea` with `--app=...`, then run `uinput-probe --detents 24` as
  root; `capture-probe wait-color --color 0,0,255` must match and Chromium must
  stay alive. This also catches GDK XI2 class warnings (`Gdk:` lines in the
  Chromium log should be absent).

Failure signatures: synthetic 2/4 advertising Scroll → `input.js create_input`;
scroll valuator jumps or missing legacy buttons → `input.js scroll()` /
`evdev_events.js` hi-res detents; device not appearing/removing or held button
stuck → `backend/evdev.js` scan/remove + `server/devices.js` attach/detach;
no VT release/acquire → `backend/console.js` candidate probe (`VT_GETSTATE`,
`/dev/tty0` → `/dev/tty` → `/dev/console`), `backend/vt.js` `RELEASE_SIGNAL` /
`ioctl` ABI, or the sysfs watcher (`read_active_vt`, `WATCH_MS`); frames while
released → `attach_vt` / `drain_display` / `head-present` VT gating;
fbcon cannot reclaim the CRTC → `vt.stop()` must drop DRM master before
`KD_TEXT` and mode restore.

### 10. SHAPE 1.1: compositing, hit-testing and ShapeNotify (pass 4)

`shape-probe` runs against a real KMS server. Stop greetd and start a `lea`-owned
server without `-xkb-*` flags (so `/etc/default/keyboard` supplies the layout);
clients run as `lea`:

```sh
ssh root@host2 'systemctl stop greetd'
ssh lea@host2 'setsid /home/lea/.local/bin/dominux --server -noauth \
  -card /dev/dri/card1 -nosplash -logverbose debug \
  -logfile /tmp/dominux-pass4-shape.log :1 \
  >/tmp/dominux-pass4-shape.out 2>&1 </dev/null & sleep 2; chmod 666 /tmp/.X11-unix/X1'
sh ~/dominux-src/scripts/daily/build-probes.sh --only shape-probe --force
DISPLAY=:1 ~/dominux-src/scripts/daily/build/shape-probe
```

The probe builds a blue 480×400 backdrop and a red 200×160 window above it with
a bounding shape of two disjoint rectangles (`[0,0,80,80]`, `[120,80,80,80]`)
and a smaller input shape (`[0,0,40,40]`, `[120,80,40,40]`). Assertions:

- `XGetImage` over the shaped region: exactly 12800 red pixels (2×80×80) and
  19200 blue, 0 other; edge/hole pixels match (79,79 red; 80,79 blue;
  119,80 blue; 120,80 red). This catches bounding/clip clipping errors in
  `compositor.js`.
- `XQueryPointer` on root: inside the input shape targets the shaped window;
  inside bounding but outside input (60,60) and in the bounding hole (90,40)
  target the backdrop; the second input rect (140,100) targets the shaped
  window.
- XTEST (when libXtst is present) fakes button 1 at the same points: the input
  click reaches the shaped window; the bounding-only and hole clicks reach the
  backdrop (`shaped=0 backdrop=1`).
- A second connection selects `ShapeNotify`; re-setting the bounding shape
  yields kind=0 shaped=1 `200x160+0+0`; `XShapeCombineMask(..., None, ShapeSet)`
  yields shaped=0 and restores the default `200x160+0+0` rectangle (whole window
  red, 32000 px).
- A 16×16 depth-1 `PutImage` mask combined at (10,20) becomes the bounding
  rectangle `8x16+10+20`, and the screen shows 128 red pixels at the offset.
- Expected output: `SHAPE RESULT PASS failures=0`; server log shows the
  `keymap loaded` `de`/`deadacute` line.

Direct-scanout exclusion for shaped windows is covered by
`shape-compositor.test.js` (`direct_scanout_eligible` rejects bounding/clip,
allows input-only). `shape-probe` does not present a fullscreen dma-buf, so a
live shaped fullscreen Flip-rejection transition is not exercised; the guard
also logs `scanout:reject shape {...}` when a shaped window presents.

## Test → code path map

| Test / probe | Scenario | Primary dominux code paths |
| --- | --- | --- |
| `test-video.sh` normal (`ffplay`/`mpv --vo=x11`) | 1 | `server/render_ops.js`, `server/drawables.js`, `js/rt/x11/server/ext/mitshm.js` (PutImage), `backend/compositor.js` |
| `test-video.sh` `x11grab` | 1, 6 | `js/rt/x11/server/ext/mitshm.js` (`ShmGetImage`), `server/render_ops.js` `queue_readback`/`flush_readbacks` |
| `test-video.sh` VAAPI + `mpv --hwdec=vaapi` | 1 | `server/present.js` (`paint_present`/`can_sample`), `server/present-source.js`, `js/rt/x11/server/ext/dri3.js`, `backend/vkimage.js`, `backend/dri3-gpu.js` |
| `test-gaming.sh` `glxinfo`/`glxgears` | 2 | `js/rt/x11/server/ext/glx.js` (`SwapBuffers` → present queue), `server/present.js` |
| `test-gaming.sh` `vkcube`/`vkmark` | 2 | Vulkan WSI → `js/rt/x11/server/ext/present.js` + `ext/dri3.js`, `server/present.js`, `backend/vk/*` |
| `test-gaming.sh` `direct-probe` | 2, 6 | `backend/scanout.js` (`direct_scanout_eligible`), `backend/direct.js` (`present_direct`/`leave_direct`), `backend/display.js` (`page_flip`/`complete_flip`), `backend/drm*.js` |
| `test-browsing.sh` render/scroll/video | 3 | `backend/compositor.js`, `server/render_ops.js`, `js/rt/x11/server/ext/render*.js`, `js/rt/x11/server/ext/glx.js` (Chromium ANGLE), `server/input.js` + `ext/xtest.js` (scroll), `server/present.js` (video) |
| `test-vsync.sh` `cadence-probe` | 4 | `server/present.js` (`schedule`, `resolve_target`, `complete_present`, `notify_msc`), `backend/vblank.js`, `backend/display.js` (`present_kms`, `flip_to`, `kms_timeout`) |
| `test-vsync.sh` `direct-probe` | 4, 2 | `backend/direct.js`, `backend/display.js`, `backend/drm_atomic.js` (`page_flip`/`complete_flip`), `server/present.js` (`drain_flips`) |
| `test-fencing.sh` `fence-probe` wait/idle | 5 | `js/rt/x11/server/ext/dri3.js` (`FenceFromFD`), `server/present.js` (`present_ready`, `trigger_fence`, `notify_idle`), `server/present-fence.js` (`fence_done`, `dmabuf_ready`) |
| `test-fencing.sh` `update-probe` | 5, 6 | `server/damage-frame.js`, `server/drawables.js` (`mark_painted`/`window_background`), `js/rt/x11/server/damage.js` + `ext/damage.js`, `backend/compositor.js`, `backend/display.js` (`present_kms` damage path) |
| `test-fencing.sh` dma-buf import/sync | 5 | `js/rt/x11/server/ext/dri3.js` (`PixmapFromBuffer`), `server/present-fence.js` (`export_sync_file`/`wait_dmabuf_read`), `server/present.js`, `backend/direct.js`/`backend/scanout.js` |
| `test-artifacts.sh` `capture-probe` | 6 | `js/rt/x11/server/ext/mitshm.js`, `server/render_ops.js` (readback queue), `js/rt/x11/server/core/draw.js` (GetImage reply), `backend/display.js` `compose_for_readback` |
| `test-artifacts.sh` `alpha-probe` | 6 | `backend/compositor.js` (`is_opaque`/`over`), `server/render_ops.js` (`to_color`), `server/drawables.js` (depth-32 image opaque=false), `backend/vk/software.js` blend |
| `test-artifacts.sh` `cursor-probe` | 6 | `server/damage-frame.js` (`cursorBox`), `backend/cursor.js`, `backend/compositor.js` (`draw_cursor`), `js/rt/x11/server/ext/xfixes.js` |
| `test-artifacts.sh` `direct-probe` transitions | 6 | `backend/direct.js`, `backend/scanout.js`, `backend/compositor.js`, `backend/display.js` (`leave_direct`, `compose_for_readback`), `server/present.js` |
| `test-input.sh` `xkbprobe` | 7 | `scripts/xkbprobe.c`, `backend/xkb.js`, `rt:x11/server/ext/xkb*.js` (GetMap/GetNames/state), `server/input.js` |
| `test-input.sh` `enter-probe` | 7 | `rt:x11/server/core/pointer-focus.js`, `core/input.js`, `core/windows.js`, `ext/xinput-events.js`, `grabs.js` |
| `test-input.sh` `xfixes-probe` | 7 | `rt:x11/server/ext/xfixes.js`, `ext/xfixes-cursor.js`, `ext/vidmode.js`, `backend/cursor.js` |
| `test-fd.sh` `fd-probe.sh` | 8 | `rt:x11/server/fds.js`, `ext/dri3.js`, `ext/sync-fence.js`, `ext/mitshm.js`, `server/loop.js`, `backend/vkimage.js` |
| `xi2-probe` devices/monitor | 9 (pass 3) | `server/devices.js`, `src/backend/evdev.js`, `src/backend/evdev_events.js`, `rt:x11/server/ext/xinput-device.js`, `ext/xinput-events.js`, `ext/xinput.js`, `server/input.js` |
| `uinput-probe` + `xi2-probe monitor` | 9 (pass 3) | `src/backend/evdev.js` (hotplug scan), `server/devices.js` (`attach_evdev`/`detach_evdev`), `server/input.js` (`scroll`/`scrollValues`) |
| VT `chvt` handshake | 9 (pass 3) | `backend/console.js` (`open_tty`/`VT_GETSTATE`, `locate`, `activated_console`, `start`), `backend/vt.js` (`RELEASE_SIGNAL`, `tick`, `release`/`acquire`/`stop`, sysfs watcher), `backend/display.js` (`attach_vt`, `reacquired`) |
| `shape-probe` (bounding/input/Notify/mask) | 10 (pass 4) | `js/rt/x11/server/shapes.js`, `ext/shape.js`, `ext/xfixes.js` (`SetWindowShapeRegion`), `server/input.js` (`deepest_at`/`input_contains`), `backend/compositor.js` (`shape_clips`/`occluders_of`), `backend/scanout.js` (`shape` guard), `server/core/draw.js` (depth-1 `PutImage`), `protocol/setup.js` (32-bit bitmap scanline) |
| `sessionctl.sh` / `run-daily.sh` | all | `tools/cli/session.js` + `tools/session/*` (isolated profile), `backend/display.js` (KMS vs `backend/nested.js`), `tools/cli/doctor.js` checks |

## Known baseline caveats

- `update-probe`, `scene-damage` and the artifact checks assert repaint behaviour
  after move/resize/unmap and shape changes; a failure there is a real defect in
  `damage-frame.js`/`compositor.js`, not a harness problem.
- `direct-probe` needs `mesa`/`gbm` headers on the test box; without them the
  direct-scanout and dma-buf checks report `SKIP` (`build-probes.sh` prints a hint).
- `cursor-probe` cannot see a hardware/proxied cursor in `GetImage`; it reports
  `SKIP` unless the session runs with `DOMINUX_HW_CURSOR=0` (the runner does this
  for the artifacts session).
- VA-API on NVIDIA depends on `libva-nvidia-driver` (or another VA-API driver);
  without it the video test reports `SKIP` for that subtest unless
  `--require-vaapi` is passed.
- Nested mode has no DRM flips, direct scanout, hardware cursor, or Vulkan dma-buf
  import: KMS-only checks are explicitly skipped there.
- `xkbprobe` asserts the `de`/`deadacute` layout; on a host with another
  `/etc/default/keyboard` the input test prints `SKIP: keyboard de/deadacute`.
- Vulkan dma-buf imports hand the driver a duplicated descriptor because NVIDIA
  closes the descriptor passed to `VkImportMemoryFdInfoKHR`; the server keeps
  the original for repeat reads and release (`backend/vkimage.js`).
- host2 has no physical touchpad; live checks cover the physical mouse Scroll
  class and a virtual uinput mouse (both scroll axes). Touch/Gesture classes and
  touchpad raw-unit increments are covered by unit tests. `xinput` is not
  installed; use `xi2-probe`.
- `GetKbdByName` remains a clean not-found reply; runtime layout changes use XKB
  `SetMap`/`SetCompatMap`/`SetControls`, not `setxkbmap`.
- VT status messages (`VT console ...`, `VT released`/`VT left; presentation
  paused`/`VT acquired`) go to stderr (the server's startup redirect), not to the
  `-logfile` sink, because `open_vt` defaults its log to `console.error`.
- SHAPE 1.1 parity notes: `ShapeInvert` uses the server's bounds-complement
  model (`invert(incoming, content_rect)`), while Xorg computes `src − dst` for
  an existing shape; `ShapeGetRectangles` replies ordering=0 vs Xorg's
  `YXBanded`. `ShapeRectangles(Set, [])` creates an explicit empty shape, while
  `ShapeMask(None)` and XFixes `SetWindowShapeRegion(None)` remove the shape and
  restore the default rectangle. Hit-testing follows the effective input
  shape (explicit input else bounding else default bounding).
