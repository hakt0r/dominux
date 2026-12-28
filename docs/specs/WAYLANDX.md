# WAYLANDX — Wayland compatibility for real-world clients

- Status: proposed
- Date: 2026-12-27
- Consumes: [`../adr/ADR-0001-subsystem-isolation.md`](../adr/ADR-0001-subsystem-isolation.md),
  [`../adr/ADR-0002-vendoring-and-bundling.md`](../adr/ADR-0002-vendoring-and-bundling.md),
  [`../adr/ADR-0003-native-abi-layering.md`](../adr/ADR-0003-native-abi-layering.md),
  [`./SUBSYSTEMS.md`](./SUBSYSTEMS.md), [`./VENDORING.md`](./VENDORING.md)
- Binds: `native/wayland/*`, `native/vendor/wayland/*`, `native/vendor/libffi/*`,
  `native/protocol/*`, `native/libs.manifest`, `native/budget.json`, `src/wayland/*`,
  `src/backend/wlhost.js`, `src/server/{loop,input,scale}.js`, `tools/session/env.js`,
  `tools/service/catalog/wayland.js`, `tools/cli/{layout,session,doctor}.js`,
  `scripts/{build-release,check,audit-native,license-check,size-budget}.sh`
- Consumed by: `docs/specs/MULTISEAT-MESH.md` (per-seat routing), `docs/TODO.md`

This spec turns waylandX from "basic clients work" into "real Wayland clients run"
while X11 and the window manager (i3) stay authoritative. It follows the
foundation specs: waylandX is an **in-server/inproc** subsystem (ADR-0001,
SUBSYSTEMS §2.9/§11), its runtime is **vendored statically** (ADR-0002,
VENDORING §2.1), and its native boundary is a **flat versioned `dxwl_*` ABI**
driven by one JS adapter (ADR-0003).

Earlier planning notes that proposed (a) a separate `wayland` service process,
(b) keeping system `libffi`, or (c) keeping system `libwayland-server` as the
release default are superseded by the foundations: waylandX stays inproc, and
`libwayland-server` + `libffi` are vendored into `libdominux-wl.so.1`; system
`dlopen` remains only as an explicit dev build flag.

---

## 1. Current state

### 1.1 Advertised globals and protocol coverage

`native/wayland.c` `add_globals()` (L2242–2258) and `native/wayland.h`:

| Global | Advertised | XML pin (`native/protocol/`) | What exists | What is missing / wrong |
| --- | --- | --- | --- | --- |
| `wl_compositor` | **v4** | core 1.26 | `wl_surface` v4, `wl_region`, `wl_callback` | no `wl_surface.offset` (v5), no `preferred_buffer_scale`/`preferred_buffer_transform` (v6), no `wl_surface.enter/leave`; `damage`/`damage_buffer`, `set_buffer_scale`, `set_buffer_transform`, opaque/input regions ignored |
| `wl_subcompositor` | v1 | core 1.26 | `get_subsurface`, `set_position` | `set_sync`/`set_desync`/`place_above`/`place_below` ignored (`wayland.c` L1346–1364); child painted directly into parent drawable (`surface.js` L293–310, 441–459) |
| `wl_shm` | v1 | core 1.26 | `ARGB8888`, `XRGB8888`; mmap pool | `pool.resize` ignored (L862–867); no pool-bounds check (copy breaks at L3353); only two formats; per-commit alloc/copy/upload (`surface.js` L401–416) |
| `wl_seat` | **v5** | core 1.26 | pointer + keyboard; `get_touch` → `missing_capability` (L1281–1286) | no `repeat_info`; no pointer `frame`/`axis_source`/`axis_discrete` (protocol violation for v5 resources); `set_cursor` no-op (L1194–1203); capabilities static; one hardcoded seat (`SEAT_ID = 1` in `seat.js:9`) |
| `wl_output` | **v3** | core 1.26 | single global; geometry `0,0,0,0`; mode refresh hardcoded 60000 mHz (L35, L2082–2094) | no physical mm, x/y, name/description (v4); no real refresh; no per-head outputs; `dxwl_output` only called on scale change (`index.js` L26–38) — never at open, so initial output is C defaults 1920×1080/1/"waylandX" (L2294–2299) |
| `xdg_wm_base` | **v1** | `xdg-shell.xml` v7 (1420 lines) | toplevel exists; popup/positioner basic; `configure` MAXIMIZED/FULLSCREEN only | global version 1 though XML is v7; no `configure_bounds` (v4), `wm_capabilities` (v5), `suspended` (v6), `ACTIVATED`/`TILED_*` states; `set_window_geometry` ignored; `ack_configure` serial not checked; `move`/`resize`/`maximize`/`fullscreen`/`minimize`/`set_parent`/`set_min_size`/`set_max_size`/`show_window_menu` ignored (L1639–1707); positioner anchor/gravity/constraint ignored (L1814–1822) |
| `zxdg_decoration_manager_v1` | v1 | XML v2 | server-side default; mode re-triggers server decision | v2 pinned but v1 advertised; no client-side path / CSD geometry handling |
| `wp_viewporter` | v1 | v1 | requests accepted | source/destination not stored or applied (L1824–1903); JS has no viewport state |
| `wp_fractional_scale_manager_v1` | v1 | v1 | preferred scale on bind and `dxwl_surface_scale` | global scale only; no per-output `preferred_scale` (max over entered outputs); clamp 120..360 (`surface.js` L25–26, 339) disallows downscale |
| `zwp_linux_dmabuf_v1` | v3 | XML v5 | ARGB8888/XRGB8888; LINEAR/INVALID; plane 0 only | non-linear modifier → `invalid_format` + client disconnect (L1035–1039); `dxwl_params.planes[4]` exists but only plane 0 read (L1019–1065); `dxwl_buffer_fd` plane 0 only; no feedback (v4); no explicit sync; `import_pixmap_image` derives format from depth, ignoring format/modifier (`drawables.js` L96–108) |
| `wl_data_device_manager` | v3 | core 1.26 | clipboard both ways; INCR both ways | `start_drag` no-op (L3042–3052); no primary selection; offer mimes joined/truncated at 255 bytes (`DXWL_TEXT 256`, `emit_mime_event` L345–362) and overwritten in JS (`data.js` L359–361); only `CLIPBOARD` served (`data.js` L117) |
| `wp_presentation` | v2 | hand-written in `wayland.c` L48–81 | feedback/presented on vblank | never sends `discarded`; no `sync_output`; feedback resources leak if surface dies (`surface_destroyed` L567–592 destroys callbacks only) |

### 1.2 Stubs, deliberate and discovered

Known from `native/README.md`: `get_touch` (`missing_capability`), `wl_shm_pool.resize`
ignored, `DXWL_EV_PING` with `a = 0` and no `dxwl_ping`, `start_drag` ignored,
`wl_data_offer.accept`/`set_actions`/`finish` no-ops, `dxwl_close_surface`
sends `close` and **immediately destroys** surface resources (L2428–2455). All
confirmed in code; `dxwl_close_surface` can disconnect a client that answers
`close` with requests before it receives `delete_id`.

Additional gaps found during the survey:

- No cursor-role surfaces; every client cursor surface triggers `SURFACE_NEW`
  and creates an unmapped X window (`surface.js` L527). No `wp_cursor_shape_v1`.
- No `xdg_activation_v1`, `xdg_toplevel_icon_v1`, `xdg_output_v1`,
  `ext_idle_notify_v1`, `wp_idle_inhibit_v1`, `zwp_text_input_v3`,
  `zwp_input_method_v2`, `zwp_primary_selection_v1`/`gtk_primary_selection`,
  `zwp_pointer_constraints_v1`, `zwp_relative_pointer_v1`,
  `zwp_pointer_gestures_v1`, `linux-drm-syncobj-v1`, `ext_image_copy_capture_v1`,
  `wlr-layer-shell-unstable-v1`, `wlr-screencopy-unstable-v1`,
  `security-context-v1`.
- No `xdg_toplevel` mapping to `_NET_WM_WINDOW_TYPE_DIALOG`/`_NET_WM_STATE`/
  `WM_TRANSIENT_FOR`/`_NET_WM_PID`/`_NET_WM_ICON`; `WM_NORMAL_HINTS` is written
  once with defaults at `TOPLEVEL` (`surface.js` L533).
- `xdg_wm_base.get_toplevel` after surface-role reuse leaves stale JS entry
  flags (`surface.js` L529–537 only sets, never resets).
- No `wl_display` error surfacing to JS: `DXWL_EV_ERROR` carries only code +
  text (L382–386); `src/wayland/index.js` has no error branch.

### 1.3 Concrete correctness bugs

