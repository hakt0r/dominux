# BACKLOG — open defects after 0.7.14

Every entry is reproducible on `host1.local` (`DISPLAY=:1`, 2880×1800, scale 2×,
dominux 0.7.16). Symptoms come from the live session; the *Evidence* line is
what was actually observed, the *Cause* line is the working hypothesis until a
fix proves it.

| # | Severity | Area | State |
| --- | --- | --- | --- |
| 1 | critical | rendering | **fixed** (0.7.15) |
| 2 | critical | tray | **fixed** (0.7.15) |
| 3 | high | rendering | open |
| 4 | high | session | **fixed** (0.7.17) |
| 5 | high | performance | **fixed** (0.7.17) |
| 6 | medium | rendering | **fixed** (0.7.17) |
| 7 | medium | session | **fixed** (0.7.17) |
| 8 | low | fonts | **fixed** (0.7.17) |
| 9 | low | hover | **fixed** (0.7.17) |
| 10 | medium | tray | **fixed** (0.7.18) |
| 11 | medium | capture | **fixed** (0.7.17) |

---

## 1. GTK text is invisible (ARGB32 glyphs are parsed as empty)

**Symptom.** Every GTK3/GTK4 application paints its window background and then
no text at all: file dialogs, the gnome-keyring unlock prompt, GTK preference
windows, section headings in Firefox. Firefox's own windows are fine because
they do not use cairo's XRender text path.

**Evidence.** `python3 gtkprobe.py 3.0` maps a 944×1736 window with the correct
theme background and a completely empty label. An `xtrace` capture of the same
client shows the whole text pipeline is exercised:

```
RENDER CreateGlyphSet gsid=0x0680000e format=0x00000004
RENDER AddGlyphs glyphset=0x0680000e glyphids=0x2a; glyphs={width=19 height=20 ...}
```

Format `4` in dominux's `QueryPictFormats` reply is **depth 32** (ARGB32), not
A8. The request is 1548 bytes: 28 bytes of header plus `19 × 20 × 4` bytes of
pixel data, so the client really is sending 32-bit glyphs (cairo's component
alpha / subpixel text). The glyph bytes are `b,g,r,a` quadruples whose channels
differ per pixel, e.g. `72 55 36 55`.

**Cause.** `js/rt/x11/server/pictures.js` → `read_bitmap` copied only depth 8
and unpacked depth 1. For depth 32 it left the whole coverage bitmap zeroed,
so every glyph uploaded an empty atlas rect and composited as fully
transparent. `render-paint.js` additionally rejects `component-alpha` sources
with `BadPictOp`, which is the second half of the same feature.

**Fixed in 0.7.15.** `read_bitmap` now decodes depth 32 (coverage from the
alpha channel), depth 4 and depth 1. Verified live: a GTK3 label, a zenity
dialog and the keyring prompt all render with subpixel antialiasing.
Component alpha still degrades to single-channel coverage, which is correct
for grayscale-equivalent output but not per-channel subpixel filtering.

---

## 2. Tray popups flicker on open, close and switch

**Symptom.** The network/bluetooth/energy menu visibly paints, disappears and
paints again; switching tabs flashes the old menu before the new one.

**Evidence.** `journalctl --user -u dominux.service` from the last run:

```
dxpopup: OPEN fresh 680x1004 pending=0
dxpopup: LOAD seq=1 680x1004 pending=1
dxpopup: SHOW-FALLBACK surface=0 pending=1 ready=0
dxpopup: SIZE seq=1 pending=2 accept>=3
dxpopup: MOVE 680x1050 changed=1 ready=1 accept>=3
dxpopup: SNAPSHOT seq=2 680x1004 dropped (accept>=3 current=2)
dxpopup: SNAPSHOT seq=6 680x1050 fits=1 17,7ms accept>=6
dxpopup: SHOW mapped=0 presented=0 680x1050 seq=6
dxpopup: MOVE 680x1050 (layout unchanged)
dxpopup: SHOW-JOB mapped=1
```

The window is mapped at the *estimated* height (1004) before the page's real
height (1050) arrives, then resized after it is already on screen — a visible
jump, and the resize recreates the image, which blanks the frame.

**Cause.** Two independent holes, both closed in 0.7.15:

