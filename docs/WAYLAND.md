# Wayland on dominux

dominux is an X11 server. `waylandX` is the mirror image of XWayland: a Wayland
socket served **by** dominux, where every Wayland surface becomes a real
dominux window. X clients keep talking X11; Wayland clients (GTK4, Qt6, foot,
weston demos, Firefox with `MOZ_ENABLE_WAYLAND=1`) talk Wayland to the same
server and land in the same window manager next to the X windows.

```
wl client ──wayland──▶ libdominux-wl.so ◀──poll──▶ src/wayland/*.js ──▶ X windows
X client  ──x11──────▶ src/server/*                                      ▲
                          i3, rofi, xterm ───────────────────────────────┘
```

## Why callbacks

A Wayland host is callback-shaped: `wl_listener`s fire from inside
`wl_event_loop_dispatch`. dominux gets the same shape from `rt:ffi`
callbacks — C calls a trampoline, the argument record is queued, and the JS
handler runs when the engine drains the queue (immediately after the
`dxwl_dispatch()` call that produced it). Nothing has to be polled by hand and
no structs are decoded in JS.

```c
typedef void (*dxwl_event_cb)(void *user, const dxwl_event *event);
int dxwl_subscribe(dxwl_event_cb cb, void *user);
```

```js
const host = await dlopen('libdominux-wl.so.1')
const sink = await host.callback('void(ptr,ptr)', (_user, event) => on_event(event))
await host.call('dxwl_subscribe', sink, null)
```

## Layout

| file | role |
| --- | --- |
| `native/wayland.h` | the ABI contract (the interface both sides code against) |
| `native/wayland/*.c` | the host split by concern (`core`, `start`, `interfaces`, `surface`, `shm`, `buffers`, `dmabuf`, `syncobj`, `seat`, `input`, `input_extra`, `constraints`, `data`, `xdg`, `toplevel`, `subsurface`, `output`, `xdg_output`, `presentation`, `text_input`, `input_method`, `input_panel`, `activation`, `icon`, `idle`, `commands`) |
| `native/protocol/` | upstream XML (`xdg-shell`, `viewporter`, `linux-dmabuf`, `xdg-decoration`, `fractional-scale`) plus committed `wayland-scanner` output |
| `native/vendor/{wayland,libffi}/` | vendored static `libwayland-server` 1.26.0 and `libffi` 3.4.6 (rung c, hidden visibility) |
| `src/backend/wlhost.js` | lazy `libdominux-wl.so.1` adapter: symbol table, event sink/queue, optional-symbol tolerance |
| `src/wayland/host.js` · `index.js` | host handle, commands, event batch queue and JS bridges |
| `src/wayland/surface.js` · `window.js` · `xdg.js` · `roles.js` | surface ↔ X window mapping, configure, commit, roles |
| `src/wayland/frames.js` · `presentation.js` | `wl_surface.frame` and presentation feedback on the vblank clock |
| `src/wayland/seat.js` · `touch.js` · `gestures.js` · `cursor.js` · `text_input.js` | keyboard/pointer/touch focus, gestures, cursor shapes, text-input/IME |
| `src/wayland/data.js` · `xfer.js` · `dnd*.js` · `xdnd.js` · `mimes.js` | clipboard + primary selection, chunked supplies and XDND drag bridge |
| `src/wayland/capture.js` · `layer.js` · `outputs.js` · `idle.js` · `activation.js` · `icon.js` · `constraints.js` · `dmabuf.js` | capture/screencopy, layer-shell, wl_output, idle, activation, icons, pointer constraints, dmabuf/syncobj |

`libdominux-wl.so.1` is loaded on demand by `src/backend/wlhost.js` and is not
linked into `libdominux.so.1`: a host without it still runs X11, and the
vendored static runtime leaves `libc.so.6` as its only `NEEDED` entry.

## Milestones