| Bug | Evidence | Impact |
| --- | --- | --- |
| Keystrokes broadcast to every Wayland client when keyboard focus is not a Wayland surface | `input.js:572` always calls `seat.key`; `wayland.c:2569–2584` sends to all keyboards when `keyboard_focus == NULL`; focus cleared when i3 focuses an X window | typing in xterm/rofi reaches all Wayland clients |
| Pointer buttons/modifiers/axis broadcast | `input.js:528` always `seat.button`; `wayland.c:2649–2664` broadcasts when `pointer_focus == NULL`; `wayland.c:2595–2596, 2672–2674` always broadcast modifiers/axis | clicks/scroll leak to all clients |
| Real scroll never reaches Wayland | `input.js:389–402` `scroll()` (called by `backend/evdev.js:56`) never calls the seat; only XTEST buttons 4–7 reach `seat.button` → `axis` | wheel/touchpad dead in Wayland apps |
| Synthetic X key repeat also sent to Wayland | `input.js:615–619` `repeat_key` → `dispatch_key` → `seat.key`; no `repeat_info` ever sent | duplicate/erratic repeat in foot/kitty/GTK/Qt |
| Pointer hit-test ignores X stacking, grabs, input regions | `seat.js:62–74` scans all surfaces by rectangle; `surface.z` is never set; `surface_for_window` (L44–53) is not used for motion | wrong surface under overlapping/X windows; misses popups/OR windows |
| Scale/viewport semantics broken | `surface.js:395–398` configures raw X pixels as logical; `set_buffer_scale`/transform/viewport ignored; `output_scale` rounds 1.5→2 | HiDPI GTK4/Qt windows mis-sized; `wp_viewporter` clients render at wrong size |
| Single global scale/output; no initial output sync | `index.js:34–39`; `main.js:175–176` runs before `open_wayland` in `serve` (`loop.js:523`); `wayland.c` defaults | wrong output/scale until display.json changes; no multi-head |
| Offer mimes truncated/overwritten | `DXWL_TEXT 256`; `emit_mime_event`; `data.js:359–361` overwrites per event | rich clipboard/DnD offers lose types (GTK/Chromium/Firefox) |
| Blocking data supply | `wayland.c:3261–3291` loops `write()` synchronously in the C dispatch thread | large paste with slow client stalls the whole X tick |
| Event ring overflow / async decode race | `wayland.c:25, 294–304` 256 fixed slots, wraps silently; `display.js:92` queues async `readMemory` per event | bursts (>256 events/dispatch or ring reuse) lose/corrupt events |
| Close destroys resources immediately | `wayland.c:2428–2455` (and `finish_popup` L488–499) | client disconnected while handling `close` |
| Presentation feedback leak | `surface_destroyed` (`wayland.c:567–592`) destroys callbacks but not `feedbacks`; JS `frames.forget` drops tokens | client waits forever; resources leak |
| Dangling `wl_client *` focus pointers | `wayland.c:191–192`; `client_destroyed` L2140–2153 frees client without clearing focus | freed-pointer compare can match a recycled client |
| dmabuf ABGR / modifier / release defects | `dmabuf.js` L10–12 accepts ABGR8888; `drawables.js:96–108` derives format from depth; modifier not passed; single-plane; `surface.js:433–439` releases buffer before GPU consumes; one `entry.plane` per surface churns double-buffered buffers | colour swap, tearing, no zero-copy reuse |
| fd posted then closed immediately | `wayland.c:1256–1258` keymap, `2956–2957` offer_receive, `3236–3237` data_read `wl_*_send_*` then `close(fd)`; libwayland marshals the fd number and sends on flush | wrong/invalid fd delivered to client (verify libwayland 1.26; fix with dup + close-after-flush queue) |
| Invalid/weak input validation | `pool_create_buffer` lacks pool-size bounds (L814–854); `xdg_positioner.set_size` accepts ≤0; popup parent role unchecked | malformed clients can produce garbage frames or crash the host |
| Wayland windows belong to one synthetic X client | `surface.js:142–170`; also appears in `state.clients` with `fd = -1` (`loop.js:117–120, 618–619`) | X ownership/PID/cleanup/migration see all Wayland apps as one client; useless poll/flush entry |

### 1.4 Integration with `src/server/loop.js`

- `PHASE.wayland_dispatch = 3` (`loop.js:41, 503`) runs `wayland.dispatch(state)`
  **before** `display.drain` (4) and `display.present` (7);
  `PHASE.wayland_present = 8` (`loop.js:46, 511`) runs `mapper.present()` +
  `dxwl_flush()` **after** present.
- `fill_entries` (`loop.js:124`) polls `wayland.fd` (`dxwl_fd()` =
  `wl_event_loop_get_fd`). `display.dispatch` calls `dxwl_dispatch(0)`
  unconditionally every tick (`display.js:112–115`), even without POLLIN.
- Input from `display.drain` (phase 4) is queued by host commands and flushed in
  phase 8, so input latency is within the same tick. Client requests are only
  processed in phase 3 of the next tick.
- `frames.js:78–94` wraps `display.poll_timeout` and `state.flushReadbacks` so
  frame callbacks wake the loop on vblank deadlines without a timer tick.
- `wayland.dispatch`/`present`/`stop` failures are swallowed (`loop.js:523`,
  `index.js:67`); `dxwl_dispatch` return code is ignored.

### 1.5 Session environment and socket ownership

- `tools/session/env.js` `SESSION_ENV` always forces
  `GDK_BACKEND=x11`, `QT_QPA_PLATFORM=xcb`, `SDL_VIDEODRIVER=x11`,
  `MOZ_ENABLE_WAYLAND=0` (L4–16, 34–46). Enabling `--wayland` only adds
  `WAYLAND_DISPLAY=dominux-<display>-wayland` and `XDG_SESSION_TYPE=wayland`
  (tests `wayland.test.js:100–107` assert this shape). Standard toolkits
  therefore still use X11; only clients that ignore these vars use Wayland.
- `docs/CLI.md` does not document `--wayland` or `session.json{wayland:true}`
  (only `docs/WAYLAND.md` mentions them).
- Socket: `native/wayland.c:2277–2284` uses `wl_display_add_socket(name)` with
  `$XDG_RUNTIME_DIR/dominux-<display>-wayland`. Explicit add_socket does not use
  the `wayland-N.lock` stale pattern and does not unlink a stale socket from a
  previous crash; the next start fails with EADDRINUSE.
- Ownership: SUBSYSTEMS §11 assigns wayland to the **server user**, socket
  `$XDG_RUNTIME_DIR/dominux-<display>-wayland`, server-owned. The `dominux dm`
  path starts the X server from the root greeter and attaches sessions as the
  user (`docs/BUNDLES.md`); a root-created socket with mode from umask (e.g.
  0755, owner root) is unconnectable by the session user. The server must bind
  with the session's uid/gid (or chown/chmod after bind), and `XDG_RUNTIME_DIR`
  for the server must be the same runtime root apps receive
  (`tools/cli/session.js:413–417` already sets it only when wayland is active).

### 1.6 Tests and docs drift

- Existing tests are pure-JS with fake hosts: `tests/wayland.test.js`,
  `wayland-surface.test.js`, `wayland-seat.test.js`, `wayland-data.test.js`,
  `wayland-frame.test.js`, `wayland-scale.test.js`. No test loads
  `libdominux-wl.so.1` or speaks Wayland wire protocol.
- `docs/WAYLAND.md:178` references `scripts/wlframe-test.sh`, which does not
  exist; only `scripts/wlframe-client.c` is present.
- `native/protocol/*.o` and built `native/libdominux-wl.so` artifacts are
  present in the source tree; VENDORING moves build outputs to `native/build/`.

---

## 2. Protocol roadmap P0–P3

Prioritized by real-app blockers. Client abbreviations: GTK4, Qt6, Chromium
(Electron uses the same Ozone-Wayland path), Firefox, foot/kitty/alacritty, mpv,
wl-clipboard, wlroots tools (`slurp`/`grim`/`wf-recorder`/`mako`/`fuzzel`).

### P0 — correctness foundation (blocks every modern toolkit)

1. **Input routing and seat protocol**
   - Gate every key/button/motion/axis/modifier command on a live Wayland focus
     in JS and never broadcast in the host when focus is NULL.
   - Route `input.js scroll()` into `wl_pointer.axis` with `axis_source`,
     `axis_discrete`, `axis_value120`, `axis_stop`, and `wl_pointer.frame`
     (seat v9/v7 pointer events); send `repeat_info` (from XKB repeat), stop
     synthetic X repeats for Wayland clients; send pressed-key list in
     `keyboard.enter`.
   - Pointer focus follows the actual X pointer window (`pointer_window(state)`
     → `surface_for_window`), respecting X grabs and popup/wayland grabs.
   - **Exercises:** foot/kitty/alacritty typing; GTK4/Qt scroll; xterm focused
     sees no Wayland key leakage; overlapping windows.
2. **Cursor surfaces and cursor shape**
   - Implement `wl_pointer.set_cursor` (cursor-role surface, shm/dmabuf buffer,
     hotspot, render via `src/backend/cursor.js`/`rt:x11/server/core/cursor.js`);
     do not create an X window for cursor-role surfaces.
   - Add `wp_cursor_shape_manager_v1`/`wp_cursor_shape_device_v1`.
   - **Exercises:** GTK4/Qt/Chromium text/resize cursors; Electron apps.
3. **Surface/buffer semantics and scaling**
   - Store/apply `set_buffer_scale`, `set_buffer_transform`, `damage`/
     `damage_buffer`, `wp_viewport.set_source/set_destination`, `wl_surface.offset`
     (with compositor v6), input/opaque regions; define the logical↔pixel
     contract: X window pixels are the surface's buffer pixels; Wayland logical
     size = X px / scale (120ths); configure toplevels in logical units;
     `wp_viewporter` destination = logical.
   - Re-send configure on scale change; fix `session_scale` clamp for <1×.
   - `wl_shm_pool.resize`, pool bounds validation, add ABGR8888/XBGR8888
     (and other formats clients request); parse/coalesce commits per tick.
   - **Exercises:** GTK4/Qt/Chromium at 1.0/1.25/1.5/2.0; foot resize; video
     viewporter crop/scale.
4. **xdg-shell v6 core**
   - Advertise `xdg_wm_base` v6 (from pinned XML; implement only v6 features,
     bump XML later if needed); add toplevel states `ACTIVATED`, `TILED_*`,
     `SUSPENDED`, `MAXIMIZED`, `FULLSCREEN`; `configure_bounds` (v4);
     `wm_capabilities` (v5); validate `ack_configure` serial; apply
     `set_window_geometry`.
   - Forward `set_min_size`/`set_max_size` into `WM_NORMAL_HINTS`; `set_parent`
     → `WM_TRANSIENT_FOR` + dialog/utility window type; map
     maximize/fullscreen/minimize/move/resize to i3 via EWMH/ICCCM
     (`_NET_WM_STATE_*`, `_NET_WM_MOVERESIZE`, iconify ClientMessage); add
     `xdg_dialog_v1` if toolkits use it.
   - Positioner: anchor rect, anchor, gravity, offset, size, constraint
     adjustment; popup placement clamped to output/screen.
   - **Exercises:** GTK4 file chooser/dialogs (floating/transient in i3),
     Qt menus/comboboxes, Chromium window states, fullscreen video, CSD
     headerbar drag in floating mode.
5. **Outputs/scaling baseline**
   - Per-head `wl_output` v4 (name, description, make/model, physical mm, x/y,
     mode refresh from `head.mode.vrefresh`, integer scale, transform) from
     `state.backend.heads` (`src/backend/head-model.js`, `docs/RANDR.md`);
     `wl_output.done` batching; `wl_surface.enter/leave`; compositor v6
     `preferred_buffer_scale`/`preferred_buffer_transform`; `xdg_output_v1`.
   - Call output sync immediately after `open_wayland()`, not only on scale
     change; update on RandR configure/hotplug/rescan.
   - **Exercises:** two monitors, `wayland-info`, Chromium on secondary output,
     per-output fractional scale.