1. `popup.js` mapped the window on the first delivered frame instead of the
   first frame at the settled size.
2. The popup window was resized on every menu switch, and a mapped window has
   no pixels above or below the band the new layout covers. The window also
   painted its own (transparent) background on every expose, which erased the
   padded frame.

**Fixed in 0.7.15 / 0.7.16.** The popup is one resident window with one fixed
geometry (340 logical wide, 75% of the screen tall) that is never resized or
unmapped while a menu is open. The document is told the same width, so the card
fills it exactly and the rest of the viewport is transparent; a click below the
card is a click outside it and dismisses. GTK's `draw` is claimed on the window
as well as the drawing area, so nothing repaints over the presented frame, a
window whose background is `None` is no longer filled by `ClearArea`, and a
snapshot with no opaque pixel is dropped and re-asked for instead of presented.

Measured with `XGetImage` root sampling at ~20 Hz across open → switch → switch
→ close: no frame in which the menu region returns to the wallpaper.

The very first open after a session start can still show one ~90 ms blip;
tracked as #10.

---

## 3. Switching menus is close-then-reopen, not seamless

**Symptom.** Tab-to-tab changes in the bar close the old menu and open the new
one; the cheaper in-place path is not used.

**Evidence.** The in-place path logs forever:

```
dxpopup: SNAPSHOT seq=N 680x1050 dropped (accept>=4294967295 current=N)
```

**Cause.** `dx_set_document` / `dx_accept_seq` keeps a stale accept counter.
The first snapshot of a fresh popup always carries `accept=0xffffffff`, and
after an in-place update the counter is never lowered to the sequence the
client is actually going to draw, so every snapshot is discarded and only the
resize survives.

**Fixed in 0.7.15 for the visible behaviour.** Switching no longer closes and
reopens: `host.place` updates the resident document and re-sends the unchanged
geometry, so the window is never unmapped and never resized. The accept
counter itself still starts at `0xffffffff`; it is harmless now because the
first snapshot is accepted, but it should be reset in `dx_set_document`.

---

## 4. Stopping the session takes 90 seconds

**Symptom.** `systemctl --user restart dominux` appears to hang; the session
takes a long time to come back.

**Evidence.**

```
dominux.service: State 'final-sigterm' timed out. Killing.
dominux.service: Killing process 830859 (gnome-keyring-d) with signal SIGKILL.
dominux.service: Failed with result 'timeout'.
dominux.service: Consumed 11min 49s CPU, 3.6G memory peak.
```

**Cause.** dominux spawns `gnome-keyring-daemon` and the dbus daemon into its
own cgroup; `gnome-keyring-daemon --daemonize` reparents to init, so it is never
in the tracked child set, ignores SIGTERM when the X server goes away, and
systemd waits out `TimeoutStopSec` before killing the whole tree.

**Fix.** Signal the children on shutdown and exit before the timeout, so a
restart costs seconds.

**Fixed in 0.7.17.** Two holes closed. `supervise` now escalates: it sends
SIGTERM, waits a one-second grace, then SIGKILLs every tracked child that is
still alive. It also sweeps the unit's cgroup at teardown, because
`gnome-keyring-daemon --daemonize` reparents to init and is no longer a tracked
child even though it stays in the cgroup; the sweep only runs when
`INVOCATION_ID` is set and the cgroup is the `dominux.service` unit, so a
terminal session or a service that merely spawned dominux is never touched.
`TimeoutStopSec=10` in the unit is the backstop.

Measured teardown against a child that ignores SIGTERM: the session exits in
about one second and the child's status is `SIGKILL`, instead of waiting out the
90 s systemd timeout.

---

## 5. Single ticks taking 250 ms

**Symptom.** The bar stutters, menus feel slow to appear, input lags under
load.

**Evidence.** `dominux.log`:

```
WARN loop: slow tick {"ms":277,...,"timings":[...,["flush.client",258],...]}
```

**Cause.** A single client's unsent output is drained in one tick. A full-screen
`GetImage` reply is ~20 MB and the loop copies and sends it 64 KiB at a time
(`write_bytes` + `send` per slice), which measured 253 ms in `flush.client` for
the tick that carried it.

**Fix.** Find the client and the operation; nothing should block the loop.