1. **Socket and surfaces — done (0.2.5).** `wl_display`, `wl_compositor`, `wl_shm`,
   `xdg_wm_base`, `wl_seat`, `wl_output`. An `xdg_toplevel` becomes an X window,
   `wl_shm` commits are copied into its drawable, `wl_buffer.release` fires after
   the copy, `xdg_surface.configure` follows the X window size, and frame
   callbacks complete on present. Verified with a libwayland client: the window
   appeared in the X tree as `"waylandX hello"` and its `0xFF3366CC` buffer
   showed up at the right pixels.
2. **Input — done (0.2.5).** `wl_keyboard` with a real XKB keymap generated from
   the server's own keymap, `wl_pointer` with enter/motion/button/axis, focus
   following the X focus and the pointer. Verified with `xte`: evdev keycodes,
   `dep=1` while Shift is down, button 272, axis -120 for wheel up.
3. **dmabuf, popups, subsurfaces, decoration — done (0.3.0).**
   `zwp_linux_dmabuf_v1` (linear, plane 0) imported through the DRI3 path with a
   shm fallback, `wl_subcompositor` painted into the parent with ancestor
   clipping, real `xdg_popup` as an override-redirect child of the root,
   `zxdg_decoration_manager_v1` answering server-side (i3 draws the frame), and
   `wp_viewporter` + `wp_fractional_scale_v1` from `dxwl_surface_scale`.
4. **Data — done (0.4.0).** `wl_data_device_manager` v3 plus
   `zwp_primary_selection_v1` / `gtk_primary_selection` both ways: a Wayland
   clipboard or primary selection becomes the X `CLIPBOARD` / `PRIMARY` owner
   (with INCR), X owners become Wayland data/primary sources, and full mime
   lists stream across 255-byte event tails without truncation. Reads and
   supplies are non-blocking and chunked on the dispatch tick. `start_drag`
   runs the source/target/action/finish/cancel state machine with an XDND v5
   bridge in both directions. Mime lists are advertised as
   `text/plain;charset=utf-8`, `text/plain` and every X target the owner lists.
5. **Session — done (0.3.0).** `--wayland` (and `session.json{ wayland: true }`)
   exports `WAYLAND_DISPLAY` / `XDG_SESSION_TYPE=wayland` to the session's apps
   while the WM stays an X11 client.
6. **Frame pacing — done (0.4.0).** `wl_surface.frame` callbacks and
   `wp_presentation` feedback are driven by the same vblank clock as XPresent:
   the server anchors `record_vblank` on `DRM_EVENT_FLIP_COMPLETE`, so a frame
   target is the next display refresh and `done`/`presented` carry that
   vblank's timestamp. A pending callback installs a `poll_timeout` deadline, so
   the event-driven loop wakes for it without polling.

## Non-goals

- No nested Wayland compositor and no XWayland.
- No client-side security sandboxing: every Wayland client is a peer of the X
  clients it already shares a session with.
- No tablet protocols, no GPU/process isolation and no network remoting of
  Wayland surfaces.

## Events

`dxwl_event` (see `native/wayland.h`):

| type | a | b | c | d | text |
| --- | --- | --- | --- | --- | --- |
| `CLIENT_ADD` | client | — | — | — | — |
| `CLIENT_DEL` | client | — | — | — | — |
| `SEAT` | seat | caps | — | — | — |
| `SURFACE_NEW` | surface | client | — | — | — |
| `SURFACE_DEL` | surface | — | — | — | — |
| `TOPLEVEL` | surface | — | — | — | app_id |
| `TITLE` | surface | — | — | — | title (one line) |
| `BUFFER` | surface | buffer | width | height | — |
| `COMMIT` | surface | buffer | width | height | — |
| `FRAME` | surface | callback | — | — | — |
| `BUFFER_GONE` | buffer | — | — | — | — |
| `POINTER` | seat | — | — | — | — |
| `KEYBOARD` | seat | — | — | — | — |
| `PING` | surface | serial | — | — | — |
| `SUBSURFACE` | child | parent | — | — | — |
| `SUBSURFACE_PLACE` | surface | — | x | y | — |
| `POPUP` | popup | parent | x | y | — |
| `POPUP_DONE` | popup | — | — | — | — |
| `DATA_OFFER` | offer | seat | — | — | mime types, one per line |
| `DATA_OFFER_DONE` | offer | — | — | — | — |
| `SELECTION` | offer | — | — | — | — |
| `DATA_SEND` | source | token | — | — | mime |
| `DATA_CANCELLED` | source | — | — | — | — |
| `PRESENTATION` | surface | feedback | — | — | — |
| `ERROR` | code | — | — | — | message |