6. **Robustness**
   - Dynamic/growable event queue with explicit ack (see §4.4); error records
     with client/object ids surfaced to JS; fd dup/close-after-flush;
     non-blocking data supply; feedback `discarded`; client cleanup; surface
     role-reset; pool validation; close_surface defers destruction until client
     destroys surface (or bounded grace).
   - **Exercises:** paste > 1 MiB, 100-surface commit burst, client crash/close
     handling, fd reuse stress (`scripts/daily/test-fd.sh` style).

### P1 — ordinary desktop apps

7. **Popup grab/reposition/dismiss**
   - `xdg_popup.grab`: keyboard/pointer grab to popup subtree; dismiss on
     outside click/Escape; `popup_done` once; `reposition` + `repositioned`
     token; popup follows parent X window moves/restacks and hides when parent
     unmaps.
   - **Exercises:** GTK4 menus/tooltips/comboboxes, Qt context menus,
     Chromium select dropdowns, foot/kitty right-click menus.
8. **Primary selection**
   - `zwp_primary_selection_device_manager_v1` and `gtk_primary_selection` on
     both sides; X `PRIMARY` bridged with the same transfer machinery
     (`data.js` currently rejects non-CLIPBOARD at L117).
   - **Exercises:** `wl-copy --primary`/`wl-paste --primary`, xterm/GTK4
     middle-click paste, xclip PRIMARY → Wayland.
9. **Drag and drop**
   - `wl_data_device.start_drag`: source/icon surface, enter/motion/leave/drop,
     `accept`/`set_actions`/`finish`, `dnd_drop_performed`/`dnd_finished`/
     `cancelled`, copy/move actions. Then XDND bridge (X↔Wayland) using a
     synthetic X client/window for XdndEnter/Position/Drop/Status and
     XdndSelection.
   - **Exercises:** drag text/files GTK4↔xterm, Chromium↔GTK4, Qt file manager.
10. **Activation, icons, idle**
    - `xdg_activation_v1` (tokens from launcher/session; honor
      `XDG_ACTIVATION_TOKEN`); `xdg_toplevel_icon_v1` → `_NET_WM_ICON`;
      `wp_idle_inhibit_v1` + `ext_idle_notify_v1` (idle timers via
      `poll_timeout`, inhibit while video/fullscreen).
    - **Exercises:** browser fullscreen video inhibit, launcher activation,
      icons in i3/rofi/bar.
11. **IME / text input and XKB integration**
    - `zwp_text_input_manager_v3`/`zwp_text_input_v3` and
      `zwp_input_method_manager_v2`/`zwp_input_method_v2` (+ input panel/virtual
      keyboard for an OSK); route to fcitx5/ibus Wayland or fallback.
    - Keep XKB via system `libxkbcommon` (VENDORING rung e) with builtin
      fallback; propagate keymap refresh (`waylandKeymapRefresh` already wired
      from `rt:x11/server/ext/xkb-wire.js:370`, `core/keyboard.js:31`) and
      `setxkbmap`-style runtime layout changes once the XKB roadmap item lands;
      group/modifier events per seat.
    - **Exercises:** ibus/fcitx5 CJK input in gtk4-demo, kitty, Chromium;
      layout switch updates keymap/repeat.

### P2 — games, media, zero-copy

12. **Pointer constraints / relative pointer / gestures**
    - `zwp_pointer_constraints_v1` (lock/confine, persistent/one-shot),
      `zwp_relative_pointer_manager_v1` (raw evdev deltas), `zwp_pointer_gestures_v1`
      (swipe/pinch/hold; touchpad gestures already decoded in
      `src/backend/touchpad.js`).
    - **Exercises:** SDL2/Wayland games with mouse capture, Wine/Proton
      Wayland (verify), first-person cameras.
13. **dmabuf maturity**
    - `zwp_linux_dmabuf_v1` v4/v5: `feedback` (default/per-surface, main device,
      tranches, formats/modifiers from Vulkan capabilities rather than only
      LINEAR), multi-plane, add formats (XBGR/ABGR/RGB10A2; YUV only with a
      Vulkan sampling/convert path, otherwise do not advertise), modifier
      propagation through `import_pixmap_image`; `linux-drm-syncobj-v1`
      explicit sync (reuse DRI3/Present syncobj plumbing in `src/server/present.js`
      and `src/ext/*`); per-buffer import cache and deferred release tied to
      present fence/flip completion.
    - **Exercises:** Chromium Ozone-Wayland, Firefox, mpv
      `--vo=gpu --gpu-context=wayland`, `weston-simple-dmabuf-egl`, OBS Wayland.
14. **Presentation and touch**
    - Per-output `wp_presentation.sync_output`, per-head refresh/clock (verify
      `backend/vblank.js`/`head-flip.js` per-head anchors), `discarded` feedback
      on superseded/unmapped commits; frame callbacks not completed for frames
      never presented.
    - `wl_seat.get_touch` + `wl_touch` (down/up/motion/frame/cancel), capability
      updates on hotplug; tie to XI2 touch (ROADMAP open item). Per-seat touch
      resources in `src/wayland/seat.js`.
    - **Exercises:** mixed 60/120 Hz heads, wlframe-client per head, touchscreen
      GTK4.

### P3 — tools, capture, optional compositor protocols

15. **Screenshot/capture**
    - `ext_image_copy_capture_v1` + `ext_image_capture_source_v1` (output and
      foreign toplevel sources) built on the server's root/window image
      readback (`src/server/render_ops.js`, screenshot path); optional
      `zwlr_screencopy_manager_v1` only if `grim`/`wf-recorder` must run
      natively.
    - Portal backend (`xdg-desktop-portal` `Screenshot`/`ScreenCast` over
      PipeWire) is an external component session (`docs/BUNDLES.md`); plan a
      minimal dominux portal backend as a separate `portal`-scope worker only
      after capture protocols exist (not part of this inproc feature).
    - **Exercises:** screenshot tooling, `grim`/`wf-recorder`, browser screen
      share (needs portal+PipeWire), `slurp`.
16. **Layer shell decision (`zwlr_layer_shell_v1`, MIT/wlroots)**
    - Optional, config-gated, not default. Needed only for Wayland-native
      wlroots tools (`mako`, `fuzzel`/`rofi-wayland`, `swaybg`, `slurp`,
      Waybar). Map layers/anchors/`exclusive_zone`/margins to override-redirect
      X windows + `_NET_WM_STRUT_PARTIAL`/dock (bar already sets struts),
      input interactivity per layer. Must not conflict with i3/bar.
    - **Exercises:** `slurp` overlay, `mako`, `fuzzel`.
17. **Optional protocols**
    - `security-context-v1` only if Flatpak/sandbox clients require it (verify
      Flatpak Wayland proxy behavior); no security sandboxing otherwise.
    - `xdg-foreign`/`ext-foreign-toplevel-list-v1` only if capture/portal needs
      it; no Wayland↔X window embedding (no XWayland).
    - App indicators/SNI are D-Bus (`docs/TRAY-SNI.md`), not a Wayland
      protocol; only `_NET_WM_ICON` via `xdg_toplevel_icon_v1` and
      `xdg_activation_v1` are needed for tray/launcher integration.

---

## 3. Service model (ADR-0001 / SUBSYSTEMS)

### 3.1 In-server / inproc decision

waylandX stays in the X server process (`src/wayland/*`, `libdominux-wl.so.1`),
modelled as an `inproc` catalog entry. Reasons, per ADR-0001:
- It shares the X window tree/ownership, drawable/Vulkan image pipeline, the
  vblank/present clock (Wayland frame callbacks and `wp_presentation` must beat
  on the same clock as XPresent flips), input/seat/grabs, cursor, and scale file.
- A separate process would need a surface-sink IPC (dmabuf/shm FDs, geometry,
  stacking, focus/grab arbitration, input forwarding, vblank timestamps) and
  adds latency and FD handoff across a service boundary for no security gain in
  this round (no sandboxing per ADR-0001 non-goals).
- The isolation unit is the JS module group + optional native `.so`, not a
  process: a missing/broken feature `.so` degrades to `null` and X11 continues;
  the catalog shows it as `in-server`.

### 3.2 Catalog entry and status derivation

`tools/service/catalog/wayland.js` exports the frozen record from SUBSYSTEMS
§3.3 (no worker, no unit, no sockets):

```json
{
  "name": "wayland",
  "description": "waylandX host (in-server)",
  "scope": "session",
  "kind": "inproc",
  "provides": ["wayland"],
  "exec": null,
  "inherit": "never",
  "ready": "immediate",
  "restart": "no",
  "enabledBy": ["dominux"]
}
```

Status rules (SUBSYSTEMS §4 table, §10.1, §11):
- `manager: 'in-server'`; no pid, no lifecycle; `start`/`stop`/`restart` return
  `not-managable`; `dominux subsystem list/status` shows `in-server`.
- `active: 'active'` / `healthy: true` iff the running server reports Wayland
  started: server config (`--wayland` or session profile `wayland: true`)
  enabled it and `libdominux-wl.so.1` resolved and its `dxwl_abi()` is
  compatible (and `dxwl_start()` succeeded; socket present in the session
  runtime). Otherwise `inactive` with a reason (`disabled`, `no-lib`,
  `abi-mismatch`, `start-failed`) and `healthy: false`.
