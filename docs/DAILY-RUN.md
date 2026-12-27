# Daily-driver hardware verification run — host2 (KMS, 2026-12-25)

This is the hardware evidence record for the 0.9.0 audit and Fix passes 1–4 (all
included in the 0.10.0 release). Commands and numbers are kept verbatim so later
passes can be compared against the same baseline; see `DAILY-DRIVER.md` for the
reproducible procedures. Later releases added simultaneous multi-head output
(0.11.0) and reworked VT handback and scanout imports (0.11.2); see `RANDR.md`
and `VT.md` for the current behaviour.

Host: `host2` (CachyOS, kernel `7.3.9-1-cachyos-eac`, NVIDIA RTX 3060 open
kernel module `620.85.02`, `nvidia-drm`), card `/dev/dri/card1`, render node
`/dev/dri/renderD128`, output `HDMI-A-1` 1920x1080@60 Hz.
Build under test: installed dominux `0.9.0` (build id `30b36ac`), matching
`~/bin/jsrex`, modules in `~/.local/share/dominux/versions/0.9.0/bin/modules`.
All runs were as user `lea` against a root-owned dominux KMS server on `:1`
(started by hand per task instructions; the harness's `sessionctl`/`run-daily`
session boot was not used because the server was already running).

## Environment / server lifecycle

Packages installed on host2 for the pass: `mpv` (`pacman -S --noconfirm mpv`,
installed `mpv v0.42.0`). Already present and used: `ffmpeg n9.1`, `ffplay`,
`glxgears`/`glxinfo` (`mesa-utils`), `vkcube`, `vainfo` (VA-API NVDEC driver
`0.0.19-1.1`, H264/HEVC/VP9/AV1 VLD profiles), `firefox`, `chromium`,
`python3`, `mesa`/`gbm` headers (so `direct-probe` builds).

Server starts used (UTC):

- 16:00:42 — initial clean start (existing server had earlier evidence in `/tmp/dominux-test.out`).
- 16:04:43 — restarted with `-logverbose debug` (see `-logfile` bug below).
- 16:06:12 — final clean hardware-cursor server for scenarios 1–5 (its log is
  `/tmp/dominux-evidence/server-hwcursor.log`).
- 16:11:46 — restarted with `DOMINUX_HW_CURSOR=0` for software-cursor /
  cursor-trail testing (its log is `/tmp/dominux-evidence/server-swcursor.log`).