## Commands

`dxwl_configure`, `dxwl_frame_done`, `dxwl_release_buffer`, `dxwl_close_surface`,
`dxwl_keyboard_key`, `dxwl_pointer_*`, `dxwl_keyboard_enter/leave`,
`dxwl_pointer_enter/leave`, `dxwl_output`, `dxwl_popup_done`,
`dxwl_decoration`, `dxwl_surface_scale`, `dxwl_data_read`,
`dxwl_data_source`, `dxwl_data_supply`, `dxwl_data_source_destroy`,
`dxwl_selection_offer`, `dxwl_presentation_done`. Every command returns 0 or a
negative error; a command for an object the client already destroyed is `-1`
and must be ignored.

## Live scale

`state.scale` (milli, where 1500 is 1.5x) is the one source of truth for the
UI size. When it changes, `apply_wayland_scale(state)` tells every live surface
through `dxwl_surface_scale` in 120ths; a surface decorated afterwards reads the
new value directly, and a client that binds `wp_fractional_scale_v1` late gets
it in the `get_fractional_scale` reply.

The same call also sends one `dxwl_output` update, because a client that reads
only `wl_output` never sees `wp_fractional_scale_v1`. The output carries the
physical screen size from `state.screen`, the integer scale `wl_output` can
express (`round(milli / 1000)`, at least 1), and the fixed names `dominux`,
`dominux` and `dominux display`. It lands exactly once per scale change, and a
host without the symbol (or Wayland turned off) makes it a silent no-op.

## Frame pacing and `wp_presentation`

The host advertises `wp_presentation` v2 alongside `wl_compositor`. Binding it
sends `clock_id = CLOCK_MONOTONIC`; a `feedback` request emits
`DXWL_EV_PRESENTATION` (surface, feedback). Once the surface's commit is on
screen, JS answers with `dxwl_presentation_done`, which sends `presented` with
`tv_sec_hi/tv_sec_lo/tv_nsec` on `CLOCK_MONOTONIC`, `refresh` in nanoseconds from
`state.backend.kms.mode` (8333333 at 120 Hz), the refresh sequence number, and
`flags = VSYNC`. The same vblank supplies the `wl_callback.done` timestamp, so
clients see the display clock rather than `Date.now()`.

`frames.js` schedules one target per surface, expressed as the *time* of the
next refresh (`vblank_ust(current_msc + 1)`). A `frame` request sets it; a
commit with queued `wp_presentation` feedback sets it; neither ever moves an
already-set target, so a client that commits every tick still sees exactly one
completion per refresh instead of starving. `poll_timeout` is capped at the
earliest target and `flushReadbacks` drains the queue, so an idle surface's
callback still arrives within one refresh without a timer tick.

A flip re-anchors the clock (`record_vblank` replaces origin and UST). Because
the target is a time, not a frame index, it survives the re-anchor: the frame
index is recomputed from the new clock at delivery, so a client that commits
before the first page flip never sees the old `origin = 0` jump. The delivered
`wl_callback.done` millisecond and the `presented` nanosecond both come from
`mono_us_of`, i.e. the same `CLOCK_MONOTONIC` domain as `wp_presentation`.

Measured with `scripts/wlframe-client.c` (see `scripts/wlframe-test.sh`),
2880×1800 @ 120 Hz on the test rig, one commit + one frame callback + one feedback per
refresh for 240 frames: callback rate 120.00 Hz, presented rate 120.00 Hz,
`refresh_nsec = 8333333`, `clock_id = CLOCK_MONOTONIC (1)`, `flags = VSYNC (1)`,
and the presented timestamp stays on the vblank grid within a few µs.