- `enabledBy: ['dominux']` only makes it visible/enabled in the plan; the
  effective `active` still requires the server to be started with Wayland
  enabled (SUBSYSTEMS §4 default policy: "inproc when server enabled Wayland
  else disabled"). `dominux session --plan` prints `wayland: on
  (WAYLAND_DISPLAY=dominux-<display>-wayland)` or `off (…)` from the same
  server-side truth; no separate service process, no systemd unit, no
  `LISTEN_FDS`/activation for the Wayland socket.
- `provides: ['wayland']` is the tag other catalog entries/services use; the
  session coordinator records it, not the manager.

### 3.3 Session environment policy

`tools/session/env.js` keeps sanitized child env but stops forcing X11 for
Wayland-capable apps when Wayland is active:

- **WM/bar/rofi/X11 tools (`base_wm_env`)**: keep today's X11 forcing env
  (they must stay X11 clients; i3 remains the WM).
- **User apps (when `wayland` active)**: export `WAYLAND_DISPLAY=dominux-<display>-wayland`
  and `XDG_SESSION_TYPE=wayland` (matching existing `tests/wayland.test.js`
  assertions), and set toolkit preferences instead of hard X11 forcing:
  `GDK_BACKEND=wayland,x11` (or omit for apps opted into Wayland),
  `QT_QPA_PLATFORM=wayland;xcb`, `SDL_VIDEODRIVER=wayland,x11`,
  `MOZ_ENABLE_WAYLAND=1` — or, safer for breakage, keep the current defaults
  and add a profile/app opt-in list (`waylandApps`) plus explicit env override.
  Decide in M0 with a documented default; tests must cover both the X11-only
  `dominux` session and `--wayland`.
- **Hybrid portal caution**: `XDG_SESSION_TYPE=wayland` with an X11 WM can make
  `xdg-desktop-portal`/toolkits choose Wayland screenshot/screencast paths; keep
  the value per existing contract but document the hybrid and gate capture until
  M5 (or keep `XDG_SESSION_TYPE=x11` until capture lands — open question §6).
- **Documentation**: add `--wayland` and `session.json{wayland:true}` to
  `docs/CLI.md` and the session/profile help; `dominox session --plan` shows
  the Wayland line and socket name. Unset/override host `WAYLAND_DISPLAY`,
  `XDG_ACTIVATION_TOKEN`, `GDK_SCALE` as today (`UNSET_ENV`).
- **`--wayland` missing-lib behaviour**: with vendored runtime the only missing
  case is a stripped release (`--features` without wayland) or dev fallback;
  session reports `off` and continues X11, never fatal.

### 3.4 Socket lifecycle, ownership, and FD boundary

- **No service socket, no manager activation.** The Wayland listener is created
  by the host inside the server process at
  `$XDG_RUNTIME_DIR/dominux-<display>-wayland` (SUBSYSTEMS §11: server-owned,
  no service socket). The manager/supervisor never creates, passes, or unlinks
  it; there are **no FDs carried across a service boundary** for Wayland
  (client FDs from shm/dmabuf/keymap/data pipes stay inside the server process).
- **Socket name**: keep `dominux-<display>-wayland`; one formula shared by
  `src/wayland/index.js` (`wayland_socket_name`) and
  `tools/session/env.js` (`wayland_display`); `WAYLAND_DISPLAY` is the basename.
  The server's `$XDG_RUNTIME_DIR` must equal the apps' runtime root
  (`tools/cli/session.js` already exports it to the server when Wayland is
  active).
- **Ownership**: SUBSYSTEMS §11 says server user. In the `dominux dm` graphical
  path the server runs as root; the server must create/chown the socket for the
  session user (bind then `fchownat`/`chmod` with the session uid/gid supplied
  by the coordinator, or drop credentials for socket creation). The socket must
  be connectable by the session user only (0600/0660, directory 0700).
- **Stale cleanup**: before bind, follow SUBSYSTEMS §6.6 semantics for the
  server-owned path: if a socket exists and `connect()` fails with
  `ECONNREFUSED`, unlink and bind; if live, report `start-failed`/existing owner
  (do not steal); if a non-socket file occupies the path, fail with a clear
  log; unlink on clean stop.
- **No migration/restart of the socket across processes** this round:
  `docs/MIGRATION.md` keeps Wayland warm-reconnect; per-client X records (below)
  are the only preparation.

### 3.5 Module boundary contract

- **Single FFI adapter**: `src/backend/wlhost.js` (ADR-0003 §2, AGENTS.md
  `src/backend/*` is the only place calling `rt:ffi`). It owns:
  - the `dxwl_*` symbol table (names + exact signatures mirroring
    `native/wayland/wayland.h`),
  - library path resolution through the shared `open_native('libdominux-wl.so.1')`
    helper (`DOMINUX_WL` for tests/dev, then installed `versions/<v>/lib/`,
    then dev candidates; replaces duplicated loaders in `display.js` and
    `surface.js`),
  - `dxwl_abi()` check, missing-symbol handling, `dxwl_error()` readout,
  - event ring drain/copy (`readMemory` of the fixed event record + extra
    payload) and acknowledgement,
  - degradation to `null`/`Error` on `DXWL_NO_LIB`, missing library or missing
    symbol.
- **Module handle**: `src/wayland/host.js` wraps the adapter into the existing
  `open_display`-shaped handle (`{ fd, socket, dispatch, stop, call, ... }`) and
  owns the JS event batch/queue and command wrappers; no `rt:ffi` import here.
- **Entry point**: `src/wayland/index.js` `open_wayland(state, config)` is the
  only entry and returns `null` or `{ fd, dispatch, present, stop, seat, data,
  status }`; it is the boundary `src/server/loop.js` drives. It reports status
  back to `state` for the inproc catalog (`started`, `abi`, `socket`, `reason`)
  and installs `state.waylandKeymapRefresh`.
- **Shared state stays explicit**: `state.waylandSurfaces`, `state.waylandSeat`,
  `state.waylandCommands`, `state.waylandDisplay`/`state.wayland` status record;
  no other module touches host internals.
- **Cleanup of AGENTS violations**: remove duplicate `candidates_of`/
  `open_library` in `src/wayland/display.js` and `surface.js`; `display.js` is
  replaced by `host.js`; no `rt:ffi` outside `src/backend/wlhost.js`.

---

## 4. Native packaging, ABI and layering (ADR-0002/0003, VENDORING)

### 4.1 Vendored runtime (rung c)

Per VENDORING §2.1, waylandX uses rung **c**:

- **`native/vendor/wayland/`**: vendored `libwayland-server` (MIT/Expat) at the
  pinned version matching the protocol XMLs (1.26.x). Contains pinned upstream
  server sources/headers + `wayland-server-protocol.h`/core protocol generated
  files, `wayland.xml`, `LICENSE`, `SOURCE` (URL, tag, tarball SHA-256),
  `README.md` (rung, included/excluded files, why), `PATCHES/` if any.
  Built into `native/build/libwayland-server.a` with
  `-fPIC -fvisibility=hidden` and deterministic `ar rcsD`.
- **`native/vendor/libffi/`**: vendored `libffi` (MIT, `verify` pinned license
  in `SOURCE`/`LICENSE`) x86_64-linux subset or full pinned source; built into
  `native/build/libffi.a` with hidden visibility. libffi is required by
  libwayland-server request marshalling; no system `libffi.so.8` remains a
  runtime dependency of the release.
- **`native/vendor/manifest.json`**: machine-readable entries for both
  (version, URL, SHA-256, SPDX, rung, files, exclusions).
- **Notices**: `THIRD_PARTY_NOTICES.md` rows for wayland, libffi, protocol XMLs;
  copy vendor `LICENSE`/`SOURCE` into the release stage; `scripts/license-check.sh`
  validates.
- **`libwayland-client` is not needed in the server binary** (VENDORING §2.1);
  real-client tests are external tools only.
- **xkbcommon stays rung e**: continue `src/backend/xkb-ffi.js`
  `dlopen("libxkbcommon.so.0")` with builtin-layout fallback; keymap data in
  `/usr/share/X11/xkb` remains external; do not break fallback.

### 4.2 Build mechanics (`native/Makefile`)

- Move to the VENDORING §4.1 layout: `native/wayland/` feature sources,
  `native/vendor/`, `native/protocol/`, `native/libs.manifest`,
  `native/budget.json`, `native/build/` for outputs; update `.gitignore`,
  `make clean`.
- Feature flags per VENDORING §4.2:
  `FEATURE_CFLAGS = -O2 -fPIC -fvisibility=hidden -ffunction-sections
  -fdata-sections -fno-ident -ffile-prefix-map=... -fdebug-prefix-map=...
  -Wall -Wextra -Werror`;
  `FEATURE_LDFLAGS = -shared -Wl,-soname,libdominux-wl.so.1
  -Wl,--exclude-libs,ALL -Wl,--gc-sections -Wl,-z,defs -Wl,-z,relro,-z,now
  -Wl,--build-id=sha1 -Wl,--version-script=native/wayland/wayland.map`.
- `native/wayland/wayland.map`: `{ global: dxwl_*; local: *; };` hides
  `wp_presentation_interface`, `dxwl_api`, `dxwl_iface_*`, vendor symbols and
  all data symbols. Link vendor `.a`s with `--exclude-libs,ALL`; use
  `-Wl,-Bsymbolic` if vendor self-references collide.
- `FEATURES ?= wayland ...`; `make all` builds base + wayland; a missing build
  dep skips wayland with a clear message (base never fails).
- **Dev-only system fallback**: explicit build flag
  `WL_SYSTEM_WAYLAND ?= 0` (default 0 = vendored). `make -C native
  WL_SYSTEM_WAYLAND=1` compiles `native/wayland/wl_sys.c` (checked `dlopen`/
  `dlsym` table for `libwayland-server.so.0`, `RTLD_LOCAL`, returning
  `DXWL_NO_LIB`/`-1` when absent) and skips the vendor `.a`s. Release builds
  use the default and `audit-native.sh` rejects `WL_SYSTEM_WAYLAND=1` artifacts
  (no `libwayland`/`libffi` NEEDED, no system loader symbols). No release-time
  system `dlopen` default.
- Build targets: `check-exports`, `check-needed`, `size-report`,
  `vendor-verify`; strip release `.so`s; `SOURCE_DATE_EPOCH` exported from
  `scripts/build-release.sh`; outputs reproducible.
- `libs.manifest` entry:

```
libdominux-wl.so.1  libdominux-wl.so  wayland  static  no  dxwl_*
```

  with SHA-256, license/SPDX, vendor source hashes; drives staging,
  `tools/cli/layout.js` `open_native()`, install, doctor, verify. `NATIVE_LIBS`
  hardcoding in `layout.js` is removed; doctor checks all `.so`s, hashes and
  `readelf -d` NEEDED allowlist.
- **Budget**: `libdominux-wl.so.1` ≤ 512 KiB stripped including vendored
  wayland-server + libffi (VENDORING §6, `native/budget.json`); release stage
  records sizes/stripped/needed/exports/sha in `audit.log`. If the combined
  size exceeds 512 KiB after strip/gc-sections, revisit (open question §6) —
  do not silently raise the budget.

### 4.3 Native file split and generated protocol list

`native/wayland.c` (3,395 lines) is split under `native/wayland/` (the
`native/wl/*.c` split in the plan; one concern per file, ≤ ~400 lines):

| File | Contents |
| --- | --- |
| `wayland.h` | public `dxwl_*` ABI (complete contract; no vendor headers) |
| `wl_internal.h` | host/object structs, ids, constants, shared helpers |
| `wl_abi.c` | exported `dxwl_*` entry points; id→object lookup; ABI/error |
| `wl_host.c` | lifecycle (`start/subscribe/socket/fd/dispatch/flush/stop`), clients, globals, event queue/ack, socket path/ownership |
| `wl_surface.c` | compositor, surface, region, callbacks/frames, surface state/damage/viewport/buffer-scale, lifetime |
| `wl_subsurface.c` | subcompositor/subsurface (sync/desync, place above/below, parent/child) |
| `wl_buffer.c` | shm, shm_pool (resize/refs/bounds), wl_buffer, copy/plane access, format tables |
| `wl_dmabuf.c` | linux-dmabuf params/buffer/feedback, planes/modifiers, syncobj |
| `wl_seat.c` | seat/keyboard/pointer/touch, keymap memfd, repeat_info, focus (client id), seat commands |
| `wl_cursor.c` | cursor-role surfaces, set_cursor, cursor-shape |
| `wl_xdg.c` | xdg_wm_base/surface/toplevel, configure serials/states, decoration |
| `wl_popup.c` | xdg_popup placement/positioner math, grab, reposition, dismiss |
| `wl_output.c` | per-head outputs (add/update/remove), geometry/mode/scale/name, enter/leave |
| `wl_data.c` | data device manager/device/source/offer, selection broadcast, tokens |
| `wl_primary.c` | primary selection (zwp/gtk) |
| `wl_dnd.c` | start_drag, actions, drop/finish/cancel |
| `wl_text_input.c` | text-input-v3 + input-method (IME, OSK) |
| `wl_extra.c` | viewporter, fractional scale, presentation, xdg-output, activation, toplevel icon, idle, constraints/relative/gestures |
| `wl_capture.c` | image-copy-capture / screencopy (M5) |
| `wl_layer.c` | optional layer-shell (M5, config-gated) |
| `wl_sys.c` | dev-only system `dlopen` fallback (not linked when `WL_SYSTEM_WAYLAND=0`) |
| `wayland.map` | `global: dxwl_*; local: *;` |

`native/protocol/` keeps the pinned XML + generated `.c`/`.h`; generated files
are committed and regenerated only with the pinned `wayland-scanner` version
(no scanner required for release builds). Add:

- Stable: `presentation-time` (replaces the hand-written interface in
  `wayland.c` L48–81), `xdg-output-unstable-v1`, `xdg-activation-v1`,
  `cursor-shape-v1`, `ext-idle-notify-v1`, `linux-drm-syncobj-v1`,
  `xdg-toplevel-icon-v1`, `ext-image-copy-capture-v1`,
  `ext-image-capture-source-v1`, `xdg-dialog-v1` (if present in pinned
  wayland-protocols), `security-context-v1` (if Flatpak requires).
- Unstable: `idle-inhibit-unstable-v1`, `pointer-constraints-unstable-v1`,
  `relative-pointer-unstable-v1`, `pointer-gestures-unstable-v1`,
  `primary-selection-unstable-v1`, `gtk-primary-selection` (optional),
  `text-input-unstable-v3`, `input-method-unstable-v1`/`v2`,
  `tablet-v2` (only with tablet work).
- wlroots (MIT, pinned): `wlr-layer-shell-unstable-v1`,
  `wlr-screencopy-unstable-v1` (optional).

Each XML gets `LICENSE`/source provenance in `native/protocol/README.md`; all
pin the same Wayland/wayland-protocols version as the vendored server. With
vendored libwayland-server, core interface symbols resolve inside the `.so`;
generated protocol objects no longer need `-Dwl_surface_interface=dxwl_iface_*`
renames, and no vendor symbols are exported.

### 4.4 Flat `dxwl_*` ABI (ADR-0003)

`native/wayland/wayland.h` is the complete ABI contract (no vendor headers,
no exported data symbols, hidden visibility + version script). Add:

- `int dxwl_abi(void)` — starts at `2` for this spec; bump on any shared struct
  layout/signature change. Adapter rejects unknown versions with an `Error`
  (feature degrades; X11 continues).
- `const char *dxwl_error(void)` — host-owned text valid until next call.
- `DXWL_OK 0`, `DXWL_ERR -1`, `DXWL_NO_LIB -2` (existing), feature-specific
  negative codes; no `exit`/`abort` in library code; no unwinding across FFI.
- **Lifecycle/poll**: existing `dxwl_start(name)`, `dxwl_stop()`,
  `dxwl_fd()`, `dxwl_dispatch(timeout_ms)`, `dxwl_flush()`,
  `dxwl_socket()`; `dxwl_start` reads `XDG_RUNTIME_DIR` from env (worker/client
  env contract), creates/owns the socket with session-user ownership (§3.4).
- **Events / ring redesign**: replace the fixed 256-slot overwriting ring
  (`wayland.c:25, 294–304`) with a heap-grown ring of `dxwl_event` records
  (`DXWL_RING_INITIAL 256`, growth ×2, bounded `DXWL_RING_MAX` = 16,384) whose
  entries remain valid until JS acknowledges them. Keep the ADR-0003
  `dxwl_subscribe(cb, user)` trampoline pattern; C copies into the next ring
  slot before invoking the trampoline. Add:
  - `int dxwl_event_ack(int32_t count)` — JS acknowledges drained events;
  - `uint32_t dxwl_events_dropped(void)` — overflow count; when full, set a
    `DXWL_EV_OVERFLOW` marker instead of overwriting unread events;
  - `int dxwl_event_extra(int32_t index, void *buf, int32_t cap)` — copies
    variable payload (mime lists, damage rects, viewport/rects, strings) from
    a host-owned scratch area valid until the next call/dispatch; returns
    required length (no dangling pointers in events).
  - `dxwl_event` remains a fixed `int32_t`/`uint32_t`/`char[]` record; add
    `client` id field and bump `dxwl_abi()`; offsets mirrored in
    `src/wayland/events.js` and verified by `native/layout.c`.
  - Error surfacing: `DXWL_EV_ERROR` carries `client` + `object` + protocol
    code + message; host logs via JS; libwayland still sends the client error
    and disconnects only that client.
- **FD ownership (explicit in header)**: `-1` = none; `dxwl_buffer_fd` returns
  a `dup` owned by caller; `dxwl_data_read` returns the owned read end;
  event `fd` owned by receiver if `>= 0`; `dxwl_data_supply` takes bytes.
  **Fix the close-after-post defect**: any fd passed to
  `wl_resource_post_event`/`wl_*_send_*` (keymap memfd, data source `send`,
  offer receive, drag icon) is `dup`ed before posting and the duplicate is
  closed only after `wl_display_flush_clients` (maintain a close-after-flush
  list drained at the end of `dxwl_dispatch` and in `dxwl_flush`), because
  libwayland marshals the integer and sends in `sendmsg` on flush.
- **Commands** (all additive): existing `dxwl_configure`, `dxwl_frame_done`,
  `dxwl_presentation_done`, `dxwl_release_buffer`, `dxwl_close_surface`,
  `dxwl_output` (kept for compatibility; replaced by per-head
  `dxwl_output_add/update/remove`), `dxwl_decoration`, `dxwl_surface_scale`,
  `dxwl_keyboard_*`, `dxwl_pointer_*`, `dxwl_set_keymap`, `dxwl_data_*`,
  `dxwl_popup_done`. Add: `dxwl_surface_state` (buffer scale/transform,
  viewport src/dst, damage rects, input/opaque rects),
  `dxwl_configure_states` (states bitmask + bounds/capabilities),
  `dxwl_seat_add/update/remove`, `dxwl_keyboard_repeat`,
  `dxwl_output_enter/leave`, `dxwl_popup_rep`(reposition), popup grab/dismiss,
  `dxwl_cursor_shape`, `dxwl_primary_*`, `dxwl_dnd_*`, `dxwl_text_input_*`,
  `dxwl_idle_*`, `dxwl_activation_*`, `dxwl_icon_*`, `dxwl_ping(client/serial)`,
  `dxwl_capture_*`, `dxwl_layer_*` (if M5). Existing commands keep signatures
  (additive only); removals require a new ABI version branch in the adapter.
- **Layout verification**: extend `native/layout.c` with `offsetof`/`sizeof`
  for `dxwl_event` and any new shared record; JS offset tables
  (`src/wayland/events.js`) are compared in a pure test and `make layout`.
- **Threading**: all callbacks on main loop thread during `dxwl_dispatch`;
  no JS callbacks from worker threads; no blocking calls in FFI commands
  (move `dxwl_data_supply` to non-blocking + `dxwl_data_pump`/poll, or make
  the token pipe nonblocking and pump from JS tick).

### 4.5 JS adapter and module layout

Single native adapter: **`src/backend/wlhost.js`** (ADR-0003 §2; `src/backend/*`
is the only `rt:ffi` user per AGENTS.md), using the shared `open_native()`
resolver from `tools/cli/layout.js` manifest logic. `src/wayland/host.js`
wraps it; `src/wayland/*` never imports `rt:ffi`.

Target files (each ≤ ~200–250 lines; split `surface.js` 567 lines and
`data.js` 386 lines):

| File | Responsibility |
| --- | --- |
| `src/backend/wlhost.js` | the only dlopen/symbol/`dxwl_abi`/ring/error adapter |
| `src/wayland/index.js` | `open_wayland(state, config)` entry, status for inproc catalog, scale/keymap hooks |
| `src/wayland/host.js` | host handle (fd/socket/dispatch/flush/stop/call), event batch queue |
| `src/wayland/events.js` | `dxwl_event` decode/offsets + event type table |
| `src/wayland/surface.js` | surface registry, lifecycle, mapper dispatch |
| `src/wayland/window.js` | X window creation, title/app_id/size hints, WM props, per-client X records, EWMH helpers |
| `src/wayland/xdg.js` | xdg_surface/toplevel state, configure serials, WM↔xdg state mapping |
| `src/wayland/popup.js` | popup placement/constraint/grab/reposition/parent tracking |
| `src/wayland/subsurface.js` | subsurface roles, z-order, sync state |
| `src/wayland/paint.js` | backing, upload/copy, viewport/transform, damage, composition |
| `src/wayland/buffers.js` | buffer lifecycle/busy state, release deferral, import cache |
| `src/wayland/dmabuf.js` | plane import, multi-plane/modifier/feedback/sync |
| `src/wayland/outputs.js` | per-head outputs, enter/leave, preferred scale, xdg-output |
| `src/wayland/seat.js` | per-seat keyboard/pointer/touch focus, translation, constraints/relative/gestures, cursor |
| `src/wayland/keymap.js` | XKB text, repeat values |
| `src/wayland/frames.js` | frame clock/presentation deadlines (per-output aware) |
| `src/wayland/presentation.js` | wp_presentation encoding (+ sync_output/discarded) |
| `src/wayland/data.js` | data device/offer/source state, selection broadcast |
| `src/wayland/selection.js` | clipboard + primary selection bridging |
| `src/wayland/xfer.js` | pipe/INCR pump, non-blocking supply/read |
| `src/wayland/dnd.js` | drag source/target, XDND bridge |
| `src/wayland/cursor.js` | cursor surfaces/shape |
| `src/wayland/text_input.js` | text-input-v3/input-method |
| `src/wayland/capture.js` | capture protocols (M5) |

`src/wayland/display.js` is replaced by `host.js`; duplicate loader code
(`candidates_of`/`open_library` in both `display.js` and `surface.js`) is
deleted (DRY, net-negative).

### 4.6 Per-client X client records

Replace the single synthetic `waylandClient` (`surface.js:142–170`, `fd = -1`
in `state.clients`) with one server-owned X client record per `wl_client`
(keyed by `CLIENT_ADD`/`CLIENT_DEL` events or lazily on first surface), with
its own resource base/id (using the existing `state.nextClientId`/
`nextClientBase` conventions and `wayland` peer marker). Free the record and
its resources on client disconnect; windows are destroyed by `SURFACE_DEL`
first. This fixes ownership, `_NET_WM_PID` (from `wl_client_get_credentials`
or client uid), X-Resource visibility and future migration snapshots; the fake
fd `-1` record no longer participates in poll/flush (`loop.js`).

### 4.7 Mandatory tests and gates (VENDORING §7.2)

- **Exports**: `nm -D --defined-only libdominux-wl.so.1` only `dxwl_*`; no
  `wp_presentation_interface`, `dxwl_api`, `dxwl_iface_*`, vendor symbols or
  data symbols; expected ABI symbols present.
- **NEEDED**: `readelf -d`/`ldd` allowlist — only C runtime; no
  `libwayland-server`, `libffi` or other system link edges; `ldd` no `not found`.
- **Fallback**: bad `DOMINUX_WL`/missing feature `.so` → `null`/`Error`, no
  throw, server stays alive (extend `tests/wayland.test.js:110–116`); dev
  `WL_SYSTEM_WAYLAND=1` build returns `DXWL_NO_LIB` when the system library is
  absent.
- **Licenses**: `native/vendor/wayland/` and `native/vendor/libffi/` have
  `LICENSE` + `SOURCE` (URL/tarball SHA-256) + `README.md`; SPDX allowed;
  `THIRD_PARTY_NOTICES.md` rows and jsrex notices in release stage;
  `scripts/license-check.sh` passes.
- **Size**: `libdominux-wl.so.1` ≤ 512 KiB stripped (incl. vendored runtime)
  and recorded in `audit.log`; total embedded native `.so`s ≤ 4 MiB raw.
- **Reproducibility**: fixed `SOURCE_DATE_EPOCH` double build yields identical
  `.so` SHA-256; `--no-network` with pinned vendor sources; bundle ordering.
- **Layout**: `make -C native layout` matches JS offsets for `dxwl_event` and
  new records.
- **ABI**: adapter checks `dxwl_abi()`; old/missing ABI returns clear
  degradation/Error; additive-only check.
- **Manifest/staging/install/doctor**: fake version tree materializes/hashes
  `libdominux-wl.so.1` from `libs.manifest`; doctor reports present/missing/
  mismatch and optional deps; compiled install manifest verified.
- **Inproc parity**: catalog test (`tests/service-catalog.test.js`):
  `wayland` normalizes, `kind: 'inproc'`, `provides: ['wayland']`, no sockets,
  no worker, `status` derives `in-server`; `start`/`stop` → `not-managable`.

---

## 5. Milestones and acceptance tests

Common gates each milestone: `sh scripts/check.sh`, `jsrex test
'projects/dominux/tests/**/*.test.js'`, `make -C native` (incl. audit/size/
license/repro), `dominox session --plan` for X11 and `--wayland`. Pure tests
use fake hosts/recording commands; native integration tests (below) run under
`jsrex test` after `make -C native` and are skipped cleanly when the `.so` is
absent.