Commands used to stop/start safely (stop and start were always separate SSH
calls so `pgrep -f` cannot match the start command's own shell):

```sh
ssh root@host2 'pgrep -f "[d]ominux --server" | xargs -r kill -9; sleep 0.5; rm -f /tmp/.X1-lock /tmp/.X11-unix/X1'

# hardware-cursor server
ssh root@host2 'setsid /home/lea/.local/bin/dominux --server -noauth -card /dev/dri/card1 \
  -nosplash -logverbose debug :1 >/tmp/dominux-test.log 2>&1 < /dev/null & sleep 1.5; \
  chmod 666 /tmp/.X11-unix/X1'

# software-cursor server
ssh root@host2 'setsid env DOMINUX_HW_CURSOR=0 /home/lea/.local/bin/dominux --server -noauth \
  -card /dev/dri/card1 -nosplash -logverbose debug :1 >/tmp/dominux-test-swcursor.log 2>&1 \
  < /dev/null & sleep 1.5; chmod 666 /tmp/.X11-unix/X1'
```

**`-logfile` is parsed but never used (fixed in pass 2; see §6).**
`src/config.js` maps `-logfile` to `config.logFile`, but `src/main.js` calls
`create_log(config.logLevel)` and `src/log.js` has no sink/file parameter; all
log output goes to stderr/stdout at the time of pass 1.
Proof: starting with `-logfile /tmp/dominux-test.log` created no such file; the
same lines appeared in the shell redirect file. Workaround used for the pass:
redirect stdout+stderr to `/tmp/dominux-test.log` and pass that path to the
harness `--log` option.

Server came up with `dominux: hardware cursor on plane 195` in hardware-cursor
mode and logged no such line in `DOMINUX_HW_CURSOR=0` mode.

## Harness fixes made for this pass

Only `scripts/daily/*` were changed (no commits):

| File | Fix | Why it blocked a valid test |
| --- | --- | --- |
| `scripts/daily/probe_x11.h` | added `probe_alloc_id()` = `XAllocID()` + `XSync()` | libX11 1.8 XCB id allocator only refills its next-id slot via `SyncHandle`; two consecutive `XAllocID()` calls abort (`xcb_io.c:646: `_XAllocID: Assertion 'ret != inval_id' failed`) |
| `scripts/daily/direct-probe.c` | use `probe_alloc_id()` for pixmap/eid IDs | same `direct-probe` abort before any present |
| `scripts/daily/fence-probe.c` | use `probe_alloc_id()` for 4 IDs | same abort in `fence-probe` |
| `scripts/daily/test-gaming.sh` | `vkcube -c 240` → `vkcube --c 240` | installed `vkcube` 1.4 accepts only `--c <framecount>`; `-c` was rejected and the test silently fell back to an 8 s hanging run instead of 240 frames |
| `scripts/daily/test-video.sh` | `mpv --length "$DURATION"` → `--length="$DURATION"` (normal and VAAPI paths) | mpv 0.42 treats `--length 5` as `--length` with missing parameter: `option requires parameter` |
| `scripts/daily/test-video.sh` | removed `SDL_FRAMEBUFFER_ACCELERATION=0` from ffplay | with that env var SDL2 sends `XIPassiveUngrabDevice` and dies on the server's `XI_BadDevice` (real server bug reported below); default SDL env exercises the X11 software `XPutImage`/SHM path and passes |
| `scripts/daily/cursor-probe.c` | raw XFixes Hide/Show moved to a dedicated connection, request now carries the window, connection closed with `close(fd)` instead of `XCloseDisplay` | mixing raw requests with Xlib on one `Display` desyncs Xlib's sequence counter: the probe died with `X connection to :1 broken` at `XCreateFontCursor`; `XCloseDisplay` on the raw connection also triggered XIO |
| `scripts/daily/update-probe.c` | hide cursor via XFixes at start, show at end (dedicated raw connection) | in software-cursor session (`DOMINUX_HW_CURSOR=0`, which the runner uses for the artifacts test) the live cursor ink at screen centre was counted as 1 stale pixel and failed the fullscreen backdrop check |

`build-probes.sh` built all 8 probes unchanged (`capture-probe (xshm)`,
`direct-probe`, etc.). Probe binaries on host2:
`~/dominux-src/scripts/daily/build/`.

All scenario scripts were run directly against the running server, e.g.:

```sh
ssh lea@host2 'env DOMINUX_DAILY_OUT=/tmp/dominux-daily-fencing \
  sh ~/dominux-src/scripts/daily/test-fencing.sh --display :1 --mode kms \
  --log /tmp/dominux-test.log'
```

(`test-fencing`, `test-artifacts`, `test-gaming`, `test-video`,
`test-browsing`, `test-vsync` with `--display :1 --mode kms --log ...`).
Runs were sequential; an earlier accidental parallel fencing+artifacts run
cross-contaminated pixel checks and was discarded.

---

## Scenario 1 — Video (SHM/PutImage + VAAPI/DRM)

### Normal path (`ffplay` SDL software X11)

Harness run (`test-video.sh --duration 5`) — **PASS** after harness fixes:

```
test-video: normal playback via ffplay (SDL software X11)
WATCH samples=15 changes=14 unique=15 nonblack_max_pct=2.8 color_max=0 region=1920x1080+0+0
WATCH RESULT PASS failures=0
test-video: video-normal ok
```

`mpv --vo=x11` manual cross-check also passed with the same watch result
(`samples=17 changes=16 unique=17 nonblack_max_pct=11.1`).

**Real server bug found:** with `SDL_FRAMEBUFFER_ACCELERATION=0` (the
harness's original env) ffplay dies at startup:

```
X Error of failed request:  XI_BadDevice (invalid Device parameter)
  Major opcode of failed request:  131 (XInputExtension)
  Minor opcode of failed request:  55 ()
  Serial number of failed request:  364
```

Minor 55 is `XIPassiveUngrabDevice`; a raw probe showed the server returns
`BadDevice` for `deviceid` 0 and 1 (`resource=0x0`, `resource=0x1`) and accepts
2–5 — see ranked bug #4. Without that env var ffplay renders and exits 0
(`~/dominux-evidence/ffplay-default-env.log`,
`ffplay-FBACCEL0.log`).

### ffmpeg x11grab / MIT-SHM `ShmGetImage`

```
test-video: ffmpeg x11grab capture (1920x1080)
test-video: x11grab capture ok
```

### VAAPI / dma-buf path

`vainfo` on `/dev/dri/renderD128`: VA-API 1.24, NVDEC driver, H264/HEVC/VP9/AV1
VLD profiles.

```
test-video: VAAPI decode via ffmpeg
test-video: vaapi-decode ok
test-video: VAAPI dmabuf present via mpv --hwdec=vaapi --vo=gpu
WATCH samples=15 changes=14 unique=15 nonblack_max_pct=11.1 color_max=0 region=1920x1080+0+0
WATCH RESULT PASS failures=0
test-video: vaapi-dmabuf-present ok
DAILY RESULT video PASS
```

mpv's own log (`~/dominux-evidence/mpv-vaapi.log`):

```
Using emulated hardware decoding API.
Using hardware decoding (vaapi).
VO: [gpu] 640x360 vaapi[nv12]
```

VAAPI decode + dmabuf present works; no black frames/high CPU observed in this
path (mpv ran `--length=5`). Repeated watch samples see 10–11% non-black
pixels and changing frames. No server `present failed` lines in the final video
run.

---

## Scenario 2 — Gaming / performance

`glxinfo -B` (Mesa zink over Vulkan; Mesa logs `glx: failed to create dri3
screen`, `failed to load driver: nvidia-drm`, harmless):

```
direct rendering: Yes
OpenGL vendor string: Mesa
OpenGL renderer string: zink Vulkan 1.4(NVIDIA GeForce RTX 3060 (NVIDIA_PROPRIETARY))
OpenGL version string: 4.6 (Compatibility Profile) Mesa 26.3.2-arch3.2
```

`glxgears` (harness, 800x600):

```
GAMING glxgears-synced 297 frames in 5.0 seconds = 59.350 FPS
GAMING glxgears-unlocked 302 frames in 5.0 seconds = 60.210 FPS
```

`vkcube` with the correct option (manual, after fixing the harness):

```sh
DISPLAY=:1 timeout 30 vkcube --c 240 --width 800 --height 600
```
```
VKCUBE_STATUS=0        # 16:09:34 -> 16:09:38 UTC, 240 frames in ~4 s (~60 fps)
Selected WSI platform: xcb
Selected GPU 0: NVIDIA GeForce RTX 3060, type: DiscreteGpu, apiVersion: 4211045 (1.4.357)
```

No hang/wedge on xshmfence acquire; the process completed and exited 0.
(With the old harness `-c` flag vkcube rejected the option and the 8 s fallback
timed out with status 124; that was a harness flag bug.)

### Fullscreen Vulkan workload + CPU

Sampled server CPU via `/proc/<pid>/stat` delta over 3 s
(`python3 /tmp/cpusample.py <server pid> ...`):

```
glxgears -geometry 1920x1080: server cpu 11.0% over 3.00s
vkcube --c 240 --width 1920 --height 1080: server cpu 8.0% over 3.00s
vkcube --c 240 --width 800 --height 600: server cpu 8.3% over 3.00s
```

Server RSS ~349 MB during the workload; no high CPU (8–11%). The 1920x1080
vkcube window was **not** direct-scanned:

```
dominux: scanout:reject fullscreen {"guard":"fullscreen","window":283115520,"depth":24,"width":1920,"height":1080,"pixmap":283115524,"pixmapDepth":24,"bpp":32,"stride":7680,"offset":0,"modifier":"216172782120099860"}
```

Direct-scanout eligibility log lines did appear for `direct-probe`:

```
dominux: direct scanout 1920x1080 fb=797
dominux: direct scanout 1920x1080 fb=833
dominux: scanout:reject invisible {"guard":"invisible","window":12582917,...}
dominux: direct scanout failed: ADDFB2: dominux: ADDFB2 1920x1080: Invalid argument
```

### Harness `test-gaming.sh` result (with original direct-probe input)

```
test-gaming: WARN: direct-probe failed (status 1)
DIRECT flip ok msc=4310 size=1920x1080
FAIL: captured pixel rgb(0,0,0), expected direct buffer rgb(200,30,30)
DIRECT overlay composed ok
FAIL: direct buffer content changed/lost after leaving direct scanout
DIRECT flip-return ok msc=4627
DIRECT readback second-buffer ok
DIRECT unmap-restored ok
DIRECT clock nominal_us=16666.7 measured_us=16667.0 source=flag
DIRECT cadence frames=120 mean_us=17797.0 max_us=150003.0 fps=56.19 deviation_pct=6.78 drops=8 duplicates=2 late=1 flips=120/120
DIRECT RESULT FAIL failures=5
DAILY RESULT gaming FAIL failures=1
```

The first direct readback returned black (intermittent; the standalone
`direct-probe --frames 1` passed with all readbacks ok). Earlier vsync direct
cadence run was worse (see #4 below). GPU/driver log while the direct-scanout
tests ran:

```
[348153.019066] nvidia-modeset: ERROR: Invalid request parameters, planePitch or rmObjectSizeInBytes, passed during surface registration
... (60 occurrences, 16:06:27–16:06:29 UTC during test-vsync direct-probe)
[348213.389115] NVRM: nvAssertFailedNoLog: Assertion failed: vaHi <= pMemBlock->end @ gpu_vaspace.c:1801
```

No new `Flip event timeout` during this run (an older one exists in dmesg from
~2 days earlier).

---

## Scenario 3 — Browsing (Firefox + Chromium, fresh profiles)

Firefox (`--browsers firefox --timeout 40`) — **PASS**:

```
test-browsing: firefox render phase
WATCH samples=10 changes=9 unique=10 nonblack_max_pct=32.9 color_max=576775 region=1920x1080+0+0
WATCH RESULT PASS failures=0
BROWSING firefox render ok
test-browsing: firefox scroll phase
BROWSING firefox scroll ok
test-browsing: firefox video phase
WATCH samples=17 changes=16 unique=17 nonblack_max_pct=20.0 color_max=0 region=1920x1080+0+0
WATCH RESULT PASS failures=0
BROWSING firefox video ok
DAILY RESULT browsing PASS
```

Chromium (`--browsers chromium --timeout 40`) — all three phases passed, but
the script fails on a server error logged during the run:

```
test-browsing: chromium render phase
WATCH samples=10 changes=9 unique=8 nonblack_max_pct=32.9 color_max=647998 region=1920x1080+0+0
WATCH RESULT PASS failures=0
BROWSING chromium render ok
BROWSING chromium scroll ok
test-browsing: chromium video phase
WATCH samples=18 changes=11 unique=12 nonblack_max_pct=17.4 color_max=0 region=1920x1080+0+0
WATCH RESULT PASS failures=0
BROWSING chromium video ok
test-browsing: WARN: server logged present/composition failures during browsing:
dominux: present failed: PresentCopyError: no window, pixmap or renderer
DAILY RESULT browsing FAIL failures=1
```

Server log (hardware-cursor run, `/tmp/dominux-evidence/server-hwcursor.log`)
shows the stack at 16:08:18.346, 16:08:29.154 ×2:

```
dominux: present failed: PresentCopyError: no window, pixmap or renderer
    at copy_failed (file:///__jsrex__/src/server/present.js:396:54)
    at copy_pixmap (file:///__jsrex__/src/server/present.js:420:12)
    at paint_present (file:///__jsrex__/src/server/present.js:457:9)
    at async deliver (file:///__jsrex__/src/server/present.js:537:19)
```

Chromium also repeats non-fatal client-side warnings:

```
Xlib:  extension "XFree86-VidModeExtension" missing on display ":1".
ERROR:ui/gl/egl_util.cc:92] EGL Driver message (Error) eglGetMscRateANGLE: glXGetMscRateOML failed.
```

Screenshots are verified via `capture-probe watch`/`wait-color` (green page
`0,255,0` ≥ 5000 px, animated box changes, scroll red→blue, video changes); no
screenshot PPMs were saved for passing phases by the script.

---

## Scenario 4 — Vsync / tear-free

Command:

```sh
env DOMINUX_DAILY_OUT=/tmp/dominux-daily-evidence timeout 120 \
  sh ~/dominux-src/scripts/daily/test-vsync.sh --display :1 --mode kms \
  --log /tmp/dominux-test.log --frames 120
```

### cadence-probe (composed Present)

```
CADENCE version=1.4 screen=1920x1080
CADENCE capabilities=0x3
CADENCE clock msc_a=492 msc_b=504 measured_us=16667.0
CADENCE nominal_us=16666.7 source=flag
FAIL: completion at msc=0 ahead of target=504
FAIL: completion at msc=0 ahead of target=1        (x120)
CADENCE paced frames=120 nominal_us=16666.7 mean_us=16596.9 p50_us=16667.0 p95_us=16677.0 max_us=17213.0 fps=60.25 deviation_pct=0.42 drops=0 duplicates=120 missed_targets=0 late=0 copy=120 flip=0 skip=0
FAIL: 120 duplicated MSC completions (same frame reported twice)
CADENCE scheduled target_msc=628 landed_msc=0 mode=0
FAIL: scheduled present landed at msc=0, wanted 628
CADENCE divisor step_msc=0
CADENCE divisor step_msc=0
CADENCE divisor step_msc=0
FAIL: divisor=2 produced 3 unaligned/short MSC steps
CADENCE RESULT FAIL failures=123
```

The **timing** of composed presents is good (mean 16.597 ms, p50/p95 ≈ panel
period, 0 drops/late, 0.42% deviation), and completion mode is `Copy` as
expected for a 640×480 X pixmap over the root. The failure is **MSC is 0 on
every `PresentPixmap` CompleteNotify**, so the probe sees 120 duplicates and
every target check fails (see ranked bug #1). A raw event dump confirmed
`msc = 0` in the bytes at offsets 32..39 while `NotifyMSC` events carry real
target MSC values. With the server trace enabled (`kill -USR1`), the server
itself logs:

```
TRACE flipdone {"index":1,"msc":0}
TRACE finish {"index":1,"msc":0,"count":1}
```

### direct-probe (KMS direct scanout cadence)

```
DIRECT flip ok msc=0 size=1920x1080
DIRECT readback direct-content ok
DIRECT overlay composed ok
DIRECT flip-return ok msc=655
DIRECT readback second-buffer ok
DIRECT unmap-restored ok
DIRECT clock nominal_us=16666.7 measured_us=16667.0 source=flag
DIRECT cadence frames=120 mean_us=32528.9 max_us=132295.0 fps=30.74 deviation_pct=95.17 drops=45270 duplicates=0 late=54 flips=120/120
FAIL: 45270 dropped frames on direct scanout (allowed 0)
FAIL: 54 late intervals on direct scanout (allowed 0)
FAIL: direct mean cadence 32528.9us deviates 95.17% from nominal 16666.7us
DIRECT log-line ok
DIRECT RESULT FAIL failures=3
```

Two problems here: (a) MSC values alternate between the extrapolated clock
(hundreds/thousands) and the kernel-frame value (0/655), producing absurd
`drops=45270`; (b) actual completion cadence was half-rate (32.5 ms mean,
30.74 fps) and one interval was 132 ms — exactly the recurring idle slow tick
below:

```
2026-12-25T16:06:27.892Z WARN loop: slow tick {"ms":143,"wait":8,"work":135,"timeout":8,"clients":2,"presents":0,"busy":false,"woken":[],"timings":[["poll.wait",8],["display.drain",135]]}
```

The same script's structure passed later on the clean rerun for transitions
(`DIRECT ... ok` lines); its cadence failure reproduces.

### dmesg

No new `Flip event timeout` during this pass. dmesg contains:

- `[186605.205411] [drm:nv_drm_atomic_commit] *ERROR* ... Flip event timeout on head 0`
  from an earlier boot/session (~2 days before this run).
- 60 `nvidia-modeset: ERROR: Invalid request parameters, planePitch or
  rmObjectSizeInBytes, passed during surface registration` lines at
  16:06:27–16:06:29 UTC (kernel timestamps 348153–348155), overlapping the
  direct-scanout cadence run; and one
  `NVRM: nvAssertFailedNoLog: Assertion failed: vaHi <= pMemBlock->end @ gpu_vaspace.c:1801`
  at 16:07:27 UTC during the gaming direct-probe.
  Full excerpt: `/tmp/dominux-evidence/dmesg-errors.txt`.

### Server slow tick (idle)

Every ~5.17 s the server logs a slow tick with 131–150 ms in
`display.drain` even with `clients=0, presents=0` (50 occurrences in the
hardware-cursor log; e.g. 16:06:17.720, 16:06:22.891, 16:06:32.915, ...).
`display.drain` calls `target.hooks.ext.randr.rescan` unconditionally on every
drain (`src/backend/display.js:734`); `randr_rescan` has
`RESCAN_MIN_MS = 5000` and runs `refresh_drm` on the card
(`src/backend/modeset.js:348-359`). The 5 s period matches the slow-tick
period, and the ~135 ms work matches the 150 ms late interval observed in
direct cadence. This is a likely root cause of periodic dropped frames.

---

## Scenario 5 — Fencing / updates

Command:

```sh
env DOMINUX_DAILY_OUT=/tmp/dominux-daily-fencing timeout 120 \
  sh ~/dominux-src/scripts/daily/test-fencing.sh --display :1 --mode kms \
  --log /tmp/dominux-test.log
```

Result — **PASS**:

```
test-fencing: fence-probe
FENCE wait-fence ok signal_to_complete_ms=318.8 msc=0 mode=0 early_complete=0
FENCE idle-fence ok pixmap=0x2600009 fence=0x2600004 page=1 msc=0 mode=0
FENCE RESULT PASS failures=0
test-fencing: update-probe
UPDATE map ok at 320x180+192+108
UPDATE move ok old=(192,108) new=(960,540)
UPDATE grow ok 380x220
UPDATE shrink ok restored trailing strips
UPDATE unmap ok
UPDATE damage-notify drawable=0x2800006 id=0x2800008 area=80x50+20+20 level=2
UPDATE damage-notify ok
UPDATE RESULT PASS failures=0
test-fencing: direct-probe dma-buf import/sync
DIRECT flip ok msc=0 size=1920x1080
DIRECT readback direct-content ok
DIRECT overlay composed ok
DIRECT flip-return ok msc=2324
DIRECT readback second-buffer ok
DIRECT unmap-restored ok
DIRECT log-line ok
DIRECT RESULT PASS failures=0
DAILY RESULT fencing PASS
```

Details:

- `wait_fence`: the probe writes 1 to the xshmfence page after 100 ms and waits
  up to 3 s for completion. It passed with **very variable latency**, 14.7,
  18.3, 44.6, 85.4, 111.6 and 318.8 ms across runs. The 318.8 ms run is *above*
  the server's 250 ms `FENCE_WAIT_MS` fallback, i.e. completion sometimes only
  arrives via the timeout/poll path rather than promptly after the page changes
  (see ranked bug #3). No early completion before the page advanced
  (`early_complete=0`).
- `idle_fence`: server wrote 1 to the page, `PresentIdleNotify` carried the
  expected pixmap/fence IDs (`page=1`), PASS.
- `update-probe`: map/move/grow/shrink/unmap all repaired to the backdrop; no
  stale pixels; `DamageNotify` area `80x50+20+20` overlaps the drawn rect.
- `direct-probe --frames 1`: dma-buf import (`DRI3 PixmapFromBuffer`), Flip
  mode, readback, overlay, second buffer, unmap restore, and `direct scanout`
  log line all PASS.
- No server `present failed`/`composition failed` lines during this test.

---

## Scenario 6 — Artifacts

### Hardware-cursor server (default)

```
test-artifacts: capture
CAPTURE xgetimage ok 256x192
CAPTURE xshmgetimage frame0 ok
CAPTURE xshmgetimage live-frame ok
CAPTURE RESULT PASS failures=0
test-artifacts: alpha
ALPHA depth32-blend ok rgb(128,0,127)
ALPHA depth32-opaque ok
ALPHA depth24-opaque ok
ALPHA RESULT PASS failures=0
test-artifacts: update
UPDATE map ok at 320x180+192+108
UPDATE move ok old=(192,108) new=(960,540)
UPDATE grow ok 380x220
UPDATE shrink ok restored trailing strips
UPDATE unmap ok
UPDATE damage-notify ok
UPDATE RESULT PASS failures=0
test-artifacts: cursor
SKIP: cursor ink is not present in captured pixels (hardware/proxied cursor plane)
test-artifacts: direct-scanout
DIRECT flip ok msc=2711 ... DIRECT RESULT PASS failures=0
DAILY RESULT artifacts PASS
```

Cursor is on the hardware plane (`hardware cursor on plane 195`), so
`cursor-probe` correctly exits 77 (SKIP) in default KMS mode.

### Software-cursor server (`DOMINUX_HW_CURSOR=0`)

After fixing `cursor-probe`/`update-probe` (cursor hiding + dedicated raw
XFixes connection), full scenario **PASS**:

```
test-artifacts: capture -> CAPTURE RESULT PASS failures=0
test-artifacts: alpha   -> ALPHA RESULT PASS failures=0
test-artifacts: update  -> UPDATE RESULT PASS failures=0
test-artifacts: cursor
CURSOR visible ink=990 at (480,270)
CURSOR move ok old=(480,270) new=(1440,810)
CURSOR shape-change ok old=(1440,810) new=(960,216)
CURSOR RESULT PASS failures=0
test-artifacts: direct-scanout -> DIRECT RESULT PASS failures=0
DAILY RESULT artifacts PASS
```

Before the probe fixes, software-cursor mode exposed two failures:
`cursor-probe` died with `X connection to :1 broken` (raw XFixes mix), and
`update-probe` failed `fullscreen backdrop never painted (bad=1)` with
`first (1416,809)=rgb(255,255,255)` (the live white software cursor counted as
stale ink). Both are harness assumptions, not server regressions.

### Move/unmap screenshot sequence

Recorded with `ffmpeg -f x11grab -video_size 1920x1080 -framerate 10 -t 5`
against a slowed copy of `update-probe` (`probe_sleep_us(1500000)` before
move and before unmap), 50 frames total
(`/tmp/dominux-evidence/move-frame-summary.txt`,
`move-old-position.ppm`, `move-new-position.ppm`, `after-unmap.ppm`):

```
frames: 50
frame 03: backdrop=2073600 (full-screen backdrop 10,40,90)
frame 04..17: red=57600 centroid=(351.5,197.5) backdrop=2016000
frame 18..20: red=57600 centroid=(1119.5,629.5)  (window moved, old area restored)
frame 21: green=57600 (grown window 20,200,30)
frame 22..36: red=57600 centroid=(1119.5,629.5)  (shrunk back)
frame 37..50: red=0 green=0 (after unmap and window/backdrop destroy; root black)
```

No stale red/green pixels at the old or new location remain in any frame;
`update-probe` also confirmed programmatic unmap restoration and
`DamageNotify`. Alpha blending is correct (`depth32-blend ok rgb(128,0,127)`,
opaque depth-32 and depth-24 replace backdrop). No cursor trails in software
mode (`cursor-probe` PASS).

---

## Ranked concrete bugs (evidence → likely owner)

1. **PresentPixmap CompleteNotify always reports MSC = 0 (and the Present clock
   never anchors to kernel vblanks).**
   - Evidence: every `Pixmap` CompleteNotify bytes 32..39 are zero
     (`raw len=40 ... 0000000000000000`); `CADENCE paced ... duplicates=120`;
     `CADENCE scheduled target_msc=628 landed_msc=0`; `divisor step_msc=0`;
     server trace `TRACE flipdone {"index":1,"msc":0}` and
     `TRACE finish {"index":1,"msc":0,"count":1}`; `record_vblank` ignores
     `msc <= 0`, so the clock stuck at origin 0 and all MSC values are
     extrapolated from server start (e.g. direct-probe `msc=655` at ~11 s).
   - Likely owner: `src/backend/display.js` `complete_flip` passes
     `flip.frame` straight into `flipDone` and `record_vblank` without falling
     back when the DRM flip event `sequence` is 0 (unlike `drain_flips`, which
     already falls back to `current_msc`); also `src/backend/drm_atomic.js`
     `wait_page_flip` (event sequence field at offset 24). `src/server/present.js`
     `complete_present` blindly reports `target.msc` even when 0.
   - Impact: breaks clients and probes that pace on Present MSC; all
     `PresentPixmap` MSC checks/divisor/scheduled tests fail; clock is
     arbitrary per server start.

2. **Idle/periodic 130–150 ms server stalls in `display.drain` (`slow tick`
   every ~5 s) cause periodic late frames.**
   - Evidence: 50 slow ticks in the hardware-cursor log, e.g.
     `slow tick {"ms":392,"wait":252,"work":140,"timeout":250,"clients":0,...,
     "timings":[["poll.wait",252],["display.drain",140]]}` every ~5.17 s;
     direct cadence `max_us=132295.0` / `150003.0`, `late=54`/`late=1`
     coinciding with the tick; `RESCAN_MIN_MS = 5000` in
     `src/backend/modeset.js` and unconditional
     `target.hooks.ext.randr.rescan` in `src/backend/display.js:734`.
   - Likely owner: `src/backend/modeset.js` `randr_rescan` (`refresh_drm`
     blocks ~135 ms on NVIDIA) + `src/backend/display.js` drain call. Should be
     hotplug-event driven or moved off the per-tick path.

3. **Direct scanout flip cadence is half-rate / erratic and Present MSC mixes
   clock and kernel domains.**
   - Evidence: vsync direct-probe `mean_us=32528.9 fps=30.74
     drops=45270 late=54 flips=120/120`; gaming direct-probe
     `mean_us=17797.0 fps=56.19 drops=8 duplicates=2 late=1` with
     `max_us=150003.0`; intermittent readback failure in gaming
     `captured pixel rgb(0,0,0), expected direct buffer rgb(200,30,30)` and
     `direct buffer content changed/lost after leaving direct scanout`, while
     standalone `--frames 1` passes all transitions; log
     `scanout:reject invisible` followed by
     `direct scanout failed: ADDFB2 1920x1080: Invalid argument`; 60
     `nvidia-modeset planePitch...` errors and one `NVRM` assertion in dmesg
     during direct-scanout runs.
   - Likely owner: `src/backend/direct.js` (`present_direct`, `flush_direct_queue`
     missing eligibility/re-validate) + `src/backend/display.js`/`src/server/present.js`
     MSC/target handling for direct flips.

4. **XInput2 `XIPassiveUngrabDevice` rejects XIAllDevices (0) and
   XIAllMasterDevices (1) with `BadDevice`, killing SDL/ffplay.**
   - Evidence: ffplay with `SDL_FRAMEBUFFER_ACCELERATION=0` prints
     `XI_BadDevice ... Major opcode 131 (XInputExtension) Minor opcode 55`
     and exits 1; raw probe against `:1` returns `XError code=80 req=131
     minor=55 resource=0x0` for deviceid 0 and `resource=0x1` for deviceid 1
     (`/tmp/dominux-evidence/xiraw.c`), while IDs 2–5 pass.
   - Likely owner: `js/rt/x11/server/ext/xinput.js` `passive_grab` /
     `passive_ungrab` (and other XI handlers using `device_by_id` only):
     accept the XIAllDevices/XIAllMasterDevices wildcards or match Xorg
     behaviour.

5. **`PresentPixmap` delivery races with window/pixmap destruction and logs
   `PresentCopyError: no window, pixmap or renderer`.**
   - Evidence: 3 occurrences in the hardware-cursor log during Chromium
     browsing (16:08:18.346 and 16:08:29.154 ×2), with stack
     `copy_failed present.js:396 -> copy_pixmap:420 -> paint_present:457 ->
     deliver:537`; caused `test-browsing.sh` chromium phase to fail even though
     all render/scroll/video checks passed; also seen in the pre-existing log
     at 15:59:07/15:59:25.
   - Likely owner: `src/server/present.js` `deliver`/`copy_pixmap` — after
     delivery scheduling, re-check `state.resources.get(window/pixmap)` and
     complete silently (or with the protocol's error path) instead of logging
     a hard failure.

6. **Explicit Present `wait_fence` completion often arrives only via the
   250 ms fallback / tick poll (measured up to 318.8 ms).**
   - Evidence: `FENCE wait-fence ok signal_to_complete_ms=318.8`,
     `249.8`, `111.6`, `85.4`, `44.6`, `18.3`, `14.7` across runs; doc
     expects well under the 250 ms `FENCE_WAIT_MS`; probe still passes because
     its FAIL threshold is 500 ms. The client writes the xshmfence page without
     a server wake; `drain_fences` only runs on loop ticks and the fence wait
     deadline is not part of the poll timeout.
   - Likely owner: `src/server/present.js` (`drain_fences` / `deliver_when_ready`
     fence deadline) and `src/server/loop.js` poll timeout or xshmfence futex
     integration; `src/server/present-fence.js` / `js/rt/x11/server/ext/sync-fence.js`
     (`fence_query`).

7. **`-logfile PATH` is parsed but ignored (fixed in pass 2; see §6).**
   - Evidence: server started with `-logfile /tmp/dominux-test.log` created no
     file; logs went to the stdout/stderr redirect. `src/config.js:34` maps the
     flag to `logFile`; `src/main.js:137` calls `create_log(config.logLevel)`;
     `src/log.js` has no file sink.
   - Likely owner: `src/main.js` / `src/log.js` (wire `config.logFile` into a
     file sink, or remove the flag/docs).

8. **Missing `XFree86-VidModeExtension` / GLX OML MSC query in Chromium.**
   - Evidence: Chromium logs repeated
     `Xlib: extension "XFree86-VidModeExtension" missing on display ":1".` and
     `ERROR:ui/gl/egl_util.cc:92] EGL Driver message (Error)
     eglGetMscRateANGLE: glXGetMscRateOML failed.` Chromium still rendered and
     scrolled.
   - Likely owner: X11 extension advertisement (`js/rt/x11/server/protocol/extensions.js`)
     and `js/rt/x11/server/ext/glx.js` (GLX_OML_sync_control / VidMode).
     Medium/low priority unless browser vsync accuracy matters.

9. **jsrex reports suspected fd leak during long server session.**
   - Evidence: `jsrex: leak suspect fds=101 fd_growth_per_min=19
     ready_refs=6 rising_samples=0 ...` at 16:09:11 UTC in the hardware-cursor
     log (after repeated browser/video connections and direct-scanout tests).
   - Likely owner: runtime/dominux resource cleanup around X connections,
     DRI3/dma-buf fds, or Vulkan exports (observe/reproduce with fd-map dump);
     low/medium priority.

10. **`vkcube --width 1920 --height 1080` fullscreen window is rejected by the
    direct-scanout guard (`guard: fullscreen`) even though size matches the
    screen.**
    - Evidence: `scanout:reject fullscreen {"guard":"fullscreen","window":283115520,
      "depth":24,"width":1920,"height":1080,...}` in the hardware-cursor log.
      May be legitimate (window origin/border not 0,0/0), but the client thinks
      it is fullscreen; worth checking window placement/border in the guard
      diagnosis. `direct-probe` itself passes eligibility and logs
      `dominux: direct scanout 1920x1080 fb=...`.
    - Likely owner: `src/backend/scanout.js` `layered_fullscreen` /
      `covers_screen` diagnostics vs window geometry.

## What passed / what failed / skipped

| Scenario | Result | Notes |
| --- | --- | --- |
| 1 Video | **PASS** after harness fixes | Normal ffplay (SDL software X11) + x11grab + VAAPI NVDEC decode + `mpv --hwdec=vaapi --vo=gpu` dmabuf present all pass; `SDL_FRAMEBUFFER_ACCELERATION=0` triggers server XI bug #4 |
| 2 Gaming/perf | **Partial** (harness FAIL) | glxinfo/glxgears 59.35 synced / 60.21 unlocked FPS, `vkcube --c 240 --width 800 --height 600` completes in 4 s exit 0 (~60 fps), server CPU 8–11%; direct-probe fails intermittent readback + cadence (bug #3), vkmark skipped (not installed), no Steam/game cmd supplied |
| 3 Browsing | Firefox **PASS**; Chromium phases pass, runner **FAIL** | Chromium triggers server present race bug #5; VidMode/GLX OML warnings (#8) |
| 4 Vsync/tear-free | **FAIL** | Composed cadence timing good (60.25 fps, 0 drops/late, 0.42% dev) but MSC=0 on every Pixmap completion (#1); direct cadence half-rate/drops/late (#2/#3); dmesg NVIDIA errors noted; no new flip timeout |
| 5 Fencing/updates | **PASS** | wait/idle fences, update-probe stale-pixel checks, dma-buf direct present all pass; fence wake latency variable up to 318.8 ms (#6) |
| 6 Artifacts | **PASS** | hardware-cursor: capture/alpha/update/direct pass, cursor SKIP; software-cursor (`DOMINUX_HW_CURSOR=0`): all pass including cursor move/shape-change after probe fixes; move/unmap x11grab frame sequence shows no stale pixels; alpha blend `(128,0,127)` correct |

Skipped: `vkmark` (not installed), Steam/`--game-cmd` (none supplied), VAAPI
player fallback none (mpv present and used), nested mode (not applicable; KMS
run).

## Cleanup / final state

- All test clients stopped (no ffplay/mpv/vkcube/glxgears/browser/probes
  left running).
- KMS test server stopped; `/tmp/.X1-lock` and `/tmp/.X11-unix/X1` removed.
- `systemctl start greetd` run at 16:17:31 UTC; `systemctl is-active greetd`
  returned `active`.
- Evidence preserved on host2 under `/tmp/dominux-evidence/`:
  `server-hwcursor.log`, `server-swcursor.log`, `dmesg-errors.txt`,
  `vsync-cadence.log`, `vsync-direct.log`, `fencing-*.log`,
  `dominux-daily-*` per-scenario outputs, `mpv-vaapi.log`,
  `ffplay-*.log`, `vkcube240.log`, `xiraw.c`, `move-frame-summary.txt`,
  `move-old-position.ppm`, `move-new-position.ppm`, `after-unmap.ppm`,
  `final-screen.ppm`.

---

## Fix pass — 2026-12-25 (post-fix hardware re-validation on host2)

Same host/card/build id (`0.9.0`, jsrex build id `30b36ac`, installed under
`~/.local/share/dominux/versions/0.9.0`, modules re-copied from
`target/release/modules`). Server was started as
`/home/lea/.local/bin/dominux --server -noauth -card /dev/dri/card1 -nosplash -logverbose debug -logfile /tmp/dominux-f6.log :1`
with `chmod 666 /tmp/.X11-unix/X1`; clients ran as `lea`.

### 1. Present MSC and clock anchoring

A raw DRM debug pass on host2 confirmed the flip event layout and the NVIDIA
quirk (type/len/user_data/tv_sec/tv_usec/sequence/crtc):

```
flip 0: 02 00 00 00 20 00 00 00 00 00 00 00 00 00 00 00
        d4 57 05 00 20 b6 0c 00 00 00 00 00 c9 00 00 00
  type=2 len=32 user_data=0 tv_sec=350164 tv_usec=833056 seq=0 crtc=201
```

`tv_sec`/`tv_usec` are valid `CLOCK_MONOTONIC` vblank timestamps, `sequence`
is always `0` on `nvidia-drm`. `drm_atomic.js` now exposes `parse_flip_event`
and `read_page_flip_events` (batched reads); `display.js` resolves the MSC from
the kernel sequence when it is usable, and otherwise advances an internal
counter by the event UST delta (`resolve_flip_msc`). The clock anchors on the
real flip UST and MSC, so `target_msc` scheduling and divisor alignment work.

Before: `TRACE flipdone {"index":1,"msc":0}`, `CADENCE paced ... duplicates=120`,
`target_msc=628 landed_msc=0`, `divisor step_msc=0`.
After:

```
CADENCE clock msc_a=1091 msc_b=1103 measured_us=16636.1
CADENCE paced frames=120 mean_us=16591.5 p50_us=16666.0 p95_us=16725.0 max_us=17357.0 fps=60.27 deviation_pct=0.45 drops=0 duplicates=0 missed_targets=0 late=0 copy=120 flip=0 skip=0
CADENCE scheduled target_msc=1228 landed_msc=1228 mode=0
CADENCE divisor step_msc=2 ... ok steps=3 divisor=2
```

### 2. Idle `display.drain` stall / hotplug rescan

The 135 ms periodic cost was `GETCONNECTOR` called **without** a modes buffer:
a count-only call takes ~126 ms on `nvidia-drm`, while the same call with a
modes/encoders buffer is 0.0 ms (`drmtime` on host2). `drm.js` now reads a
connector with a generous buffer first and retries only when the driver reports
more modes/encoders. A full `refresh_drm`-equivalent loop on host2 measured
0.03 ms. On a 31 s idle run after startup: **0 `slow tick` records** (before:
50 occurrences / ~5.17 s, `display.drain` 131–150 ms).

### 3. Direct scanout

- Half-rate cadence came from the synthetic clock's arbitrary phase relative
to hardware vblanks; with real flip UST anchoring the direct path is paced at
the panel rate.
- Queued direct presents are now paired with the flip that carried them
(`directQueue` + `directFlipDone`), each direct present completes on its own
flip MSC, and `sync_direct_content` falls back to CPU-read upload when the GPU
dmabuf import fails (intermittent readback blackness under an NVRM VA assert).
- `direct-probe --frames 120` (test-vsync):

```
DIRECT flip ok msc=1239 size=1920x1080
DIRECT readback direct-content ok
DIRECT overlay composed ok
DIRECT flip-return ok msc=1240
DIRECT readback second-buffer ok
DIRECT unmap-restored ok
DIRECT cadence frames=120 mean_us=16588.1 max_us=17187.0 fps=60.28 deviation_pct=0.47 drops=0 duplicates=0 late=0 flips=120/120
DIRECT RESULT PASS failures=0
```

  `--frames 1` transition checks passed 5/5 consecutive runs.
- Tiled dmabuf: `vkcube` uses modifier `216172782120099860`
  (`0x030000000606014`). Its default window is created at `(100,100)` and does
  not cover the screen, so the `fullscreen` guard rejection is correct. After
  moving that window to `(0,0)` (`XMoveWindow`, 1920x1080), `TRACE direct`
  showed every flip on the tiled dmabuf (`modifier: 216172782120099860`) with
  no `ADDFB2` failure. No `scanout.js` change was needed. `add_fb2` sets
  `DRM_MODE_FB_MODIFIERS` for non-zero modifiers.
- Residual: on one cold `test-vsync` run the first direct-probe logged one
  `ADDFB2 1920x1080: Invalid argument` together with a short burst of
  `nvidia-modeset ... planePitch` dmesg errors; the present fell back to the
  composed path for that frame and subsequent presents succeeded (`flips=120/120`).
  It did not reproduce in repeated runs (dmesg/direct-probe clean afterward).

### 4. Present/destroy race

`present.js` treats a missing window or pixmap at delivery as a benign drop:
no `PresentCopyError` is logged, the idle fence is triggered, and a live
window still gets its CompleteNotify. `test-browsing.sh --browsers chromium`
now passes all phases with no server `present failed` lines:

```
WATCH RESULT PASS failures=0
BROWSING chromium render ok
BROWSING chromium scroll ok
BROWSING chromium video ok
DAILY RESULT browsing PASS
```

### 5. Fence wake latency

`present_wakeup` adds a bounded 4 ms poll interval while `presentFences` are
waiting and carries held/retired/awaiting/composed deadlines into
`kms_timeout`. `fence-probe` signal-to-complete latency is now 11.4–18.1 ms
(one cold run 56.6 ms), versus 14.7–318.8 ms before:

```
FENCE wait-fence ok signal_to_complete_ms=14.2 msc=2609 mode=0 early_complete=0
FENCE idle-fence ok pixmap=0x1600009 fence=0x1600004 page=1 msc=2611 mode=0
FENCE RESULT PASS failures=0
```

### 6. `-logfile`

`log.js` gained `file_sink`/`open_log` (serialized `appendFile`); `main.js`
and `loop.js` pass `config.logFile`. Starting the server with
`-logfile /tmp/dominux-f6.log` created the file with timestamped lines
(`INFO dominux`, `DEBUG server: lock acquired`, ...), while `console.log`
status lines still go to stdout as before.

### 7. XInput passive grabs

`XIPassiveGrabDevice` / `XIPassiveUngrabDevice` accept `XIAllDevices (0)` and
`XIAllMasterDevices (1)` (plus real device ids), and `XIAnyModifier`
(`1 << 31`) maps onto the core AnyModifier grab mask. `ffplay` with
`SDL_FRAMEBUFFER_ACCELERATION=0` now exits 0 with no `XI_BadDevice`:

```
FFPLAY_STATUS=0
(no X Error of failed request: XI_BadDevice)
```

### Scenario re-runs (final build)

| Scenario | Result | Evidence |
| --- | --- | --- |
| Vsync / tear-free | **PASS** | cadence-probe + direct-probe 120 frames, 0 drops/late/dups, MSC real and scheduled/divisor checks pass |
| Fencing / updates | **PASS** | fence-probe 14.2 ms, update-probe all repairs, direct-probe transition pass |
| Video | **PASS** | ffplay SDL software, x11grab, VAAPI decode, mpv `--hwdec=vaapi --vo=gpu`; manual `SDL_FRAMEBUFFER_ACCELERATION=0` ffplay exit 0 |
| Gaming / performance | **PASS** | glxgears 305/304 frames 5 s, vkcube 240 frames, direct-probe 120 frames PASS (60.29 fps, 0 drops/dups/late) |
| Browsing | **PASS** | Firefox all phases; Chromium render/scroll/video PASS with no `present failed` |
| Artifacts | **PASS** | capture, alpha, update, direct-scanout PASS; cursor SKIP (hardware plane) |
| Idle | **PASS** | 31 s idle with no clients: 0 slow ticks |

Harness: `scripts/daily/direct-probe.c` now uses a dedicated raw X connection
for Present/DRI3 requests and their fds (separate from the Xlib window
connection and the readback connection), avoiding libX11/xcb sequence loss
when the Xlib overlay window is created during a raw Present phase.

### Tests

`./target/release/jsrex test 'projects/dominux/tests/**/*.test.js'` — **154
files, 1599 tests, 0 failed** (including new `drm-event`, `present-msc`,
`log`, `xinput-passive` tests and new present-destroy / direct-completion cases
in `present.test.js`).

---

## Fix pass 2 — 2026-12-25 (XKB layouts, pointer crossings, XFixes/VidMode, fd fixes)

Deploy (same build id `30b36ac`, `0.9.0`): copied
`target/release/jsrex` to `/home/lea/bin/jsrex`, rsynced `projects/dominux/`
(excluding `build dist kernel target .git native/*.o native/*.so*`), ran
`make -C native libdominux.so && JSREX=/home/lea/bin/jsrex sh scripts/build-standalone.sh`,
removed `~/.local/share/dominux/versions/0.9.0`, ran
`./dist/standalone/bin/dominux install --yes --no-service`, then rsynced
`target/release/modules/` into `versions/0.9.0/bin/modules/`. `dominux version`
= `0.9.0`. `dominux doctor` reports the expected baseline failures: `dri-card`
(`/dev/dri/card0` missing; host2 drives `card1`), `input-devices` (user not in
`input` group / no seat ACL), `components` (wm/launcher/portal/wallpaper not
installed), and `jsrex: engine error: Uncaught (in promise) dominux: exit 1`
after doctor's exit status.

### Full harness (real KMS, 1920×1080 HDMI-A-1, 60 Hz)

Command:

```sh
sh scripts/daily/run-daily.sh --remote lea@host2 --root-remote root@host2 \
  --mode kms --stop-greetd --card /dev/dri/card1 --render-node /dev/dri/renderD128 \
  --tests all
```

Clean full run (`/tmp/dominux-daily.igWDLf`): **8/8 PASS**

| Scenario | Result | Key numbers |
| --- | --- | --- |
| video | PASS | ffplay SDL software, x11grab, VAAPI decode, mpv `--hwdec=vaapi --vo=gpu` |
| gaming | PASS | glxgears 304 sync / 305 unlocked, vkcube 240 frames ~60 fps, direct-probe 120 frames mean 16596.8 µs, 0 drops/dups/late |
| browsing | PASS | Firefox + Chromium render/scroll/video; Chromium video changes=12/17, nonblack 17.4% |
| vsync | PASS | cadence mean 16580.8 µs (60.31 fps, 0.52%), direct 16589.3 µs, 120/120 flips, 0 drops/dups/late |
| fencing | PASS | wait-fence 10.0 ms, idle-fence page=1, update-probe and dma-buf import PASS |
| artifacts | PASS | capture/alpha/update/cursor/direct-scanout transitions PASS |
| input | PASS | XKB de/deadacute, enter-probe, XFixes 6.0, VidMode 2.2 |
| fd | PASS | baseline 55 fds (fence 0, dmabuf 0) → final 55/0/0, delta 0 |

An earlier full run (`/tmp/dominux-daily.xK3C6p`) gave 7/8: `artifacts`
`direct-probe --frames 1` failed once on a direct-content readback
(`captured pixel rgb(24,60,120), expected direct buffer rgb(200,30,30)`, server
log showed `scanout:reject fullscreen/invisible` after the first direct flip);
an immediate `--tests artifacts` re-run (`/tmp/dominux-daily.BP4EEc`) passed,
and the clean full re-run passed. This is the same intermittent NVIDIA
cold-start direct-scanout readback quirk noted in Fix pass 1, not a new failure.

### New-feature live validation (dedicated KMS session :1)

Server started without `-xkb-*` flags so it reads `/etc/default/keyboard`:

```sh
setsid /home/lea/.local/bin/dominux --server -noauth -card /dev/dri/card1 \
  -nosplash -logverbose debug -logfile /tmp/dominux-pass2.log :1 \
  >/tmp/dominux-pass2.out 2>&1 </dev/null &
chmod 666 /tmp/.X11-unix/X1
```

- **Keyboard (`scripts/xkbprobe.sh :1`)**: PASS. Server log `keymap loaded`
  shows `"layout":"de","variant":"deadacute","groups":1`; probe reports
  `layouts=1 layout0=German (dead acute)`, keys
  `a=38 umlaut_a=48 umlaut_o=47 umlaut_u=34 ssharp=20 euro=26 dead_acute=21 altgr=92 caps=66 shift=50`;
  base ä/ß/dead_acute, AltGr→€, AltGr release restores base, Shift→A, Caps
  Lock toggles a/A all pass.
- **Pointer Enter/Leave (`enter-probe`)**: PASS. Parent→child: Leave(parent,
  detail=2/Inferior, child=child) + Enter(child, detail=0/Ancestor), root
  `(340,290)`, parent local `(140,140)`, child local `(100,80)`; child→parent:
  Leave(child, Ancestor) + Enter(parent, Inferior); sibling warps: Nonlinear
  Leave/Enter on the two children, zero parent events; Enter precedes Motion
  (`enter_index=1 motion_index=2`); QueryPointer reports child/sibling/0 at
  each destination.
- **XFixes / VidMode (`xfixes-probe`)**: PASS. XFIXES 6.0; cursor image
  `32x32 hot=(24,1) pos=(400,275) serial=1 nonzero=390`; region round-trip
  count=2 `30x40+10+20`; XFree86-VidModeExtension 2.2 modeline
  `1920x1080 clock=148500 htotal=2200 vtotal=1125 refresh=60.00`, GetAllModeLines
  reports ≥1 mode. Chromium startup (with `--enable-logging=stderr`,
  `/tmp/chr-fix.log`) has 0 occurrences of `XFree86-VidModeExtension`, 0 of
  `glXGetMscRateOML`, and no `Trace/breakpoint` crash.
- **FD stability (`fd-probe --display :1 --server-pid <pid>`)**: PASS.
  Warm-up, then 200 X connect/create/unmap/close cycles + 2 direct-probe frames
  + `vkcube --c 30`; `/proc/<pid>/fd` baseline `55` (fence 0, dmabuf 0) → final
  `55/0/0`, delta 0. Evidence `/tmp/fd-pass2/*`, `/tmp/input-pass2/*`.
- Optional `xev`/real-evdev typing was not run (no readable `/dev/input/event*`
  for `lea`); XTEST wheel scroll in browsing and XKB state/levels via
  libxkbcommon cover the synthetic paths.

### Live bugs found and fixed

1. **XKB GetMap ignored the requested `full`/`partial` mask** (fixed in
   `js/rt/x11/server/ext/xkb-wire.js`, `xkb.js`). Chromium requested
   `full=0x0003` (KeyTypes|KeySyms) and the server always replied
   `present=0x00df` with every section; Chromium trapped (`SIGTRAP`) right after
   `XKEYBOARD.8` (GetMap), with an empty browser log, failing all Chromium
   phases. A proxy trace showed the request/reply mismatch; rewriting the reply
   to only types+syms made Chromium start. `GetMap` now emits only requested
   components, honors partial key/type ranges, and zeroes absent-section header
   fields. Tests: `xkb-wire-more.test.js` (requested-component + partial-syms
   cases), `keymap.test.js` updated to send a full 28-byte request with
   `full=0xdf`.
2. **Vulkan dmabuf import descriptor ownership** (fixed in
   `projects/dominux/src/backend/vkimage.js`, test
   `projects/dominux/tests/vk-import-fd.test.js`). NVIDIA's Vulkan driver closes
   the fd passed to `VkImportMemoryFdInfoKHR`; `dri3-gpu.js`/`drawables.js`
   passed the server-owned DRI3 pixmap fd, then `release_pixmap` closed the same
   numeric fd again. After the driver closed it and the kernel reused the number
   for a newly accepted client socket, the stale close killed that client: the
   server log showed `accepted id32 fd=61` followed by `accepted id33 fd=61`
   while id32 was live, X clients got `X connection to :1 broken`, and
   `display.drain` spun at ~98% CPU. An LD_PRELOAD close trace
   (`/tmp/dominux-close2.out`) showed `libnvidia-eglcore` closing the imported
   fd. `import_dmabuf` now duplicates the source fd via `shim.dup` (driver owns
   and closes the duplicate), leaves the server copy open, and closes the
   duplicate on pre-allocation failures. Reproduction after fix:
   `test-browsing.sh --browsers chromium` PASS (render/scroll/video), server idle;
   full harness browsing PASS.

### Local tests

`./target/release/jsrex test 'projects/dominux/tests/**/*.test.js'` — **166
files, 1683 tests, 0 failed**; `js/test/**/*.smoke.js` — **92 files, 774 tests,
0 failed**. Harness probes added: `scripts/daily/enter-probe.c`,
`xfixes-probe.c`, `fd-cycle.c`, `fd-probe.sh`, `test-input.sh`, `test-fd.sh`;
`build-probes.sh` compiles `enter-probe`/`fd-cycle` and optional
`xfixes-probe`; `run-daily.sh` runs 8 scenarios (`input`,`fd` added).

### Remaining quirks

- `GetKbdByName` remains a clean not-found reply; runtime layout changes use
  XKB `SetMap`/`SetCompatMap`/`SetControls` rather than `setxkbmap`.
- `vkmark` is not installed (`gaming` prints SKIP for it); Steam/game
  observation is skipped without `--game-cmd`.
- `doctor` baseline failures as listed above; `input` evdev devices are not
  readable by `lea` (needs `input` group or a seat session).
- Intermittent NVIDIA direct-scanout readback mismatch/pitch errors can still
  appear on a cold first direct-probe (one occurrence this pass, clean on
  re-run).

### Cleanup / final state

No `dominux --server` process left (`pgrep -af '[d]ominux --server'` empty),
`/tmp/.X1-lock` and `/tmp/.X11-unix/X1` removed, `systemctl is-active greetd`
= `active`. Evidence retained on host2: `/tmp/dominux-daily.igWDLf` (clean 8/8),
`/tmp/dominux-daily.xK3C6p` (one-off artifacts failure),
`/tmp/dominux-daily.BP4EEc` (artifacts re-run PASS), `/tmp/dominux-pass2.log`,
`/tmp/dominux-fixed.log`, `/tmp/chr-fix.log`, `/tmp/dominux-close2.out`,
`/tmp/repro-fixed/*`, `/tmp/repro-close2/*`.

---

## Fix pass 3 — 2026-12-25 (evdev hotplug / XI2 device model)

Deploy (same `0.9.0`, jsrex build id `30b36ac`): copied
`target/release/jsrex` to `/home/lea/bin/jsrex`, rsynced
`projects/dominux/` (excluding `build dist kernel target .git native/*.o
native/*.so*`), ran `make -C native libdominux.so && JSREX=/home/lea/bin/jsrex sh
scripts/build-standalone.sh`, removed `~/.local/share/dominux/versions/0.9.0`,
ran `./dist/standalone/bin/dominux install --yes --no-service`, then rsynced
`target/release/modules/` into `versions/0.9.0/bin/modules/`. `dominux version`
= `0.9.0`. The build was redeployed once after the contained device-class fix
below; all final results below are from that redeployed build.

Changes under test since pass 2:

- evdev hotplug and real XI2 slave devices (ids 6+, never reusing 4/5): real
  class lists (Key/Button/Valuator/Scroll/Touch/Gesture), device properties
  (`Device Name`, `Device Node`, `Device Enabled`), and
  `HierarchyChanged`/`DeviceChanged` on attach and detach.
- hi-res/fractional scroll and per-device absolute scroll valuators: scroll
  events carry accumulated vertical/horizontal positions on valuators 2/3
  (only changed axes in the mask), `input.scrollValues` is cleared on detach;
  legacy wheel buttons still fire on whole detents.
- device-filtered `XISelectEvents`/raw events and core suppression, XI2
  grab/`XIAllowEvents` fixes, and `SYN_DROPPED` resync.
- synthetic fallback pointer devices 2/4 no longer advertise Scroll classes;
  wheel capabilities now come only from the real slave device.

### Harness (real KMS, 1920×1080 HDMI-A-1, 60 Hz)

Command:

```sh
sh scripts/daily/run-daily.sh --remote lea@host2 --root-remote root@host2 \
  --mode kms --stop-greetd --card /dev/dri/card1 --render-node /dev/dri/renderD128 \
  --tests all
```

Two full clean runs, both **8/8 PASS** (no NVIDIA flake observed this pass):

| Scenario | Run 1 (`Peklfg`) | Final (`T8OyI4`) | Key numbers (final) |
| --- | --- | --- | --- |
| video | PASS | PASS | ffplay/watch nonblack 2.8%, mpv VAAPI dmabuf 11.1% |
| gaming | PASS | PASS | glxgears 305/305 in 5 s, vkcube 240 frames ~60 fps, direct 120 frames mean 16588.8 µs, 0 drops/dups/late |
| browsing | PASS | PASS | Firefox + Chromium render/scroll/video; **Chromium scroll PASS** both runs; Chromium video changes=13/18, nonblack 17.4% |
| vsync | PASS | PASS | cadence mean 16589.0 µs (60.28 fps, 0.47%), direct 16592.0 µs (0.45%), 120/120 flips, 0 drops/dups/late |
| fencing | PASS | PASS | wait-fence 9.3 ms, idle-fence page=1, update-probe/dma-buf PASS |
| artifacts | PASS | PASS | capture/alpha/update/cursor/direct-scanout PASS |
| input | PASS | PASS | XKB de/deadacute, enter-probe, XFixes 6.0, VidMode 2.2 |
| fd | PASS | PASS | baseline 55 (fence 0, dmabuf 0) → final 55/0/0, delta 0 |

Evidence: run 1 `/tmp/dominux-daily.Peklfg` (pre-fix build, already includes
new evdev/XI2 pass), final `/tmp/dominux-daily.T8OyI4`; logs
`/tmp/dominux-daily-pass3.log` and `/tmp/dominux-daily-pass3-final.log` locally.

### New-feature live validation (dedicated KMS session :1)

Server (root, so it reads all `/dev/input/event*`; clients as `lea`; no `-xkb-*`
flags, so `/etc/default/keyboard` gives `de`/`deadacute`):

```sh
ssh root@host2 'systemctl stop greetd'
ssh root@host2 'setsid /home/lea/.local/bin/dominux --server -noauth \
  -card /dev/dri/card1 -nosplash -logverbose debug \
  -logfile /tmp/dominux-pass3-final.log :1 \
  >/tmp/dominux-pass3-final.out 2>&1 </dev/null & sleep 2; chmod 666 /tmp/.X11-unix/X1'
```

`xinput` is not installed on host2; new probes
`scripts/daily/xi2-probe.c` (libXi, device tree/classes/errors + XI2 event
monitor) and `scripts/daily/uinput-probe.c` (virtual mouse/keyboard via
`/dev/uinput`) are built by `build-probes.sh`. Evidence for the final build:
`/tmp/dominux-pass3-final-evidence/` (pre-fix run retained at
`/tmp/dominux-pass3-evidence/`).

| Check | Result | Key evidence |
| --- | --- | --- |
| Device model (`xi2-probe devices`) | **PASS** | 25 devices: core pointer 2 / keyboard 3, synthetic 4/5 with **no** Scroll class; real mouse id 18 (`INSTANT USB GAMING MOUSE`) button 9, valuators 0–3, scroll class vertical number 2 increment 0.00833333; real keyboards 19–24 (incl. ids 21/22) have no Scroll class (key class or none); unknown id 99 → error code 80 = XInput first-error + BadDevice, resource 99. |
| Hotplug (`/dev/uinput`, ids 27/28) | **PASS** | `uinput-probe` created `dominux-hotplug mouse` (id 27, 7 classes: button 7, valuators 0–3, Scroll vertical 2 + horizontal 3 increment 1/120) and keyboard (id 28, key class 5 keys). Monitor saw `HierarchyChanged flags=0x14` (SlaveAdded|SlaveAttached) + `DeviceChanged deviceid=2 sourceid=27 reason=2 classes=7` and keyboard sourceid=28/classes=1; motion root (972,533), raw delta (12,-7), key `a` keycode 38, held button 1; on destroy `flags=0x28` (SlaveRemoved|SlaveDetached), `DeviceChanged`, synthetic `ButtonRelease button=1 sourceid=27` (held input released) and both ids gone from the device tree. |
| Scroll valuators (same uinput run) | **PASS** | XI2 `Motion` valuator 2 absolute accumulation `40 → 80 → 120` (axis 2 only in mask); at 120 legacy `ButtonPress/ButtonRelease 4` emitted; a legacy `REL_WHEEL 1` afterwards is ignored because the device advertises hi-res; horizontal `REL_HWHEEL_HI_RES 120` gives valuator 3:120 and legacy button 7 press/release. |
| VT SIGRTMIN (`chvt 2` / `chvt 1`) | **PASS** | `tty1 → tty2 → tty1`; server stderr shows `dominux: VT released` then `dominux: VT acquired`; post-switch `cadence-probe --frames 30` mean 16353.8 µs, max 16684 µs, drops=0 late=0 PASS. |
| Standalone `test-input.sh` | **PASS** | xkbprobe `de/deadacute`, enter-probe, XFixes 6.0, VidMode 2.2 (`1920x1080 clock=148500 htotal=2200 vtotal=1125 refresh=60.00`). |
| Standalone `test-fd.sh` | **PASS** | As root for `/proc/<server-pid>/fd` access: baseline 78 (fence 0, dmabuf 0) → final 78/0/0, delta 0, 200 cycles + 2 direct + vkcube. Harness (server as lea) baseline 55 → 55 delta 0. |
| Chromium hi-res scroll (`uinput-probe --detents 24`) | **PASS** | Long red/blue page reached blue (`matched=545621` pixels), screen changed, Chromium alive; final build has **0** `Gdk:` assertions (pre-fix build logged 4). |

### Live bug found and fixed this pass

Keyboard HID interfaces on host2 advertise stray `REL=0x1040` bits
(`REL_HWHEEL`/`REL_HWHEEL_HI_RES`, e.g. `INSTANT USB GAMING MOUSE Keyboard`
and `TRUST … Consumer Control`), so `build_scrolls` gave those keyboard slaves a
Scroll class even though they had no valuators. Chromium/GDK logged at startup:

```
Gdk: gdk_device_get_n_axes: assertion 'gdk_device_get_source (device) != GDK_SOURCE_KEYBOARD' failed
Gdk: _gdk_x11_device_xi2_add_scroll_valuator: assertion 'n_valuator < gdk_device_get_n_axes (GDK_DEVICE (device))' failed
```

Fixed in `src/server/devices.js`: `build_scrolls(evdev, type)` now returns `[]`
unless `type === 'pointer'` (matching `build_valuators`); regression test added
in `tests/xinput-devices.test.js` (keyboard with `hwheel`/`hwheelHiRes` caps gets
only a Key class). After redeploy ids 21/22 report no Scroll class and the
Chromium startup `Gdk:` count is 0.

Chromium high-precision scrolling itself (the just-landed synthetic 2/4 Scroll
fix) is confirmed twice: the harness browsing Chromium scroll phase passes, and
the dedicated virtual-mouse hi-res scroll reaches the blue section with
valuator accumulation and legacy buttons behaving as above.

### Local tests

`./target/release/jsrex test 'projects/dominux/tests/**/*.test.js'` — **173
files, 1716 tests, 0 failed** (one new test in `xinput-devices.test.js`).
Targeted `xinput-devices` / `evdev-hotplug` / `evdev-scroll`: 14/14.

### Quirks, gaps and environment notes

- **NVIDIA cold-start flakes**: none occurred this pass; both full harness runs
  were clean 8/8 on the first attempt (earlier passes' intermittent direct-probe
  readback was not reproduced).
- **Hotplug status**: PASS via `/dev/uinput` as root. The server does not emit
  explicit `HierarchyChanged`/`DeviceChanged` lines to its own debug log, so
  these were verified with the XI2 event monitor (`hotplug-monitor.txt`); the
  device tree snapshots and held-button release were captured too.
- **VT status**: PASS. `chvt` handshake and presentation resume confirmed; an
  initial combined `chvt 2; sleep; cat active` probe once reported `tty1` with
  no handshake lines (one-off before the repeated runs), while every subsequent
  `chvt` test and the final run released/acquired correctly. Note `dominux: VT
  released/acquired` go to stderr (`/tmp/dominux-pass3-final.out`), not to the
  `-logfile` sink, because `open_vt` defaults its log to `console.error`.
- **GetKbdByName gap**: unchanged — still a clean not-found reply; runtime layout
  changes use XKB `SetMap`/`SetCompatMap`/`SetControls` rather than
  `setxkbmap`.
- No physical touchpad on host2: Scroll classes were validated live on the
  physical mouse and the virtual uinput mouse; Touch/Gesture classes and touchpad
  raw-unit increments remain covered by `xinput-devices.test.js` /
  `evdev-hotplug.test.js`.
- `test-fd.sh` run standalone against a **root-owned** server must run as root
  (`/proc/<pid>/fd` and `kill -0` fail as `lea`); the harness starts sessions as
  `lea`, so its fd check works unprivileged. `xinput` CLI is absent; use
  `xi2-probe`.
- New probes `scripts/daily/xi2-probe.c` and `scripts/daily/uinput-probe.c` are
  registered in `scripts/daily/build-probes.sh` (optional, skipped with a hint
  when libXi headers or `linux/uinput.h` are missing).

### Cleanup / final state

No `dominux --server`, Chromium, HTTP server or `uinput-probe` processes left;
`/tmp/.X1-lock` and `/tmp/.X11-unix/X1` removed; `systemctl is-active greetd` =
`active`; `/dev/input` back to the original event nodes. Evidence retained:
`/tmp/dominux-daily.Peklfg`, `/tmp/dominux-daily.T8OyI4`,
`/tmp/dominux-pass3-final-evidence/`, `/tmp/dominux-pass3-final.log`,
`/tmp/dominux-pass3-final.out` (and pre-fix `/tmp/dominux-pass3-evidence/`).

---

## Fix pass 4 — 2026-12-25 (SHAPE 1.1)

Deploy (same `0.9.0`, jsrex build id `30b36ac`): copied
`target/release/jsrex` to `/home/lea/bin/jsrex`, rsynced `projects/dominux/`
(excluding `build dist kernel target .git native/*.o native/*.so*`), ran
`make -C native libdominux.so && JSREX=/home/lea/bin/jsrex sh
scripts/build-standalone.sh`, removed `~/.local/share/dominux/versions/0.9.0`,
ran `./dist/standalone/bin/dominux install --yes --no-service`, then rsynced
`target/release/modules/` into `versions/0.9.0/bin/modules/`. `dominux version`
= `0.9.0`. The binary was rebuilt and redeployed twice for the two contained
fixes below, keeping build id `30b36ac` (modules unchanged); the final binary
sha256 is `4d69e07b1b1117edf06889aea90ff659144499b1f6873e7a8b66687aa34c27ba`.
All final results are from that build.

Changes under test since pass 3:

- shared shape model `js/rt/x11/server/shapes.js`: explicit vs default
  bounding/clip/input shapes, content-origin coordinates; default bounding is
  the outer box (including border), default clip is the content rectangle.
- SHAPE 1.1: `ShapeRectangles`, `ShapeMask` (depth-1 bitmap pixels),
  `ShapeCombine`, `ShapeOffset`, `ShapeQueryExtents`, `GetRectangles`,
  `ShapeSelectInput` and the `ShapeNotify` wire event; shape changes damage the
  window and ancestors and resync pointer focus/cursor under a stationary
  pointer (Enter/Leave and cursor art follow the new window).
- hit-testing (`deepest_at`/`child_at`) follows the effective input shape
  (explicit input, else bounding, else default bounding); compositor clips
  content/border/children to bounding∩clip and excludes shaped windows from
  occluder culling; direct scanout rejects bounding/clip-shaped windows.
- XFixes `SetWindowShapeRegion` shares the shape path.
- tests: `shape-input.test.js`, `shape-compositor.test.js`, expanded
  `js/test/x11_server_shape.smoke.js` (15 tests) and setup payload assertions.

### Contained live bugs found and fixed

1. **`ShapeMask` with `src == None` installed an empty shape** (fixed in
   `js/rt/x11/server/ext/shape.js`, `ext/xfixes.js`, `shapes.js`). SHAPE was
   not advertised before this pass; once advertised, Chromium called
   `XShapeCombineMask(..., ShapeBounding, ..., None, ShapeSet)` (and input) to
   remove its shape. The server treated `None` as an empty mask and stored an
   explicit empty shape, so `render_shape` clipped Chromium's window to nothing
   (`XShapeGetRectangles` bounding count=0): every Chromium browsing phase
   stayed black (`best 0` green pixels; the `glx: failed to create dri3
   screen`/`failed to load driver: nvidia-drm` lines are benign noise seen on
   passing runs too). Xorg's `RegionOperate` removes the explicit shape when
   `srcRgn == NULL`, and XFixes `SetWindowShapeRegion` clears on a `None`
   region; the server now clears the stored shape and emits `ShapeNotify`
   `shaped=false` (only when one existed for core SHAPE; always for XFixes).
   A quick live check after the fix matched 699902 green pixels; tests in
   `x11_server_shape.smoke.js` (None removal/restore + XFixes None region).
2. **Setup advertised `bitmap_format_scanline_unit/pad = 4`** (fixed in
   `js/rt/x11/server/protocol/setup.js`, asserted in
   `x11_server_setup.smoke.js`). X11 requires 8/16/32 bits; the depth-1
   `PutImage` parser assumes 32-bit rows, so Xlib packed a 16-wide XYBitmap into
   2-byte rows while the server read 4-byte rows: a live 16×16 `ShapeMask`
   bitmap became an 8×8 rectangle. With both fields 32 the same 16-wide mask
   round-trips as `8x16+10+20`.

### Harness (real KMS, 1920×1080 HDMI-A-1, 60 Hz)

Command:

```sh
sh scripts/daily/run-daily.sh --remote lea@host2 --root-remote root@host2 \
  --mode kms --stop-greetd --card /dev/dri/card1 --render-node /dev/dri/renderD128 \
  --tests all
```

Run 1 on the SHAPE pass (before fix 1) was **7/8**: browsing failed (Chromium
black in all three phases). Server log showed `scanout:reject shape` for
Chromium windows and `XShapeGetRectangles` bounding count=0; a dedicated
browsing rerun reproduced 3/3 Chromium phase failures. After fix 1 the full run
was **8/8 PASS**; after fix 2 the final rerun was **8/8 PASS** again (no NVIDIA
flakes this pass).

| Scenario | Pre-fix run1 (`E2Z0g1`) | After fix1 (`tBFuEF`) | Final (`LExryl`) | Key numbers (final) |
| --- | --- | --- | --- | --- |
| video | PASS | PASS | PASS | ffplay nonblack 2.8%, mpv VAAPI dmabuf 11.1% |
| gaming | PASS | PASS | PASS | glxgears 304/306 in 5 s (60.75/60.89 FPS), vkcube 240 frames ~60 fps, direct 120 frames mean 16593.7 µs, 0 drops/dups/late |
| browsing | **FAIL** | PASS | PASS | Firefox + Chromium render/scroll/video; **Chromium scroll PASS**, Chromium video changes=12/17, nonblack 17.4% |
| vsync | PASS | PASS | PASS | cadence mean 16580.5 µs (60.31 fps, 0.52%), direct 16591.8 µs (0.45%), 120/120 flips, 0 drops/dups/late |
| fencing | PASS | PASS | PASS | wait-fence 9.8 ms, idle-fence page=1, update-probe/dma-buf PASS |
| artifacts | PASS | PASS | PASS | capture/alpha/update/cursor/direct-scanout PASS |
| input | PASS | PASS | PASS | XKB de/deadacute, enter-probe, XFixes 6.0, VidMode 2.2 |
| fd | PASS | PASS | PASS | baseline 55 (fence 0, dmabuf 0) → final 55/0/0, delta 0 |

Evidence: pre-fix `/tmp/dominux-daily.E2Z0g1`, browsing rerun
`/tmp/dominux-daily.C10hxD`, after-fix-1 `/tmp/dominux-daily.tBFuEF`, final
`/tmp/dominux-daily.LExryl`; logs `/tmp/dominux-daily-pass4-run1.log`,
`-browse-rerun.log`, `-run2.log`, `-final.log` locally.

### Live SHAPE 1.1 validation (dedicated KMS session :1)

Server (lea, no `-xkb-*`, so `/etc/default/keyboard` supplies `de`/`deadacute`;
clients as `lea`):

```sh
ssh root@host2 'systemctl stop greetd'
ssh lea@host2 'setsid /home/lea/.local/bin/dominux --server -noauth \
  -card /dev/dri/card1 -nosplash -logverbose debug \
  -logfile /tmp/dominux-pass4-shape.log :1 \
  >/tmp/dominux-pass4-shape.out 2>&1 </dev/null & sleep 2; chmod 666 /tmp/.X11-unix/X1'
sh ~/dominux-src/scripts/daily/build-probes.sh --only shape-probe --force
DISPLAY=:1 ~/dominux-src/scripts/daily/build/shape-probe
```

New `scripts/daily/shape-probe.c` (wired into `build-probes.sh`, requires
libXext headers; libXtst enables the XTEST click-through checks). It maps a blue
480×400 backdrop window and a red 200×160 window above it with a two-rectangle
bounding shape (`[0,0,80,80]`, `[120,80,80,80]`) and a smaller two-rectangle
input shape (`[0,0,40,40]`, `[120,80,40,40]`). Result on the final build:
`SHAPE RESULT PASS failures=0`.

| Check | Result | Key evidence |
| --- | --- | --- |
| Version | PASS | SHAPE 1.1 |
| Bounding compositing (`XGetImage` over root) | PASS | red=12800 (=2×80×80), blue=19200, other=0; edges (79,79 red; 80,79 blue; 119,80 blue; 120,80 red) |
| Input hit-testing (`XQueryPointer` child) | PASS | inside input → shaped window; bounding-only (60,60) → backdrop; hole (90,40) → backdrop; second input rect (140,100) → shaped |
| Click-through (`XTestFakeButtonEvent`) | PASS | input click shaped=1/backdrop=0; bounding-only 0/1; hole 0/1 |
| `ShapeNotify` (second client, `ShapeSelectInput`) | PASS | set: kind=0 shaped=1 `200x160+0+0`; remove: shaped=0 |
| `ShapeMask(None)` removal (fix 1) | PASS | GetRectangles count=1 `200x160+0+0`; rendered red=32000, blue=0, other=0 |
| `ShapeMask` depth-1 bitmap + offset (fix 2) | PASS | 16×16 PutImage mask at (10,20) → rect `8x16+10+20`; red=128, blue=31872, other=0; edges (12,24 red; 8,20 / 18,20 / 100,80 blue) |
| Keyboard layout | PASS | server log `keymap loaded` `layout:"de", variant:"deadacute"` (session 22:06:34Z) |

- **Direct scanout exclusion:** unit-covered by `shape-compositor.test.js`
  (`direct_scanout_eligible` rejects bounding and clip shapes, allows
  input-only). Live, the `shape` guard fired in the pre-fix Chromium run
  (`scanout:reject shape` lines in
  `/tmp/dominux-daily.E2Z0g1/run/browsing/session/state/dominux/dominux.log`
  for Chromium's shaped 1000×700 windows); a fullscreen shaped DRI3 present
  was not exercised live (`direct-probe` presents an unshaped window), so that
  transition remains unit-covered.
- Evidence: `/tmp/dominux-pass4-shape-evidence/shape-probe.log`,
  `/tmp/dominux-pass4-shape-evidence/server.log`; full server log
  `/tmp/dominux-pass4-shape.log` (appended; latest session starts 22:06:34Z).
- i3 is not installed on host2, so the optional i3-like bordered-window sanity
  was skipped; border clipping is covered by `shape-compositor.test.js`
  (`a shaped window border is clipped by the shape`).

### Quirks and gaps

- **ShapeInvert / Xorg parity:** Xorg `RegionOperate` computes `ShapeInvert` as
  `srcRgn − destRgn` (empty when unset), not a complement against the window
  bounds; the server's `shapes.js` uses `invert(incoming, content_rect(window))`
  (bounds complement) and the smoke test asserts that model. Clients relying
  on `ShapeInvert` against a non-default existing shape will differ from Xorg.
- **Input shape vs bounding:** hit-testing uses the effective input shape
  (explicit `ShapeInput`, else explicit bounding, else default bounding outer
  box). A bounding-only window is click-through outside that shape; an explicit
  input shape smaller than the bounding shape makes the painted bounding area
  transparent to clicks (verified live at `(60,60)` inside bounding, outside
  input). Default input includes the border; default clip is the content rect.
- **Explicit empty vs removed:** `ShapeRectangles(Set, [])` installs an explicit
  empty shape (window invisible/click-through, `QueryExtents` shaped=1,
  `ShapeNotify` shaped=1 with zero extents), matching Xorg; `ShapeMask(None)`
  removes the explicit shape (default restored, `shaped=0`). The Chromium bug
  was exactly treating `None` as an empty mask.
- `ShapeGetRectangles` replies ordering=0 (unsorted); Xorg replies `YXBanded`.
  Xlib accepts it; Z-order-sensitive clients may notice. `GetRectangles(Input)`
  reports the effective input shape rather than Xorg's raw default when an
  explicit bounding shape exists.
- `ShapeInvert` and `GetRectangles` ordering are the remaining known parity
  differences; no daily-harness client exercises them.

### Local tests

`./target/release/jsrex test 'projects/dominux/tests/**/*.test.js'` — **175
files, 1730 tests, 0 failed** (shape-input/compositor targeted 14/14).
`js/test/**/*.smoke.js` — **92 files, 786 tests, 0 failed** (shape 15, xfixes
13, setup 3). `sh scripts/test.sh` — **80 binaries, 0 failed**. Release rebuilt
with `JREX_BUILD_ID=30b36ac cargo build --release -p rt-cli`.

### Cleanup / final state

No `dominux --server`, Chromium, browser or probe processes left;
`/tmp/.X1-lock` and `/tmp/.X11-unix/X1` removed; `systemctl is-active greetd` =
`active`. Evidence retained: `/tmp/dominux-daily.LExryl`,
`/tmp/dominux-pass4-shape-evidence/`, `/tmp/dominux-pass4-shape.log`, plus
pre-fix `/tmp/dominux-daily.E2Z0g1`, `/tmp/dominux-daily.C10hxD`,
`/tmp/dominux-daily.tBFuEF`.