## Selection, transfer and drag ABI

`src/wayland/events.js` extends `dxwl_event` types from 77 through 106; the
native host emits them and exposes the matching `dxwl_*` commands (the JS keys
are listed without the `dxwl_` prefix):

| events | fields |
| --- | --- |
| 77 `PRIMARY_OFFER` | a=offer, b=seat; text is a <=255-byte mime chunk |
| 78 `PRIMARY_OFFER_DONE` | a=offer |
| 79 `PRIMARY_SELECTION` | a=offer (0 clears), b=seat |
| 80 `PRIMARY_SEND` | a=source, b=token; text=mime |
| 81 `PRIMARY_CANCELLED` | a=source |
| 82 `DRAG_START` | a=source, b=origin surface, c=icon surface or -1, d=serial; width=actions bitmask, height=preferred action; text=mimes |
| 83/84/85/86 `DRAG_ENTER/MOTION/LEAVE/DROP` | a=drag id, b=surface or -1 for an X target, c/d=coords |
| 87 `DRAG_ACCEPT` | a=drag id, b=serial, c=actions, text=mime |
| 88 `DRAG_TARGET_ACTIONS` | a=drag id, b=actions, c=preferred |
| 89 `DRAG_TARGET_FINISH` | a=drag id, b=action |
| 90 `DRAG_FINISH` | a=drag id, b=action |
| 91 `DRAG_CANCELLED` | a=drag id |
| 92 `CURSOR_SHAPE` | a=seat, b=serial, c=cursor-shape enum, d=device id |
| 93 `CAPTURE_SESSION` | a=session, b=0 output/1 foreign toplevel, c=source id, d=options |
| 94 `CAPTURE_FRAME` | a=frame, b=session, c=buffer; width/height=buffer size |
| 95 `CAPTURE_CANCEL` | a=session |
| 96..104 `LAYER_*` | create(a=surface,b=client,c=layer,d=output), size(a,b=w,c=h), anchor(a,b), exclusive(a,b), margin(a,b=top,c=right,d=bottom,width=left), layer(a,b), keyboard(a,b), map/unmap(a) |
| 105 `SCREENCOPY_FRAME` | a=frame, b=output, c=overlay cursor |
| 106 `SCREENCOPY_COPY` | a=frame, b=buffer, c=flags |

The native host implements the matching commands (see `wayland.h`, `wayland.map`
and `src/backend/wlhost.js`): `dxwl_primary_*`, `dxwl_data_supply_*`,
`dxwl_drag_read`, `dxwl_dnd_*`, `dxwl_capture_*`, `dxwl_screencopy_*` and
`dxwl_layer_configure`. A chunked supply is used when
`has('data_supply_chunk')` / `has('primary_supply_chunk')` is true; otherwise
JS falls back to the one-shot `dxwl_data_supply` / `dxwl_primary_supply`.
Optional commands are tolerated by the adapter so an older build still runs
the unchanged clipboard/XDG paths.

## Cursor shapes

`wp_cursor_shape_manager_v1`/`wp_cursor_shape_device_v1` shape enums 1..34 map
to the bundled cursor names (unknown values fall back to `default`, progress
becomes `wait`, grabbing becomes `grab`, no-drop becomes `not-allowed`). A
`wl_pointer.set_cursor` surface wins while the pointer is focused on that
surface; leaving restores the stored shape. Hotspots are clamped to the cursor
bounds and zero/invalid cursor commits leave the previous cursor intact.

## Capture and optional screencopy

`ext_image_copy_capture_v1` sessions take an output or foreign-toplevel source
(the latter resolved internally from the surface/window map), negotiate the
buffer size against the source transform, read pixels through the server
readback path and copy them into the client buffer. Failures report 0 unknown,
1 buffer constraints and 2 stopped; stopping a session fails pending frames.
Capture is on by default (`config.capture !== false`). The wlroots
`zwlr_screencopy_manager_v1` path is optional and **off unless**
`config.screencopy === true` or `DOMINUX_WAYLAND_SCREENCOPY=1`.