**Fixed in 0.7.17.** Verified live on `:1` without restarting the session: one
`GetImage` of the 2880×1800 root window is a 20,736,032-byte reply, and the tick
that flushed it logged `flush.client` at 253 ms — the same shape as the backlog
evidence. The reply was copied and sent 64 KiB at a time in a single tick.

`flush_client` now caps each client at 1 MiB or 3 ms per tick and keeps the
remainder for the next POLLOUT, so one screenshot client can no longer occupy the
loop; the reply still drains completely across ticks and the existing stall
policy still reaps a client that never reads. A pending remainder is also sent
directly instead of being re-concatenated every tick.

---

## 6. Cursor leaves a two-segment line behind in terminals

**Symptom.** In a byobu/xterm window the cursor leaves a cursor-coloured
two-segment trail to its new position.

**Cause.** `cursor_boxes` erased the sprite with a rectangle derived from the
*current* `state.cursor` hotspot and size, and it only reacted to pointer
motion. Entering a terminal swaps the pointer from the arrow to the text
I-beam, which has a different hotspot and size, so the erase rectangle for the
old position was shifted and the previous sprite was never fully repainted. The
same hole opened whenever the pointer switched to the DRM cursor plane (the old
box was dropped outright) or a client changed the cursor without moving it.

**Fixed in 0.7.17.** `damage-frame.js` records `backend.cursorBox`, the box the
compositor actually painted, and always emits that box for repaint. A move, a
shape/hotspot change, a hide and a switch to the hardware plane all erase
exactly what was drawn; the box uses the cursor image's dimensions, matching
`draw_cursor`. `tests/cursor-trail.test.js` composes a terminal-sized window,
walks the sprite across it and asserts that only the final cell carries cursor
ink, that a shape change repaints the sprite it replaced, and that switching to
the hardware plane erases the software sprite once.

---

## 7. Chromium cannot display pages

**Symptom.** Chrome renders its window frame but no page content; navigation
times out. Firefox works.

**Evidence.** `xtrace -n -- chromium ... about:blank` on `:1` shows ANGLE
refusing every EGL display:

```
Display.cpp:1505 (initialize): ANGLE Display::initialize error 12289:
  Cannot create an OpenGL ES platform on GLX without the
  GLX_EXT_create_context_es_profile extension.
  Could not create the initialization pbuffer.
Exiting GPU process due to errors during initialization
```

The same trace shows `glXCreatePbuffer` followed by
`GetGeometry drawable=<pbuffer>` returning `BadDrawable`.

**Cause.** The GLX extension string omitted
`GLX_EXT_create_context_es_profile`/`GLX_EXT_create_context_es2_profile`, so
ANGLE never initialises. `CreatePbuffer` and `CreateWindow` also read the
request without its leading `screen` word (the parser consumed the fbconfig as
the screen, so the attribute count was garbage), and a pbuffer was kept only in
the GLX map, never as an X drawable, so `GetGeometry` failed. `CreateNewContext`
read one word past its request for the same reason.

**Fixed in 0.7.17.** `ext/glx.js` advertises both ES profile extensions, parses the
`screen` word in `CreatePbuffer`/`CreateWindow`, registers pbuffers and GLX
windows as drawable resources with their requested size (a freed pbuffer is
freed with `DestroyPbuffer`/`DestroyWindow`), and fixes `CreateNewContext`'s
layout. Verified with an Xlib GLX probe: ES profile advertised, a 64×32 pbuffer
is created, `XGetGeometry` returns `64x32`, and destroy leaves zero X errors.
Chromium launched against a fresh headless instance no longer logs the ANGLE
initialisation failures or loses its GPU process.

The headless test instance still shows striped pixels for Chromium's
DRI3-presented dma-buf while `--disable-gpu` renders the page correctly; that is
the import/present path in `src/server/present.js` and the backend, outside the
extension handlers. It should be re-checked on the real `:1` DRM session.

---

## 8. Core-font X clients warn about fontsets

**Symptom.**

```
Warning: Missing charsets in String to FontSet conversion
Warning: Unable to load any usable fontset
```

`xmessage` only works with `-fn fixed`.

**Cause.** The server advertised four bare aliases (`6x13`, `9x15`, `cursor`,
`fixed`) with no registry/encoding, `ListFontsWithInfo` returned an immediate
zero-name terminator, and `QueryFont` carried no font properties. Xlib's
fontset loader therefore found no usable charset.

