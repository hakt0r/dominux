# BACKLOG — open defects after 0.7.14

Every entry is reproducible on `host1.local` (`DISPLAY=:1`, 2880×1800, scale 2×,
dominux 0.7.14). Symptoms come from the live session; the *Evidence* line is
what was actually observed, the *Cause* line is the working hypothesis until a
fix proves it.

| # | Severity | Area | State |
| --- | --- | --- | --- |
| 1 | critical | rendering | **fixed** (0.7.15) |
| 2 | critical | tray | **fixed** (0.7.15) |
| 3 | high | rendering | open |
| 4 | high | session | open |
| 5 | high | performance | open |
| 6 | medium | rendering | open |
| 7 | medium | session | open |
| 8 | low | fonts | open |
| 9 | low | hover | open |
| 10 | medium | tray | open, cosmetic |
| 11 | medium | capture | open |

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
own cgroup; neither exits on SIGTERM when the X server goes away, so systemd
waits out `TimeoutStopSec` before killing the whole tree.

**Fix.** Signal the children on shutdown and exit before the timeout, so a
restart costs seconds.

---

## 5. Single ticks taking 250 ms

**Symptom.** The bar stutters, menus feel slow to appear, input lags under
load.

**Evidence.** `dominux.log`:

```
WARN loop: slow tick {"ms":277,...,"timings":[...,["flush.client",258],...]}
```

**Cause.** One client's flush occupies a quarter of a second inside the tick.
Candidate is the 944×1736 GTK window that repaints a full damage rect by
compositing into the scanout. Not yet attributed.

**Fix.** Find the client and the operation; nothing should block the loop.

---

## 6. Cursor leaves a two-segment line behind in terminals

**Symptom.** In a byobu/xterm window the cursor leaves a cursor-coloured
two-segment trail to its new position.

**Cause.** Suspected damage scissor: the rectangle that restores the old cursor
cell and the rectangle that paints the new one are both off by the cursor
hotspot, so the diagonal between them is never repainted.

**Fix.** Instrument the cursor/terminal damage rectangles and make the old and
new cursor boxes exact.

---

## 7. Chromium cannot display pages

**Symptom.** Chrome renders its window frame but no page content; navigation
times out. Firefox works.

**Cause.** Unknown. Chromium uses DRI3/EGL for the compositor and its own
raster path for content; either the EGL/GLX advertisement is unusable or a
request is left unanswered. Not yet traced.

**Fix.** Trace a Chromium launch with `xtrace` and check GLX/EGL and DRI3
replies against what the client asks for.

---

## 8. Core-font X clients warn about fontsets

**Symptom.**

```
Warning: Missing charsets in String to FontSet conversion
Warning: Unable to load any usable fontset
```

`xmessage` only works with `-fn fixed`.

**Cause.** The server advertises four fonts (`6x13`, `9x15`, `cursor`, `fixed`)
but no charset metadata, so Xlib's fontset loader finds nothing usable.

**Fix.** Serve a `FONT`/`FONTSET`-friendly property list, or at least respond to
`ListFontsWithInfo` with enough detail for Xlib to build a fontset.

---

## 9. Energy/BT gauges sit right of the menu items

**Symptom.** In the bar the gauges should precede (to the left of) their
semantic nerd-font icon, with the icon faded into the gauge background and a
tooltip.

**Cause.** Layout order in `src/bar/model.js` / `src/bar/paint.js`.

**Fix.** Reorder the item draws and add the faded watermark glyph.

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

**Cause.** Unknown. The size gate, the expose repaint and the resize have all
been eliminated; what remains is the first frame WebKit hands over after
`load-finished`.

**Fix.** Gate the first present on two consecutive snapshots that differ, or on
`dx_load_done` plus one painted frame.

---

## 11. `ShmGetImage` only ever returns the first frame

**Symptom.** `ffmpeg -f x11grab` (xcbgrab) records a static image: every frame
of a capture is identical, while `scrot`/`XGetImage` see the live screen. Disk
recorders and anything reading pixels through MIT-SHM are affected.

**Cause.** Suspected: the async `ShmGetImage` write path in
`ext/mitshm.js` (`schedule_get` → `writeMemory` into the caller's segment)
lands in a mapping the client does not observe after the first request.

**Fix.** Trace one capture client and diff the mapped segment against the
server-side buffer.