## Layer shell (config-gated)

`zwlr_layer_shell_v1` is **off by default** and enabled only by
`config.layerShell === true`, `config.waylandLayerShell === true` or
`DOMINUX_WAYLAND_LAYER_SHELL=1`. Layer surfaces map onto override-redirect X
windows: background uses `_NET_WM_WINDOW_TYPE_DESKTOP` and drops pointer input,
bottom/top use `_NET_WM_WINDOW_TYPE_DOCK`, overlay uses
`_NET_WM_WINDOW_TYPE_NOTIFICATION`; background/bottom are lowered and
top/overlay raised. Only bottom/top layers with a positive `exclusive_zone`
write `_NET_WM_STRUT_PARTIAL` and `_NET_WM_STRUT` (reserving the anchored edge
including that edge's margin), so background/overlay tools and the existing
`dominux bar`/i3 dock struts are not disturbed. Geometry follows anchors,
margins, zero-size fill and output placement; keyboard interactivity maps to
the surface's input/focus contract.

## Security context, dialogs, foreign toplevels and portals

- `security-context-v1` is **not advertised** and no client sandboxing is
  added: Wayland clients remain peers of the session's X clients. Revisit only
  if a supported sandbox (Flatpak proxy) requires a sandbox engine token.
- `xdg_dialog_v1` is **not implemented**; toolkits keep using `xdg_toplevel`
  with `set_parent` (already mapped to `WM_TRANSIENT_FOR` and
  `_NET_WM_WINDOW_TYPE_DIALOG`). Add it only when a toolkit stops falling back.
- Foreign-toplevel listing (`ext-foreign-toplevel-list-v1`) is **not exported**
  as a public global; capture's foreign-toplevel source resolves only surfaces
  already known to the server. There is no Wayland↔X embedding (no XWayland).
- The session owns `org.freedesktop.portal.Desktop` through the built-in
  `portal` worker (Settings, NetworkMonitor, Inhibit, PowerProfileMonitor,
  Secret and host Registry). Secret delegates to the session secret service;
  capture and screencast portals are not provided here. Nested sessions inherit
  the host portal and `--system` selects an installed `xdg-desktop-portal`.
  Keep the hybrid-session caveat in mind when both
  `XDG_SESSION_TYPE=wayland` and an X11 WM are active, and gate capture/portal
  paths explicitly.

## Testing

```sh
# X side still works
DISPLAY=:1 xterm

# Wayland side
WAYLAND_DISPLAY=dominux-1-wayland weston-simple-shm
WAYLAND_DISPLAY=dominux-1-wayland foot

# frame pacing against a real session on the test rig (through the DRM lock helper)
ssh dev@host.local 'sh /home/dev/bin/hwrun.sh sh /tmp/wl-test.sh /home/dev/wl-dev 240'
```

The socket lives in `$XDG_RUNTIME_DIR/dominux-<display>-wayland` (stable across
restarts of the same display) and `WAYLAND_DISPLAY` points at its basename.

Pure mock-client and native suites cover the JS layer and host:
`tests/wayland.test.js`, `wayland-native*.test.js`, `wayland-surface.test.js`,
`wayland-seat.test.js`, `wayland-output*.test.js`, `wayland-selection.test.js`,
`wayland-dnd.test.js`, `wayland-cursor.test.js`, `wayland-capture.test.js`,
`wayland-layer.test.js`, `wayland-touch.test.js`, `wayland-gestures.test.js`,
`wayland-text-input.test.js`, `wayland-idle.test.js`, `wayland-activation.test.js`,
`wayland-icon.test.js`, `wayland-constraints.test.js`, `wayland-presentation.test.js`,
`wayland-keymap.test.js` and `wayland-dmabuf.test.js`.
