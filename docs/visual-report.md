# dominux visual report — Matrix desktop run

Date: 2026-10-30. Server: `target/release/jsrex run src/main.js` (JS modules
loaded live from `src/`), nested backend on `:81`, host `:0`. Clients:
`localhost/dominux-apps:latest` (Debian sid, i3 4.23, GTK3, chromium,
firefox-esr, xterm, xeyes). Screenshots were taken with
`scripts/xwdump.py` (GetImage, ZPixmap) and converted to PNG.

The demo is `scripts/matrix-demo.sh`. It boots the server on a free display
(starting at `:81`), starts i3 with `rootfs/apps/matrix-i3.conf`, generates the
rain/grid wallpaper PPM, launches the cast, captures the tour, and removes only
its own server/lock/socket on exit. Theme files:
`rootfs/apps/matrix-i3.conf` and `rootfs/apps/matrix-i3status.conf`.

Because the shipped terminals are unusable (bugs 1–3 below), the script's
terminal is a small GTK+PTY client generated into `/tmp/vq-matrix-demo-N/`
(`terminal.py`). It is a real pty running `bash`, not a mock. The script also
sets `GDK_CORE_DEVICE_EVENTS=1` because XI2 key delivery is broken (bug 4).

## Screenshots

| File | What it shows |
| --- | --- |
| `01-desktop.png` | Desktop at rest: i3 green titlebars, bar, Matrix rain in the terminal, Matrix page in Chromium. This is the closest to a plausible desktop. |
| `02-pointer-before.png` | Pointer at (8,8) before the motion test. |
| `03-pointer-after.png` | Pointer moved to (250,400). No cursor is visible on the black terminal (bug 9); over a white client the same cursor is a filled black square. |
| `04-terminal-typing.png` | After clicking the terminal and typing `echo wake up, neo` + Return: the command and its output are visible at the bottom. Requires bug-4 workaround. |
| `05-browser-page.png` | Chromium tiled and rendering the Matrix page (after `--test-type` removed the flag infobar). |
| `06-workspace-2.png` | i3 workspace 2 with the terminal moved there; bar shows workspace 2 active and the terminal repainted correctly. |
| `07-browser-resized.png` | The same Chromium window after floating + `resize set 820 620`: green titlebar, **entire client area black**. Evidence for bug 5. |
| `09-window-opened.png` | `xeyes` mapped on workspace 1: white window, no eyes drawn (blank client), floating black Chromium in front. |
| `10-window-closed.png` | **Byte-identical to `09`** (`md5 4404997f9df6be1cceba63b74c24eff7`) after `podman rm -f` of the xeyes container. The closed window is still on screen and still in the i3 layout. Evidence for bug 6. |

Repro for the whole tour:

```sh
cd /home/anx/Code/jsrex/projects/dominux
sh scripts/matrix-demo.sh            # :81, 10 screenshots, cleans up
# artefacts (server log, PPMs, wallpaper, page, terminal): /tmp/vq-matrix-demo-81
```

## Blocks a human using this as a desktop

### 1. Terminator dies on RENDER `CreateConicalGradient` (minor 30)

What I saw: `terminator` maps a 10x10 placeholder, then aborts before drawing a
usable window. GTK prints an X error and the server logs a BadRequest. Tried the
default, `GTK_THEME=HighContrast` and `GTK_THEME=Adwaita:dark`; all three die at
the same request.

Repro:

```sh
DISPLAY=:0 setsid ../../target/release/jsrex run src/main.js -- :81 -noauth -nested &
podman run --rm --network none --ipc=host \
  -v /tmp/.X11-unix:/tmp/.X11-unix -e DISPLAY=:81 \
  localhost/dominux-apps:latest terminator
```

Client log:

```
Gdk-WARNING **: The program 'terminator' received an X Window System error.
The error was 'BadRequest (invalid request code or no such operation)'.
(Details: serial 273 error_code 1 request_code 133 (RENDER) minor_code 30)
```

Server log: `ERR c=4 op=133 d=30 seq=273 code=1 value=0`. RENDER minor 30 is
`CreateConicalGradient`. Suspect: the RENDER dispatch/`CreateConicalGradient`
implementation in `src/ext/render*.js` (the gradient code currently handles
linear gradients; conical is not accepted).

### 2. xterm core fonts die on `ImageText8`; Xft xterm stacks every string

Core-font `xterm` maps, then aborts the first time it draws text:

```
xterm: X Error of failed request: BadRequest
  Major opcode of failed request: 76 (X_ImageText8)
```

Repro: `xterm -T t -e sh -c 'echo hi; sleep 60'` in the same container.