### M0 — Foundation: vendored runtime, ABI, boundary, baseline correctness

- Vendor `native/vendor/wayland/` + `native/vendor/libffi/`, deterministic
  `.a`s, `wayland.map`, hidden visibility, `libs.manifest`, `budget.json`,
  `audit-native.sh`/`license-check.sh`/`size-budget.sh`, `open_native()` in
  `layout.js` and `src/backend/wlhost.js`; split `native/wayland/` and
  `src/wayland/{host,surface,window,events,...}.js`.
- Flat `dxwl_*` ABI: `dxwl_abi()`, `dxwl_error()`, dynamic event ring + `ack` +
  `extra` + overflow marker, error records with client/object, fd dup +
  close-after-flush, non-blocking data supply, layout checks; remove duplicate
  loaders and stray exports.
- Fix P0 correctness: input gating/focus/scroll/repeat/frame/axis, cursor
  surface + `wp_cursor_shape_v1`, buffer_scale/transform/viewport/damage/input
  regions, logical↔pixel contract, shm resize/bounds/formats/commit
  coalescing, dmabuf ABGR/modifier/release/per-buffer cache, feedback
  `discarded`, close_surface deferral, surface role reset, client cleanup.
- `xdg_wm_base` v6 core (states, `configure_bounds`, `wm_capabilities`,
  `set_window_geometry`, size hints, parent/dialog, move/resize/maximize/
  fullscreen/minimize → i3 EWMH/ICCCM, positioner constraints).