**Fixed in 0.7.17.** `core/fonts.js` now builds a real table of XLFD fonts for `fixed`,
`6x13`, `9x15` and `cursor` with `iso8859-1`, the other ISO8859/KOI8/JISX/GB/
KSC charsets and `iso10646-1`, each carrying its `CHARSET_REGISTRY`,
`CHARSET_ENCODING`, `FONT`, family and size properties. `ListFonts`,
`ListFontsWithInfo` (one `XFontStruct` reply per font plus a zero-name
terminator) and `OpenFont`/`QueryFont` all agree, and `QueryTextExtents` counts
CHAR2B pairs (including the odd-length pad) instead of bytes. Aliases resolve to
the canonical XLFD so Xlib can parse the charset from the `FONT` property.

Verified on a fresh headless `:2` instance (the live `:1` service was left
alone): `xmessage hello`, `xmessage -fn fixed hello`, `xmessage -fn 9x15 hello`
and a UTF-8 message all run without either warning, and an Xlib probe reports
`XCreateFontSet(...) -> OK missing=0` for `fixed` and the `-misc-fixed-*`
patterns. `xlsfonts` lists the XLFD names.

---

## 9. Energy/BT gauges sit right of the menu items

**Symptom.** In the bar the gauges should precede (to the left of) their
semantic nerd-font icon, with the icon faded into the gauge background and a
tooltip.

**Cause.** Layout order in `src/bar/model.js` / `src/bar/paint.js`.

**Fixed in 0.7.17.** `bar_layout` had already moved the provider slots to `right_limit`
and the gauge band to `providers_left - pad`; a fresh screenshot of 0.7.16 on
`host1` shows `clock | C/M | N/B | T | net 75 | bt | battery 100`, so the arcs are
left of the tabs. The layout is now explicit: `gauge_left` and `gauge_slots`
(each with its semantic `title`) are returned, `gauge_hit` maps a pointer to one
ring, and `gauge_center` feeds both the arc shader and the watermark glyphs so
they cannot drift. `create_bar` exposes `hover(x, y)`; the active gauge draws its
title in an overlay pill (a new post-glyph rect/glyph pass in the compute
shader), and a click on a gauge selects it the same way. The faded Nerd Font
glyph stays centred on its arc. `tests/gauge-layout.test.js` asserts
`gauge_right <= leftmost provider x` and every centre inside the band.

The bar now selects `PointerMotion` and `LeaveWindow`, `wire.js` decodes the
pointer events, and `src/bar/main.js` calls `bar.hover(x, y)` on every motion
(and clears it on leave), so the tooltip follows the pointer.

---

## Not a defect

`zenity` never shows a window on this box, but that is GTK4 waiting on
`org.freedesktop.portal.desktop` properties (the portal backend reports
`org.freedesktop.ScreenSaver` has no owner), not an X server bug. GTK3 windows
map normally.

---

## 10. One-composite blip on the first open of a session

**Symptom.** Sampling the popup rectangle at ~20 Hz with `XGetImage` shows
`appear → wallpaper → appear` inside ~100 ms the first time a menu is opened
after the session starts.

**Evidence.** `xgetimage-loop.py` over a single open:

```
3.043 APPEAR
3.119 GONE      (76 ms)
3.328 APPEAR
```

The window is mapped and correctly placed throughout (`XGetWindowAttributes`
reports `map_state = IsViewable`, geometry stable), so one composited frame is
produced from an image that has no content yet.

**Cause.** Each announced frame is uploaded into a two-texture ring in
`src/x11p/frames.js` and the ring alternates slots per present. GTK also
double-buffers the popup through a client-side pixmap and flushes that pixmap
with a window-sized `CopyArea` on the first expose after the window maps. The
draw handler is claimed, so the buffered pixmap is empty and the flush copied
transparency over the just-presented menu. The previous code re-presented after
mapping, which restored the frame and is why only the first open (the one
without an earlier frame) looked like a blip.

**Fixed in 0.7.18.** The popup window and its drawing area disable GTK's
client-side double buffering (`gtk_widget_set_double_buffered(FALSE)`), and the
window's background pattern is cleared after realize, on map and on every draw,
so GTK never flushes an empty pixmap over the presented pixels. The re-present
after `show` is gone with it. Measured with `XGetImage` root sampling at ~20 Hz
over the first open of a fresh session and over open → switch → switch → close:
one `APPEAR`, no frame returning to the wallpaper.