`sleep -fa 'DejaVu Sans Mono' -fs 11` does not crash, but every string is
compressed into a ~10 px wide vertical column. Example: typing `WAKE UP NEO`
produced overlapping glyph blobs at x=0..60 instead of a readable line; each
rain line is a vertical smear at the left edge. The bar (cairo/Pango) and
Chromium text render correctly, so this is specific to clients that rely on the
glyph-set advance. Suspect: `src/ext/render-glyphs.js`
`composite_glyphs()` / `src/server/pictures.js` `read_glyphs()` — the
`xOff`/`yOff` advance from `AddGlyphs` is not advancing the pen (or is parsed as
zero for xterm's glyph set). cairo positions glyphs with per-element dx/dy, so
it is unaffected.

Consequence: the image has no working terminal. `matrix-demo.sh` uses a GTK/PTY
terminal instead. That is a workaround, not a fix.

### 3. Keyboard input to GTK / XI2 clients is not delivered

What I saw: with the GTK terminal focused (`xdotool getwindowfocus` returns
`matrix-term`), `xdotool type` produced no key-press events in the client and no
echo in the pty. Instrumenting `on_key` to append a marker to the TextView
produced nothing. With `GDK_CORE_DEVICE_EVENTS=1` the same client immediately
received `e c h o ...` and executed `echo hello matrix` (output `hello matrix`).
Core key events do work (the same XTEST typing appeared in Xft xterm), so the
break is in XI2 event delivery/delivery selection, not in XTEST.

Repro:

```sh
# GTK client with and without GDK_CORE_DEVICE_EVENTS=1
podman run -d ... -e GDK_CORE_DEVICE_EVENTS=1 localhost/dominux-apps:latest \
  python3 /theme/terminal.py matrix-term
podman exec vq-i3-81 xdotool windowfocus <id>; podman exec vq-i3-81 xdotool type 'echo hello'
```

Evidence: without the env var there is no `[KEY:...]` marker and no command
output; with it the client receives every key and the pty echoes. Suspect:
XInput2 `XI_KeyPress` delivery (or the client's XI2 selection) in
`src/ext/xinput.js` / event routing. The demo sets the env var to make typing
demonstrable; a real desktop cannot require that.

### 4. Chromium goes black after a workspace move or a floating resize

What I saw: Chromium renders the Matrix page at rest (`05`), but after
`move container to workspace 2` it is black on workspace 2, and after
`floating enable` + `resize set 820 620` the whole client area is black while
the green i3 titlebar and border remain (`07`). The GTK terminal survives both
operations, so this is client/repaint-specific.

Measured between `05-browser-page` and `07-browser-resized`: **438,821 pixels
changed** (bounding box `(18,1)-(1248,768)`), and `07` contains **535,407
near-black pixels** (~52% of the 1280x800 scanout). The page's white chrome,
green heading and body text are all gone.

Repro:

```sh
podman exec vq-i3-81 i3-msg '[title="Wake up, Neo.*"] focus'
podman exec vq-i3-81 i3-msg 'floating enable'
podman exec vq-i3-81 i3-msg 'resize set 820 620'
sleep 1; python3 scripts/xwdump.py --socket /tmp/.X11-unix/X81 --out /tmp/r.ppm
```

Suspect: no `Expose`/`ConfigureNotify` repaint path (or the compositor does not
re-damage the client after a configure/unmap). The same class of bug leaves
`xeyes` blank on first map (`09`: 350,700 white pixels, no eyes).

### 5. Closing a client leaves its window on screen and in the layout

What I saw: after `podman rm -f vq-xeyes-81`, `09-window-opened.png` and
`10-window-closed.png` are byte-identical. The white `xeyes` window and its
titlebar remain and i3 keeps the space allocated. The same happened when
terminator and xterm crashed: 10x10 placeholders and full-size frames stayed in
`xwininfo -root -tree` and i3 tiled the remaining windows into a 213 px column
instead of using the free space.

Repro: open any client, kill its container, take two GetImage frames. The frames
are identical except for unrelated animation; `md5sum` of the two PNGs is equal
here. Suspect: client teardown / `close_client` + `destroy_subtree` does not
destroy windows (or does not emit the damage that removes them) in
`src/server/loop.js` / `src/server/resources.js`.

### 6. Window borders are missing on three sides

With `default_border normal`, i3 draws a focused titlebar and a 2 px border. In
`06-workspace-2.png` the frame is `x=32..1248`, `y=32..768`:

| Edge | Green pixels |
| --- | --- |
| top (titlebar) `y=32` | 1216 / 1216 |
| right `x=1247` | 734 / 736 |
| left `x=32` | 22 / 736 (titlebar row only) |
| bottom `y=767` | 0 / 1216 |

So only the right edge is painted; left and bottom are black, and with
`default_border pixel 2` (the first run) no border was visible at all. Suspect:
`XSetWindowBorder` / border painting or the `ConfigureWindow` border width in
`src/server/core/windows.js`; the server only seems to paint the trailing edge.

### 7. Bar strut is not honoured: the bar covers the top 24 px of every tiled window

With the bar at `y=0..24`, i3's tree still reports the top dockarea as
`1280x0+0+0` and tiled windows at `y=0`; the top of Chromium's tab strip was
clipped under the bar in the first run. As a workaround the demo applies
`gaps outer all set 32` so windows start below the bar; this is visible as the
dark-green 32 px margin. Suspect: `_NET_WM_STRUT`/`_NET_WM_STRUT_PARTIAL`
handling or dock-window geometry in `src/server/core/windows.js` /
`src/server/properties.js`.

### 8. QueryPointer reply is malformed; xdotool cannot query or see windows

What I saw: `xdotool getmouselocation`, `mousemove` and `click` print
`XQueryPointer failed (code=1)`. `xdotool search --onlyvisible --name X`
returns nothing even when `search --name X` returns the mapped window, so the
demo originally waited 20–30 s per app and declared "did not map" for windows
that were visible on screen.

Raw evidence from `scripts/xprobe.py … query-pointer`: the reply has `root = 1`
(should be `0x100`) and the fields are shifted; the raw head was
`01000100000000000100000000010000...` — root=1, child=0x100, then coordinates.
Server log: `ERR c=8 op=38 d=0 seq=674 code=3 value=1`. Suspect:
`src/server/core/input.js` `query_pointer()`: the reply body starts with an
extra `u8(1).pad(3)` before `root`, shifting every field by four bytes; the
same-screen byte is the reply's `data` byte (currently 0).

Consequence: scripted pointer interaction is unreliable. XTEST motion did move
the pointer (raw reply's window coords changed from `(300,400)` to `(700,300)`),
but click focus could not be verified. This is also why the demo focuses with
`i3-msg` instead of clicking.

## Cosmetic / non-blocking

### 9. Cursor shape: the I-beam is a filled black square

Over a white xterm window the pointer at `(700,300)` was a **solid ~20x20 black
square**, not an I-beam. The default arrow over the root is correct (seen after
`xrefresh`). On the black terminal background the square is invisible, which is
why `03-pointer-after` shows no cursor. Suspect: cursor bitmap/mask for the
text cursor in `src/backend/cursor.js` (or the XFIXES cursor replacement path).
Not fatal for reading, but there is no visible text caret.

### 10. Bar status text is clipped: memory value and clock seconds missing

`i3status -c /theme/matrix-i3status.conf` prints, on one line:

```
3.42 3.20 3.18 | MEM 10.3 GiB | 2026-10-30 17:13:15
```

The i3bar in every screenshot shows only `3.16 |MEM    |2026-10-30` — the
memory value and `HH:MM:SS` are missing. The separator and right alignment are
present, so the block is being allocated less width than the text it draws
(text measurement/draw width mismatch in i3bar's Pango/cairo path). Cosmetic,
but the bar is not trustworthy.

### 11. Wallpaper PPM cannot be set; only a solid colour works

The script generates `wallpaper.ppm` (green rain + 40 px grid, 1280x800). `feh`
fails before painting:

```
X Error of failed request: BadShmSeg
  Major opcode of failed request: 138 (MIT-SHM)
  Minor opcode of failed request: 3 (X_ShmPutImage)
```

Server log: `ERR c=5 op=138 d=3 seq=20 code=163 value=12582915` (BadSeg).
ImageMagick `display -window root wallpaper.ppm` also fails
(`unable to create X image ... Resource temporarily unavailable`). The fallback
`xsetroot -solid '#001500'` works, so the margin is flat dark green (98,304
pixels in `01-desktop`, `#001500`) rather than rain. Suspect: MIT-SHM
`ShmPutImage` segment handling (same family as the VLC finding in
`docs/apps.md`).

### 12. Chromium chrome is light-themed

The browser UI is white/blue and clashes with the Matrix palette. `--test-type`
removed the "unsupported flag --no-sandbox" infobar, but the window still shows
"Sign in to Chrome". Chromium forces its own theme (it is not a GTK theme
consumer here); cosmetic only.

## What could not be tested, and why

- **`cmatrix` / `vkgears` are not in the image.** The cast uses a `date` loop
  writing Matrix-flavoured lines into the pty, which is what the task allows.
- **Terminator itself could not be exercised:** it aborts on RENDER minor 30
  before a usable window exists (bug 1).
- **QMP is unavailable for the nested backend**, as the brief states. The
  nested window on host `:0` could be driven with host xdotool, but the nested
  server's own XTEST path was used instead. `QueryPointer` is broken, so mouse
  clicks/focus could not be verified; keyboard (core) and pointer motion (XTEST)
  were verified.
- **Mouse click delivery is unverified.** `xdotool click` fails at
  `XQueryPointer`; the demo focuses with `i3-msg` instead. This means the
  "click a window" step is documented but its effect could not be confirmed.
- **The wallpaper image itself was never displayed.** Only the solid fallback
  is visible, due to bug 11.
- **VLC, Firefox and the VM/DRM path were not part of this run** (previous work
  in `docs/apps.md` covers them; VLC is blocked by the MIT-SHM `pixmap-format`
  issue).
- **No `src/**` file was modified.** All findings are left for the fixing agent.

## Workarounds baked into `scripts/matrix-demo.sh`

- GTK/PTY terminal instead of terminator/xterm (bugs 1–2).
- `GDK_CORE_DEVICE_EVENTS=1` so the terminal receives keys (bug 3).
- `gaps outer all set 32` so tiled windows start below the bar (bug 7).
- `i3-msg` focus instead of xdotool click (bug 8).
- Solid `#001500` root because the PPM cannot be set (bug 11).
- `--test-type` on Chromium to hide the `--no-sandbox` infobar.

These are demo-level mitigations; none of them is a server fix.