- Outputs baseline: per-head `wl_output` v4 + enter/leave + compositor v6
  preferred scale + `xdg_output_v1`; initial output sync at `open_wayland`;
  RandR hooks.
- Inproc catalog entry + status; session env policy/`--wayland` docs; socket
  ownership/stale cleanup.
- Acceptance:
  - pure tests: `tests/wayland.test.js` (ABI/no-lib/events), new
    `tests/wayland-events-ring.test.js`, `tests/wayland-window.test.js`,
    `tests/wayland-seat.test.js` (gating/scroll/repeat/frame),
    `tests/wayland-surface.test.js` (scale/viewport/damage/release/deferral),
    `tests/wayland-outputs.test.js`, `tests/wayland-xdg.test.js`,
    `tests/wayland-catalog.test.js` (inproc record/status),
    `tests/session.test.js`/`wayland.test.js` (env policy),
    `tests/native-layout.test.js` (offsets/ABI); `tests/wayland-native.test.js`
    (loads `libdominux-wl.so.1` with temp `XDG_RUNTIME_DIR`, raw wire client
    creates surface/xdg_toplevel/commit, asserts events; keymap/pipe fd valid
    after flush; protocol error disconnects only the offending client).
  - gates: exports/NEEDED/size/license/repro/layout pass; `readelf -d` shows no
    libwayland/libffi NEEDED; `dominux doctor` native-libs/optional-deps rows.
  - real clients (headless/nested + hardware): `wayland-info`,
    `weston-simple-shm`, `wlframe-client.c`, foot/kitty typing, xterm focus
    isolation, GTK4 at 1×/1.5×/2×, `tests/wayland-*.test.js` all pass.

### M1 — Input, cursor, popup grab, primary selection, DnD

- Host/JS: `xdg_popup.grab` (keyboard/pointer grab, outside-click/Escape
  dismiss, `popup_done`, reposition/repositioned, parent tracking/restack);
  `zwp_primary_selection_v1` + gtk primary; `start_drag` full Wayland state
  machine + XDND bridge; `accept`/`set_actions`/`finish`/actions; cursor
  shape wiring; `wl_data_offer` mime streaming.
- Acceptance:
  - pure: `tests/wayland-popup.test.js` (positioner/constraint/grab/dismiss/
    parent move), `tests/wayland-selection.test.js`,
    `tests/wayland-dnd.test.js`, `tests/wayland-data.test.js` (mime stream,
    non-blocking chunks, primary); `tests/wayland-native.test.js` adds
    popup/grab/primary/drag sequences with raw wire client.
  - real clients: gtk4-demo menus/tooltips/comboboxes, Qt context menus,
    Chromium select dropdowns, foot/kitty right-click; `wl-copy`/`wl-paste`
    both directions incl. `--primary` and image/png; `xclip`↔GTK4;
    drag text/files GTK4↔xterm and Chromium↔GTK4.
  - cursor test app/cursor-shape probe on hardware.

### M2 — Outputs, scaling, multi-head

- Per-head outputs from active heads (`head-model` + RandR updates/hotplug),
  `xdg_output_v1`, surface enter/leave, preferred fractional scale = max over
  entered outputs, per-output integer scale/transform/refresh; per-output scale
  in `display.json`/`scale.js`; logical configure/paint conversion; surface
  tracking on window move; output removal; per-head presentation refresh (if
  per-head clocks exist; otherwise verify/extend).
