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
| `native/wayland.h` | the ABI contract (this is the interface both sides code against) |
| `native/wayland.c` | the host: display, socket, globals, protocol, event sink |
| `native/protocol/` | vendored XML plus the `wayland-scanner` output it generates |
| `src/wayland/display.js` | loads the host, owns the queue, exposes JS events |
| `src/wayland/surface.js` | surface ↔ X window mapping, configure, commit |
| `src/wayland/frames.js` | `wl_surface.frame` and presentation feedback on the vblank clock |
| `src/wayland/presentation.js` | `wp_presentation` timestamp/refresh encoding |
| `src/wayland/seat.js` | keyboard/pointer focus and event translation |
| `src/wayland/buffers.js` | `wl_shm` copy path (and later `dmabuf`) |

`libdominux-wl.so.1` is loaded on demand and is not linked into
`libdominux.so.1`: a host without `libwayland-server.so.0` must still run X11.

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
4. **Data — done (0.3.0), except drag.** `wl_data_device_manager` v3 both ways:
   a Wayland selection becomes the X `CLIPBOARD` owner (with INCR), and an X
   selection is advertised to Wayland clients as `text/plain;charset=utf-8` and
   `text/plain`. `start_drag` is accepted and ignored; XDND bridging and
   `zwp_primary_selection` are still open.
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
- No multi-seat, no touch, no tablet protocols until milestone 3 lands.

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
2880×1800 @ 120 Hz on host1, one commit + one frame callback + one feedback per
refresh for 240 frames: callback rate 120.00 Hz, presented rate 120.00 Hz,
`refresh_nsec = 8333333`, `clock_id = CLOCK_MONOTONIC (1)`, `flags = VSYNC (1)`,
and the presented timestamp stays on the vblank grid within a few µs.

## Testing

```sh
# X side still works
DISPLAY=:1 xterm

# Wayland side (milestone 1)
WAYLAND_DISPLAY=wayland-1 weston-simple-shm
WAYLAND_DISPLAY=wayland-1 foot

# frame pacing against a real session on host1 (through the DRM lock helper)
ssh user1@host1.local 'sh /home/user1/bin/hwrun.sh sh /tmp/wl-test.sh /home/user1/wl-dev 240'
```

The socket lives in `$XDG_RUNTIME_DIR/dominux-<display>-wayland` (stable across
restarts of the same display) and `WAYLAND_DISPLAY` points at its basename.
