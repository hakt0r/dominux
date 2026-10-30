# Real applications on dominux

This is the state of the browser/VLC bring-up on the nested server. Everything
below was driven against `:74`/`:75` on the host, with the X server running from
the jsrex tree and the clients coming from `localhost/dominux-apps:latest`
(Debian sid, i3, terminator, chromium, firefox-esr, vlc, lavapipe).

## Harness

```sh
export LD_LIBRARY_PATH=$PWD/native
DISPLAY=:0 DOMINUX_DUMP_FRAME=/tmp/f.ppm DOMINUX_DUMP_EVERY=3 \
  setsid nohup ../../target/release/jsrex run src/main.js -- :75 -noauth -nested \
  >/tmp/server.log 2>&1 &

podman run --rm --ipc=host \
  -v /tmp/.X11-unix:/tmp/.X11-unix -e DISPLAY=:75 --network none \
  localhost/dominux-apps:latest <app>
```

`--ipc=host` is required for the podman fast loop, not for the VM. Chromium and
Firefox put their framebuffers in SysV shared memory and ask the server to map
the segment by `shmid`. A container with a private IPC namespace creates that
segment where the host-side server cannot see it, so every `ShmPutImage` becomes
`BadSeg` and the page stays blank. In the VM the clients and the server share
the namespace and no flag is needed.

`DOMINUX_DUMP_FRAME` is a PPM snapshot of the composed scanout. All pixel
counts below come from those files (Pillow on the host).

## Chromium

```sh
chromium --no-sandbox --disable-gpu-sandbox --disable-dev-shm-usage \
         --user-data-dir=/tmp/cd 'data:text/html,<h1>hi</h1>'
```

**Result: pass.** Window mapped at 1050x780 (`xwininfo -root -tree` shows
`"data:text/html,<h1>hi</h1> - Chromium"`), Chrome UI painted from RENDER
glyphs, and the page shows `hi`. Pixel evidence from the composed frame:
`(255,255,255)` × 739 986 page/UI, `(0,0,0)` × 205 467 (frame outside the window
plus the heading), `(211,227,253)` × 33 320 (tab strip), and no `xcb` abort or
fatal line in the client log.

What Chromium exercises that had to work:

- RENDER `Composite`, `FillRectangles`, `CreatePicture`, `CompositeGlyphs8`,
  `AddGlyphs`, depth-24 pictures and solid fills.
- RANDR `QueryVersion`, `SelectInput`, `GetScreenResourcesCurrent`,
  `GetMonitors`, `GetOutputInfo`, `GetCrtcInfo`, `GetOutputPrimary`.
- XInput 2 `XIQueryVersion`, `XIQueryDevice`, `XISelectEvents`.
- MIT-SHM `Attach` + `PutImage` for the page surface.
- SHAPE on the toplevel, XFIXES cursor, XKB, core atoms/properties.

Fixed for Chromium:

- `RANDR GetMonitors`: each monitor was missing `width_in_millimeters` and
  `height_in_millimeters`, so libxcb read past the declared reply length and
  libX11 aborted with
  `[xcb] Too much data requested from _XRead` /
  `Assertion '!xcb_xlib_too_much_data_requested' failed`.
- `RANDR GetOutputInfo`: scalar fields and the `crtcs`/`modes` lists were in the
  wrong order (`numModes` was being read as the first crtc).
- `RANDR GetScreenInfo`: advertised `nrateEnts = 1` but sent no refresh-rate
  entries, which also produced the `_XRead` abort for `xrandr` and for
  Chromium's display enumeration. It now sends `nrateEnts = 0` and only sizes.
  After the fix `xrandr --listmonitors` prints
  `+*default 1280/339x800/212+0+0`.
- `SetPointerMapping`, `SetModifierMapping` and `GrabKeyboard` now send their
  required replies (previously the toolkit waited forever).
- `AllocColorCells` / `AllocColorPlanes` parsed a non-existent pad byte, threw a
  `RangeError`, and were answered with `BadRequest`; `AllocColorCells` also
  omitted the plane-mask list.
- `MappingNotify` was 31 bytes instead of 32, which desynchronised every client
  that set a modifier mapping. It is now padded to 32.
- Mapping a window now emits `VisibilityNotify`, and `SetInputFocus` emits
  `FocusOut`/`FocusIn` to `FocusChange` selectors.

Still not fatal, but visible in the log:

```
ERROR:ui/gl/angle_platform_impl.cc:34] Display.cpp:1505 (initialize):
  ANGLE Display::initialize error 12289: GLX is not present.
ERROR:components/viz/service/main/viz_main_impl.cc:192]
  Exiting GPU process due to errors during initialization
```

GLX is still deliberately not advertised (`GetVisualConfigs` desynchronises
libX11), so Chromium's GPU process gives up and the software/SHM compositor
takes over. That path is the one that renders.

## Firefox

```sh
firefox-esr --no-remote --new-instance file:///tmp/ff/page.html
```

**Result: pass.** Green page (`(0,128,0)` × 728 982), yellow heading
(`(255,255,0)` × 1 410), full Firefox chrome. Firefox exercises RENDER,
RANDR, XInput 2, SHAPE, XFIXES, MIT-SHM `PutImage`/`GetImage`, `SendEvent`,
`SetSelectionOwner`/`ConvertSelection`, XKB and the clipboard selection.

Notes:

- Data URLs containing spaces/quotes made Firefox show `Problem loading page`;
  a local `file://` page is the reliable fast-loop input.
- Its log contains only GLX/GL fallback and `Gdk` thaw warnings, no fatal line.

## VLC

```sh
vlc --vout=x11 --no-audio --loop /tmp/test.avi   # --intf dummy on the fast loop
```

**Result: blocked by one byte in MIT-SHM, outside this change-set.** VLC's X11
vout checks the MIT-SHM `QueryVersion` reply and only uses `ShmPutImage` when
`pixmap-format` is `ZPixmap (2)`. dominux reports `Bitmap (0)`, so VLC decides
the SHM path is unusable, falls back to a plain `PutImage` of 320×240×4
(> 65 535 words, and it never enables BIG-REQUESTS on this connection), xcb
refuses the request locally, and the window module prints:

```
xcb_window window error: X server failure
xcb vout display error: X server failure
```

Evidence: with the reply byte temporarily changed from `0` to `2`, VLC sends
187 `MIT-SHM PutImage` requests and the composed frame contains the test
pattern (green/cyan/magenta/blue/yellow bars). The change is in
`src/ext/mitshm.js`, `query_version`:

```js
return ctx.reply(1, (w) => w.u16(major).u16(minor).u16(0).u16(0).u8(2).pad(15))
```

That file is owned by another track, so it is left untouched here; the proof was
taken by patching it temporarily and restoring it.

## Test summary

`jsrex test 'projects/dominux/tests/**/*.test.js'`:

- 16 of 17 files pass, **130 tests pass**.
- `tests/core-replies.test.js` (new) covers the mapping/grab replies,
  `AllocColorCells` masks, `VisibilityNotify`/`FocusIn`, and the RANDR monitor,
  screen-info and output-info reply lengths.
- The only remaining failures are three MIT-SHM cases in `tests/mitshm.test.js`
  (`BadSeg` timing), which belong to the MIT-SHM track and are unrelated to the
  core/RANDR/app work above.