- Acceptance:
  - pure: `tests/wayland-outputs.test.js` (head table → outputs, add/update/
    remove, enter/leave, per-output scale/refresh, xdg-output logical
    geometry, scale change re-configure); `tests/wayland-scale.test.js`
    updated for per-output; native client asserts output events.
  - real clients: `wayland-info` shows each RandR head (name/mm/mode refresh),
    xrandr hotplug/add/remove updates outputs and surface enter; GTK4/Qt/
    Chromium/Firefox on two heads with different scales (1.0/1.25/1.5/2.0);
    wlframe-client rate matches per head.

### M3 — IME / text-input, XKB/repeat, activation, icons, idle

- `text-input-unstable-v3` + `input-method-v1/v2` (+ input panel/virtual
  keyboard for OSK), IME routing state; `repeat_info` from XKB repeat;
  keymap refresh + runtime layout switching (when XKB GetKbdByName lands);
  `xdg_activation_v1`; `xdg_toplevel_icon_v1` → `_NET_WM_ICON`;
  `wp_idle_inhibit_v1` + `ext_idle_notify_v1` with poll deadlines.
- Acceptance:
  - pure: `tests/wayland-text-input.test.js` (state machine, preedit/commit,
    surrounding text, cursor rect), `tests/wayland-keymap.test.js` (repeat
    info, keymap refresh, group/modifiers), `tests/wayland-activation.test.js`,
    `tests/wayland-icon.test.js` (`_NET_WM_ICON` output), `tests/wayland-idle.test.js`
    (deadline/inhibit), native client text-input handshake.
  - real clients: fcitx5/ibus typing pinyin/Japanese into gtk4-demo, kitty,
    Chromium (candidate popup); xset r rate updates repeat_info; launcher
    activation; window icons visible in i3/rofi/bar; browser fullscreen video
    inhibits idle; `setxkbmap`/XKB change updates Wayland keymap.

### M4 — Games/media: constraints, relative pointer, gestures, dmabuf, presentation, touch

- `zwp_pointer_constraints_v1`, `zwp_relative_pointer_v1`,
  `zwp_pointer_gestures_v1`; dmabuf v4/v5 feedback + multi-plane + real
  formats/modifiers (Vulkan-derived) + explicit sync (`linux-drm-syncobj-v1`);
  per-buffer import/release fences; per-output presentation
  `sync_output`/`discarded`; touch (`wl_touch`) with seat capabilities.
- Acceptance:
  - pure: `tests/wayland-constraints.test.js`,
    `tests/wayland-dmabuf.test.js` (plane tables, feedback tranches, modifier
    filtering, syncobj, release ordering), `tests/wayland-presentation.test.js`,
    `tests/wayland-touch.test.js`; native client dmabuf feedback/sync handshake.
  - real clients: SDL2 Wayland mouselook (`supertuxkart`/SDL sample),
    `weston-simple-dmabuf-egl`, mpv `--vo=gpu --gpu-context=wayland`,
    Chromium Ozone-Wayland video/WebGL, Firefox, mixed-refresh heads pacing,
    touchscreen GTK4.

### M5 — Capture, layer-shell decision, portal coordination, full matrix

- `ext_image_copy_capture_v1` + sources (output/foreign toplevel) on server
  readback; optional `zwlr_screencopy`; optional config-gated
  `zwlr_layer_shell_v1` (OR windows + struts, no i3 conflict); optional
  `security-context-v1`/`xdg_dialog_v1` if needed; portal backend decision
  documented (external `portal` service vs later worker); capture integration
  with `dominux` tooling; full real-client matrix script/hardware run.
- Acceptance:
  - pure: `tests/wayland-capture.test.js` (source/capture state, frame param
    negotiation, dmabuf/shm copy), `tests/wayland-layer.test.js` (anchor/zone/
    strut mapping, input interactivity), `tests/wayland-security.test.js` if
    added; native client capture sequence.
  - real clients: screenshot/capture tools (`slurp`/`grim` if layer-shell +
    screencopy enabled, or a minimal capture client), browser screen share with
    portal+PipeWire (document external dependency), `mako`/`fuzzel` with
    layer-shell config on, full matrix of §2 clients passes on hardware; X11
    parity and i3 window tree unchanged.

---

## 6. Risks, open questions, out of scope

### Risks

1. **512 KiB budget** for `libdominux-wl.so.1` with vendored libwayland-server
   + libffi + all protocol objects + new protocol code: measure stripped size
   early in M0; use `-Os`, hidden visibility, `--gc-sections`, drop unused
   protocol objects per feature selection, and exclude upstream tests/tools.
   Exceeding the cap requires a documented exception in `native/budget.json`,
   not a silent raise.
2. **Vendored libwayland-server/libffi CVE and version pin**: track upstream
   security fixes in `native/vendor/<lib>/README.md`; pinned source SHA-256 and
   `scripts/vendor.sh --verify`; protocol XMLs pinned to the same Wayland
   version.
3. **Dev system-dlopen divergence**: `WL_SYSTEM_WAYLAND=1` may behave
   differently across host libwayland versions (missing newer symbols such as
   `wl_display_set_default_max_buffer_size` or `wl_client_set_max_buffer_size`);
   checked table returns `NO_LIB`/error for missing optional symbols; all tests
   run against the vendored build in release checks.
4. **libffi closure/trampoline constraints**: verify libwayland-server 1.26
   uses only `ffi_call` (no `ffi_closure` executable trampolines) or that the
   vendored libffi build handles them; no JIT/W^X assumptions.
5. **Socket ownership in DM/root path** (§3.4): coordinator must pass the
   session uid/gid or the server must not run as root for the session; adding
   an env/CLI channel is a coordinator change (`tools/cli/session.js`,
   `tools/dm/*`) that must be coordinated with SUBSYSTEMS §11 ("server user").
6. **Per-client X records** change existing tests (`wayland-surface.test.js`
   assumes one synthetic client) and migration snapshot fields; ensure
   `nextClientId`/resource bases and `free_client`/reap paths are exercised.
7. **Event ring ack contract**: JS must ack exactly drained events; a missed ack
   stalls the ring (bounded `DXWL_RING_MAX`, overflow marker). Test overflow,
   multi-dispatch accumulation, and re-entrant command calls.
8. **fd dup/close-after-flush**: relies on libwayland 1.26 `wl_closure`
   marshalling behavior; verify with strace/fd-reuse test and keep a flush
   queue for both `dxwl_dispatch` and `dxwl_flush` paths.
9. **libwayland dispatch budget**: `wl_event_loop_dispatch(0)` processes all
   pending client requests with no per-client cap; a commit-flood client can
   stall a tick. Bound via `wl_client_set_max_buffer_size`/default max buffer
   and/or gate dispatch on POLLIN; if insufficient, document a future custom
   dispatch loop (not option C this round).
10. **xdg-shell version requirement of toolkits**: advertise v6 after
    implementing it; verify GTK4/Qt6/Chromium/Firefox minimums and
    `configure_bounds`/state combinations; v7 XML pin may require bumping the
    global later (additive ABI).
11. **Scale/geometry conversion**: unifying logical and physical sizes touches
    configure, paint, pointer coordinates, popup placement, size hints and
    subsurface clip; test at 0.75/1.0/1.25/1.5/2.0 before enabling per-head
    scale. Magnify view (`CLIENT_SCALE` in `scale.js`) must not double-scale.
12. **Per-head vblank/refresh**: verify whether `backend/vblank.js`/`head-flip.js`
    maintain per-head clocks; if primary-only, M2/M4 need per-head clock
    records and `wp_presentation` output mapping.
13. **dmabuf on real drivers**: advertising only LINEAR is slow and some
    clients try tiled modifiers; feedback + real modifier enumeration fixes
    this but failures must not drop frames silently. YUV/NV12 needs a Vulkan
    conversion path or must not be advertised. Explicit sync needs timeline
    syncobj support in the renderer/present fence code.
14. **Hybrid session/portal**: `XDG_SESSION_TYPE=wayland` with X11 WM can route
    portals/screenshot/screencast to Wayland paths before capture/portal
    support exists; decide env value and document; Flatpak may require
    `security-context-v1` or portal backend.
15. **Layer-shell conflict**: mapping layer surfaces to OR X windows + struts
    must not break i3/bar or grab input globally; keep config-gated and off by
    default; wlroots tools (`slurp`/`grim`) may still require `wlr-screencopy`
    rather than `ext-image-copy-capture`.
16. **XKB data external**: system `libxkbcommon` + `/usr/share/X11/xkb` remain
    rung e; minimal images fall back to builtin keymap; Wayland keymap refresh
    on layout switch depends on the XKB roadmap item.
17. **Migration**: `docs/MIGRATION.md` keeps Wayland warm-reconnect; per-client
    X records help later snapshots, but live Wayland connection migration is out
    of scope and must not be claimed.

### Open questions

- Exact vendored libffi subset/build flags and resulting stripped size against
  the 512 KiB cap; whether any protocol object should be optional per
  `--features`/protocol set (e.g., layer-shell/screencopy).
- Whether `XDG_SESSION_TYPE` should be `wayland` at M0 or only after
  capture/portal (M5); and whether user apps get Wayland-preferring env by
  default or via profile app opt-in (`waylandApps`).
- How the DM/root server learns the session uid/gid for socket ownership
  (`DOMINUX_SESSION_UID`/`--attach` handoff vs server running as user).
- Whether `xdg_wm_base` should advertise v7 (XML pin) or v6 until a client
  needs v7 additions; same for `wl_output` v4 vs v5 and `wl_compositor` v6.
- Minimum toolkit versions to gate acceptance (GTK4/Qt6/Chromium/Firefox on the
  target distros) and whether any require `xdg_dialog_v1`/`xdg_toplevel_icon`.
- Whether `ext_idle_notify_v1` should integrate with an X screen-saver/DPMS
  path (currently no idle/DPMS server implementation found in `src/`).
- Whether to add `wlr-screencopy` only for tooling compatibility or require
  `ext-image-copy-capture` everywhere; portal backend ownership (external
  `portal` service vs future dominux portal worker).
- Whether Flatpak/Electron sandboxes require `security-context-v1`; if so,
  decide the (minimal) trust model, since dominux has no X sandboxing.

### Out of scope

- A nested Wayland compositor, XWayland, or live Wayland connection migration.
- GPU/Wayland process isolation and a surface-sink IPC service process
  (ADR-0001: wayland stays inproc this round).
- Client-side security sandboxing beyond any minimal `security-context-v1`
  compatibility decision.