An earlier attempt captured a full frame for every announce
(`dx_frame_capture(1)`) on the theory that a changed-row band left ring slots
empty. It does not cause the blip, but it is kept: a full frame makes any ring
slot a valid image.

---

## 11. `ShmGetImage` only ever returns the first frame

**Symptom.** `ffmpeg -f x11grab` (xcbgrab) records a static image: every frame
of a capture is identical, while `scrot`/`XGetImage` see the live screen. Disk
recorders and anything reading pixels through MIT-SHM are affected.

**Cause.** `ShmGetImage` read the scanout image directly (`drawable_image` +
`renderer.readback`) inside the request, and therefore returned whatever the
last *composition* had left there. Core `GetImage` does not: its reply is
deferred to the tick's readback flush, and `present_kms` sees the pending
readback and calls `compose_for_readback`, which syncs a direct-scanned surface
and composes the scene first. A capture client therefore saw the last composed
frame — and while a client owned the primary plane through direct scanout, a
frame that never changed — while `scrot`/`XGetImage` saw the live screen.

**Fixed in 0.7.17.** `ext/mitshm.js` now queues the read through the same
`queue_readback` pipeline core uses and passes a sink that encodes the pixels
(ZPIXMAP masking / XYBITMAP packing) into the caller's segment and then sends
the reply; the mapping reference is held until the flush settles it.
`render_ops.js` honours `entry.sink`/`entry.done` in `flush_readbacks`.
`tests/mitshm.test.js` asserts the ZPIXMAP reply header (depth, visual, empty
wire payload), the plane mask, the XYBITMAP 32-bit row stride, and that a
`ShmGetImage` of the root returns the composed window rather than the stale
scanout.

---

## Findings from the 0.8 bar/launcher round

Observed locally on Xorg `:0` (3840×2130 across two outputs, 96 dpi) while
validating the new bar, which is a useful second server for the client-side
paths. None of these are regressions from 0.8 except where noted.

### A. The bar renders for the root width, i3 sizes it to one output

**Symptom.** On a multi-output i3 layout the bar window is resized to the
primary output's dock width (1920 or 1680) while the shader target stays at the
root width (3840); everything right of the first output — the applet strip — is
outside the window.

**Evidence.** `xwininfo -root -tree` reports `dominux bar 1680x24+0+0` inside a
`bottom dockarea HDMI-A-1` after the bar asked for `--width 3840`; the applet
glyphs are drawn at x≈3785 in the dump.

**Fix.** One bar per output (RANDR output geometry, not the root), or clamp the
surface to the dock width the WM assigns. The user's single-output `host1` is not
affected.

### B. A cold WebKit popup blocks the bar's event loop on Xorg

**Symptom.** The first menu or toast after a bar start freezes the frame loop
for 10–30 s (sometimes indefinitely); `jsrex: main loop stalled …` repeats
while the popup window exists but no frame presents.

**Evidence.** `dominux timing: open +4.5ms` then no `frame`/`present` line; the
watchdog repeats every 5 s. A later open of the same menu is instant.

**Cause.** Suspected: the popup's second `navigator.gpu` device exports its
first dma-buf on a driver where the export/wait does not complete, so the frame
pipe never reaches `present`. The bar's own presenter (same code, first device)
is fine. Not reproduced on `host1` yet — verify there before treating it as a
regression.

### C. `collection-run` has no UI route

`src/launcher/exec.js` resolves `collection-run` through an `options.browse`
callback that the launcher never passes; the UI browses a collection on Enter
instead. Either drop the verb or wire the callback so the action pane works.

### D. The first popup open is still cold

`host.warm_first()` prefetches a document but the first *show* still pays
WebKit's initialisation. On Xorg that is seconds; on the target it was one
frame. If it reappears on `host1`, warm a real `open`+`close` at bar start.

### E. Launcher row order for media

The media catalog and the files walk now agree on `media:<path>` ids, but the
merge order still decides which source record wins. A video is listed once
(confirmed with `--print video`); keywords from the media walk (`music`,
`pictures`) are carried in the files record too.