- Replacing libwayland-server with an own wire implementation (option C); the
  vendored MIT runtime is the chosen rung (VENDORING §2.1).
- A full XDG desktop portal implementation; portals remain the external
  `portal` session component (capture protocols are in scope, the portal
  daemon/backend is not unless split out later).

---

## Milestone checklist

### M0 — Foundation

- [ ] Vendor pinned `libwayland-server` + `libffi` under `native/vendor/{wayland,libffi}/` with `SOURCE`, `LICENSE`, `README.md`, `PATCHES/` and `native/vendor/manifest.json`; update `THIRD_PARTY_NOTICES.md` and license checks
- [ ] Add `native/wayland/` split (`wayland.h`, `wl_internal.h`, `wl_abi.c`, `wl_host.c`, `wl_surface.c`, `wl_subsurface.c`, `wl_buffer.c`, `wl_dmabuf.c`, `wl_seat.c`, `wl_cursor.c`, `wl_xdg.c`, `wl_popup.c`, `wl_output.c`, `wl_data.c`, `wl_primary.c`, `wl_dnd.c`, `wl_text_input.c`, `wl_extra.c`, `wl_capture.c`, `wl_layer.c`, `wl_sys.c`) and `wayland.map`
- [ ] Build `libdominux-wl.so.1` with hidden visibility, version script, SONAME, `-z defs`, `--gc-sections`, deterministic vendor `.a`s, strip; add `native/libs.manifest`, `native/budget.json` (≤512 KiB stripped), `make check-exports/check-needed/size-report/vendor-verify`
- [ ] Add dev-only `WL_SYSTEM_WAYLAND=1` checked `dlopen` build flag (not release default); audit rejects system `libwayland`/`libffi` NEEDED
- [ ] Add `dxwl_abi()`/`dxwl_error()`, dynamic event ring with `dxwl_event_ack`/`dxwl_events_dropped`/overflow marker/`dxwl_event_extra`, client/object ids in error events, fd dup + close-after-flush queue, non-blocking data supply, layout checks in `native/layout.c`
- [ ] Move FFI to single adapter `src/backend/wlhost.js` with shared `open_native()` resolver, `dxwl_abi` check and graceful `null`/`Error`; replace `src/wayland/display.js` with `host.js`, remove duplicate loaders and `rt:ffi` from `src/wayland/*`
- [ ] Split JS into `src/wayland/{host,surface,window,events,xdg,popup,subsurface,paint,buffers,dmabuf,outputs,seat,keymap,frames,presentation,data,selection,xfer,dnd,cursor,text_input,capture}.js` and replace single synthetic X client with per-`wl_client` X client records
- [ ] Fix input gating/focus/scroll/repeat_info/frame/axis/pointer-window routing, cursor-role surfaces + `wp_cursor_shape_v1`, buffer scale/transform/viewport/damage/input regions, logical↔pixel conversion, shm resize/bounds/formats/commit coalescing, dmabuf ABGR/modifier/release/per-buffer cache, feedback `discarded`, close_surface deferral, surface role reset, client cleanup
- [ ] Advertise `xdg_wm_base` v6 core: states (`ACTIVATED`/`TILED_*`/`SUSPENDED`/`MAXIMIZED`/`FULLSCREEN`), `configure_bounds`, `wm_capabilities`, serial validation, `set_window_geometry`, size hints, parent/dialog props, positioner constraints, EWMH/ICCCM move/resize/maximize/fullscreen/minimize mapping to i3
- [ ] Add per-head `wl_output` v4 (name/description/make/model/mm/x/y/refresh/scale/transform), `wl_surface.enter/leave`, compositor v6 preferred buffer scale/transform, `xdg_output_v1`; initial output sync at `open_wayland`; RandR hooks
- [ ] Add inproc `wayland` catalog entry (`kind: 'inproc'`, `provides: ['wayland']`, no sockets/worker), status derivation (`in-server`, active iff server Wayland enabled and library resolved), `not-managable` lifecycle, plan output
- [ ] Update session env policy (X11 forcing for WM/tools, Wayland-preferring or opt-in for apps, `WAYLAND_DISPLAY`/`XDG_SESSION_TYPE`), socket ownership for server user/dm path, stale socket cleanup, document `--wayland`/`session.json{wayland:true}` in `docs/CLI.md`
- [ ] Tests: extend/add `tests/wayland-{events-ring,window,seat,surface,outputs,xdg,catalog}.test.js`, `tests/wayland-native.test.js` (raw wire client against `libdominux-wl.so.1`, fd flush/keymap validity, per-client disconnect), `tests/session.test.js`/`wayland.test.js` env, layout/ABI/fallback/exports/NEEDED/license/size/repro gates

### M1 — Input, cursor, popup grab, primary selection, DnD

- [ ] Implement `xdg_popup.grab` (keyboard/pointer grab, outside-click/Escape dismiss, `popup_done` once, reposition/repositioned, parent-move/restack tracking, hide on parent unmap)
- [ ] Implement `zwp_primary_selection_v1` and `gtk_primary_selection` on both sides; bridge X `PRIMARY` through shared transfer machinery; stream full mime lists (no 255-byte truncation/overwrite); non-blocking chunked supply/read
- [ ] Implement `wl_data_device.start_drag` state machine (source/icon, enter/motion/leave/drop, accept/actions/finish, dnd_drop_performed/finished/cancel) and XDND bridge for X↔Wayland drags
- [ ] Wire cursor shape/hotspot rendering and cursor-surface role through seat/cursor modules
- [ ] Tests: `tests/wayland-{popup,selection,dnd,data}.test.js`; native client popup/grab/primary/drag sequences; real clients gtk4-demo menus, Qt menus, Chromium dropdowns, foot/kitty contexts, `wl-copy`/`wl-paste` both directions incl. `--primary` and `image/png`, xclip↔GTK4, GTK4↔xterm/Chromium DnD

### M2 — Outputs, scaling, multi-head

- [ ] Map active RandR heads (`state.backend.heads`) to per-head `wl_output` globals with real name/mm/mode refresh/scale/transform; emit add/update/remove on RandR configure/hotplug/rescan
- [ ] Implement `wl_surface.enter/leave`, `xdg_output_v1`, per-surface `preferred_scale` = max over entered outputs, per-output fractional scale config in `display.json`/`scale.js`, configure re-send on scale change
- [ ] Convert all geometry (configure, paint/viewport, pointer coords, popup placement, subsurface/size hints) through logical↔physical scale; fix downscale clamp; verify magnify mode `CLIENT_SCALE`
- [ ] Per-output presentation refresh/`sync_output` (verify/extend per-head vblank clock); update frame deadlines per output
- [ ] Tests: `tests/wayland-outputs.test.js`, updated `tests/wayland-scale.test.js`, native output/enter/leave client; real clients `wayland-info`, xrandr hotplug, GTK4/Qt/Chromium/Firefox on two heads at 1.0/1.25/1.5/2.0, wlframe-client per head

### M3 — IME/text-input, XKB/repeat, activation, icons, idle

- [ ] Add `text-input-unstable-v3` + `input-method-v1/v2` (+ input panel/virtual keyboard) host ABI and `src/wayland/text_input.js`; route IME state/preedit/commit/cursor rect
- [ ] Send `wl_keyboard.repeat_info` from XKB repeat, stop synthetic X repeat to Wayland, propagate keymap refresh and group/modifiers per seat; support runtime layout switch when XKB roadmap lands
- [ ] Add `xdg_activation_v1` tokens/focus mapping, `xdg_toplevel_icon_v1` → `_NET_WM_ICON`, `wp_idle_inhibit_v1` + `ext_idle_notify_v1` with poll deadlines
- [ ] Tests: `tests/wayland-{text-input,keymap,activation,icon,idle}.test.js`, native text-input handshake; real clients fcitx5/ibus in gtk4-demo/kitty/Chromium, xset repeat rate, launcher activation, icons in i3/rofi/bar, fullscreen video idle inhibit

### M4 — Games/media: constraints, relative pointer, gestures, dmabuf, presentation, touch

- [ ] Implement `zwp_pointer_constraints_v1`, `zwp_relative_pointer_v1`, `zwp_pointer_gestures_v1` and map X grabs/warp/evdev relative deltas/touchpad gestures
- [ ] Extend dmabuf to v4/v5 feedback (tranches, main device, Vulkan-derived formats/modifiers), multi-plane, XBGR/ABGR/RGB10A2, safe modifier handling, per-buffer import cache, explicit sync `linux-drm-syncobj-v1`, release tied to present fences/flip completion
- [ ] Implement per-output `wp_presentation` `sync_output`/`discarded`, frame-callback/presentation correctness for superseded frames, per-head clocks
- [ ] Implement `wl_seat.get_touch`/`wl_touch` + capabilities/hotplug (with XI2 touch work), per-seat resources
- [ ] Tests: `tests/wayland-{constraints,dmabuf,presentation,touch}.test.js`, native dmabuf feedback/sync handshake; real clients SDL2 Wayland mouselook, `weston-simple-dmabuf-egl`, mpv Wayland, Chromium Ozone-Wayland video/WebGL, Firefox, mixed-refresh heads, touchscreen GTK4

### M5 — Capture, layer-shell decision, portal coordination, full matrix

- [ ] Implement `ext_image_copy_capture_v1` + sources (output/foreign toplevel) over server readback (and optional `wlr-screencopy` for tools); add capture ABI/JS and tests
- [ ] Evaluate and, if enabled, implement config-gated `zwlr_layer_shell_v1` mapping layers/anchors/exclusive zone/margins to OR X windows + struts without breaking i3/bar
- [ ] Decide `security-context-v1`/`xdg_dialog_v1`/`ext-foreign-toplevel` scope and portal backend ownership (external `portal` service vs later worker); document
- [ ] Full real-client matrix script/hardware run (GTK4, Qt6, Chromium/Electron, Firefox, foot/kitty/alacritty, mpv, wl-clipboard, capture/layer tools, OBS X11 vs Wayland) and update `docs/WAYLAND.md`/`native/README.md`/`docs/CLI.md`
- [ ] Tests: `tests/wayland-{capture,layer}.test.js` (+ security if added), native capture client; screenshot/capture tools, portal+PipeWire screencast check, layer tools with config on, X11/i3 parity checks
