# MULTISEAT-MESH — multicursor, multiseat/multiuser and simple mesh

- Status: proposed
- Date: 2026-12-27
- Consumes: [`../adr/ADR-0001-subsystem-isolation.md`](../adr/ADR-0001-subsystem-isolation.md), [`../adr/ADR-0002-vendoring-and-bundling.md`](../adr/ADR-0002-vendoring-and-bundling.md), [`../adr/ADR-0003-native-abi-layering.md`](../adr/ADR-0003-native-abi-layering.md), [`./SUBSYSTEMS.md`](./SUBSYSTEMS.md), [`./VENDORING.md`](./VENDORING.md)
- Binds: `js/rt/x11/*`, `src/server/*`, `src/backend/*`, `src/seat/*`, `src/subsystems/mesh/*`, `src/mesh/*`, `tools/dm/*`, `tools/cli/{seat,mesh,session}.js`, `tools/seat/*`, `tools/service/catalog/mesh.js`, `tools/dominux.js`, `scripts/standalone.js`, `native/dominux_shim.{c,h}`, `src/backend/shim.js`, `docs/{CLI,VT,ARCHITECTURE,NETWORK,BACKEND}.md`

This spec fixes the implementation of three interlocking features:

1. **Part A — multicursor/MPX** inside one X server.
2. **Part B — multiseat/multiuser** as session-per-seat server instances.
3. **Part C — mesh** as the one new user-scope service: a rootless window proxy over direct TCP on an existing WireGuard/Tailscale/LAN network.

The foundations win where the earlier draft differed:

- Multiseat is **session-per-seat**, not a multiseat daemon and not N X screens in one server.
- `mesh` is the **only new user-scope service/catalog worker**; it is not a separate ad-hoc daemon and not a browser/WebRTC product.
- No libudev, no Avahi, no libsystemd, no TailRemote, no userspace WireGuard crypto stack.
- No new feature `.so` is required for this feature. All kernel work stays in the base shim as syscall-level `dx_*` wrappers; everything else is JS over `rt:x11`, `rt:net` and the existing `src/dbus` client. If a feature-specific native library becomes necessary later, it follows ADR-0003 and the ≤ 512 KiB cap.

---

## 1. Current-state findings

### 1.1 Multicursor/MPX assumptions

| File(s) | Finding |
| --- | --- |
| `projects/dominux/src/server/input.js` | One `state.input.pointer`, one `state.input.keyboard`, one `keysDown`, one `repeatTimers`, one `scrollValues`, one `grabs`. Default devices are hardcoded IDs `2`/`3` (masters) and `4`/`5` (slaves). `pointer_window()`, `warp()`, `set_focus()`, `sync_pointer_cursor()`, `state_mask()`, `keyboard_mods()`, `FOCUS_WINDOW()` all use those globals. |
| `projects/dominux/src/server/devices.js` | `attach_evdev()` always attaches keyboards to master `3` and pointers to master `2`. `device_source()` uses cached `evdev.xiMasterId`; `XIChangeHierarchy.AttachSlave` changes `slave.attachment` without updating the cached source master. |
| `js/rt/x11/server/grabs.js` | One `create_grabs()` object holds passive arrays plus one active pointer, one active keyboard, one button/key replay slot, one frozen queue and one keyboard frozen queue. `grab_pointer()`/`grab_keyboard()` reject a second client with `AlreadyGrabbed`; `event_fields()` reads the global pointer; `clamp_to_confine()` reads the global pointer. |
| `js/rt/x11/server/core/input.js` | `QueryPointer`, `WarpPointer`, `SetInputFocus`, `GetInputFocus`, `QueryKeymap` all use the singleton pointer/keyboard. `apply_focus()` writes one focus. |
| `js/rt/x11/server/core/pointer-focus.js` | Crossing state is one `state.input.pointer.path`/`window`; `active_grab_window()` reads `state.input.grabs.pointer`; crossing plan uses one pointer coordinate. |
| `js/rt/x11/server/ext/xinput.js` | `XIQueryPointer` discards `deviceid`; `XIWarpPointer` validates the device but warps the global pointer; `XIChangeCursor` stores only `state.xiCursor` and never applies a cursor; `XISetFocus`/`XIGetFocus` ignore `deviceid`; `XIGrabDevice`/`XIUngrabDevice`/`XIAllowEvents` use global grab/freeze state; `XISetClientPointer` writes a map that core handlers never read; `XIGetClientPointer` writes `u32(deviceid)` rather than the XI2 reply layout (`set` byte, pad, `deviceid` u16). |
| `js/rt/x11/server/ext/xinput-hierarchy.js` | `AddMaster` creates two device records but no live master state; `RemoveMaster` reattaches slaves but does not clean grabs, focus, freeze queues, cursor or repeat state for the removed pair. |
| `js/rt/x11/server/ext/xinput-device.js` | Initial core master pair does not set explicit `paired` IDs; `paired_master()` falls back to the first master of the other type, which becomes ambiguous with several masters. |
| `js/rt/x11/server/ext/xtest.js` | The trailing `deviceid` byte of `XTestFakeInput` is skipped; all synthetic input goes to the core pair. |
| `js/rt/x11/server/ext/xfixes.js` | `CreatePointerBarrier` stores only the barrier ID; geometry, directions and device list are discarded. `XIBarrierReleasePointer` is not routed by `ext/xinput.js`. |
| `js/rt/x11/server/ext/xfixes-cursor.js` | `GetCursorImage`/`GetCursorImageAndName` serialize one `state.cursorPixels` and one `state.input.pointer`; serial state is global. |
| `projects/dominux/src/backend/cursor.js` | One cursor record/plane/position; `sync_cursor()` drives one DRM cursor from `state.input.pointer`. |
| `projects/dominux/src/backend/compositor.js` | `draw_cursor()` draws one cursor; `cursor_in_backend()` suppresses all software cursor drawing when the one plane is active. |
| `projects/dominux/src/backend/display.js`, `kms-present.js` | Hardware cursor is installed only for a single-head server and one plane; cursor position comes from the global pointer. Multi-head already uses software cursors. |
| `projects/dominux/src/backend/xkb.js`, `js/rt/x11/server/ext/xkb-state.js` | One `state.xkb` session, one native keymap state, one `state.input.keyboard`; `sync_keyboard_record()` updates the singleton; XKB request `deviceSpec` handling is absent. |
| `projects/dominux/src/server/migrate/{snapshot,restore}.js` | Snapshots one pointer, one keyboard, one keys-down set, one grab record and one device list; multiple masters/cursors are not represented. |
| `projects/dominux/src/wayland/seat.js` | One fixed `SEAT_ID = 1`; `state.waylandSeat` is singular. |

X11 selections (`state.selections`) are display-global by protocol. They are not split per master; user isolation requires separate X displays.

### 1.2 Seat/multiuser assumptions

| File(s) | Finding |
| --- | --- |
| `projects/dominux/src/config.js`, `src/main.js` | `seat: 'seat0'` exists in defaults but is only logged in the startup banner. No device, output, VT, display or cookie decision uses it. |
| `projects/dominux/src/backend/display.js`, `outputs.js` | Every `/dev/dri/cardN` is opened and all connectors from all cards are merged into one RandR table. `config.card` only picks a preferred primary card; there is no card/output allowlist. Active heads come from the chosen card. |
| `projects/dominux/src/backend/head-*.js` | Per-output heads carry `cardFd`, `cardIndex`, `drmCrtcId`, plane IDs and cursor plane IDs. They are already reusable for one seat's multi-head screen; they do not partition seats inside one X state. |
| `projects/dominux/src/backend/vt.js`, `console.js` | One control per process installs a process-wide `SIGRTMIN` handler, locates/allocates a free VT, activates it and gates `present`/`drain` (including evdev draining) on the global active VT. The watcher reads `/sys/class/tty/tty0/active`. |
| `projects/dominux/src/backend/evdev.js` | Enumerates every `/dev/input/event*`; `-input` matches exact path, basename or device name. No `ID_SEAT`, udev, `EVIOCGRAB`, pause/resume or resync-on-resume. Multiple servers can read the same event queue. |
| `projects/dominux/src/backend/drm.js` | Only `drmSetMaster`/`drmDropMaster`; no KMS lease ioctls, no per-seat CRTC/connector/plane assignment. |
| `projects/dominux/tools/dm/graphical.js` | Hardcodes `DISPLAY_FILE=/run/dominux/display.json`, `SERVER_LOG=/run/dominux/dm-server.log`, `XDG_SEAT=seat0`, `XDG_VTNR=1`. Keeps one server across logins. |
| `projects/dominux/tools/dm/greeter.js` | Hardcodes `XDG_SEAT=seat0`, `XDG_VTNR=1`, `/dev/tty1` in the PAM/session environment. |
| `projects/dominux/tools/dm/cookie.js` | One cookie file per display; `give_cookie()` chowns the same file to the logged-in user. The server reads `-auth` only once at startup (`src/main.js`), so a previous user retains a valid cookie while the next user uses the same server. |
| `projects/dominux/tools/dm/units.js` | One `dominux-dm.service` with `TTYPath=/dev/tty1`; no per-seat session instances. |
| `projects/dominux/tools/cli/session.js` | Opens PAM before spawning its own server (useful for a user-owned session server), but uses a single `session.lock` per user. `session_runtime()` is already per profile+display; that becomes per profile+seat+display under the foundation's session-id rule. |
| `projects/dominux/tools/session/pam.js` | Preserves `DISPLAY`, `XDG_RUNTIME_DIR`, `XDG_SEAT`, `XDG_SESSION_TYPE`, `XDG_VTNR` against PAM overwrite. |
| `projects/dominux/docs/specs/SUBSYSTEMS.md §15` | Explicitly leaves per-user vs per-session `dbus`/`audio` singleton ownership open for multiseat. This spec keeps the foundation default: `dbus`/`audio` are session-scope; only `mesh` is user-scope. |
| `projects/dominux/src/dbus/socket.js` | Unix stream client only; no `UNIX_FDS`/`SCM_RIGHTS` receive path yet, so logind `TakeDevice`/`ResumeDevice` fd replies need an extension. |

### 1.3 Mesh/network assumptions

| File(s) | Finding |
| --- | --- |
| `projects/dominux/docs/NETWORK.md`, `src/server/loop.js` | X11 over TCP exists with cookie auth and `xhost`, but `dx_bind_tcp` binds `0.0.0.0`, is IPv4-only, and is not bind-address configurable. |
| `projects/dominux/src/server/migrate/*`, `docs/MIGRATION.md` | Snapshot/wire/plan/restore are implemented and tested, but there is no runtime migration endpoint, socket relay/adoption, or DRM/input handoff. Cold/warm requires client reconnect; live handoff requires the source to stay alive as relay. |
| `js/rt/x11/*.js` (`connect`, `wire.js`, `channel.js`) | The X11 client connect path sends a setup request with no MIT-MAGIC-COOKIE auth. It cannot connect to a DM/server with auth enabled unless auth is added. |
| `projects/dominux/src/x11p/{presenter,present-putimage,frames}.js` | A client-side Present/ DRI3 presenter with PutImage fallback is already implemented for windows; it is reusable for a mesh proxy window. `connection.js` only uses `DISPLAY`/socket and currently lacks auth setup. |
| `js/rt/x11/server/ext/composite.js` | `NameWindowPixmap` creates an aliasing pixmap record; real redirection/backing storage is still open in the ROADMAP. Mesh must not depend on Composite initially. |
| `projects/dominux/src/server/render_ops.js`, `core/draw.js` | `GetImage`/`ShmGetImage` are deferred readbacks; in dominux, `GetImage` on a window reads the window's drawable image. Direct-scanout/Present surfaces need the readback path and must be verified or opted out for shared windows. |
| `projects/dominux/src/wayland/*` | Wayland surfaces are separate and have no X window IDs; X11 mesh does not cover them initially. |
| `projects/dominux/docs/specs/SUBSYSTEMS.md` | Defines `mesh` as a user-scope built-in catalog service with `mesh/control`, ready notify, wants/after `dbus`, state/runtime dir `mesh`, no capabilities. |
| TailRemote | AGPL-3.0; usable only as a simplicity/size reference. Its WebRTC/HEVC/browser host is forbidden to vendor and out of scope. |

---

## 2. Part A — Multicursor / X Multi-Pointer (MPX)

### 2.1 Selected design

Part A stays **in-server**; no service, daemon or native feature `.so`. A master pointer/keyboard pair is the unit of input state. The first pair remains the core pair (`2`/`3`) and the compatibility target; additional master pairs are real input seats inside one X display, sharing the screen and display-global selections.

A master pair owns:

- pointer position/buttons/child/window crossing path;
- keyboard focus/revert state, key-down set and repeat timers;
- active pointer/keyboard grabs, frozen/pending queues and replay state;
- XKB modifier/latch/lock/group/LED state;
- selected cursor image, visibility/hotspot and cursor damage state;
- barrier release tokens.

Passive key/button grabs are screen-global and match a master by `deviceid`/source; active grabs are per master pair.

### 2.2 MasterPair data model

```js
state.input = {
  masters: Map,                    // pointerId -> MasterPair; core pair 2/3 always present
  core: { pointer: 2, keyboard: 3 },
  devices: [ /* XI master + slave records */ ],
  passive: { keys: [], buttons: [] },
  evdev: [],
  nextDeviceId: 6,
  cursorImages: Map,               // shared cursor image key/resource -> image metadata
}

MasterPair = {
  pointerId, keyboardId, name, enabled,
  pointer: {
    x, y, buttons, child, window, path, syncing,
    confineTo,
  },
  keyboard: {
    focus, revertTo, keycode, modifiers,
    latchedMods, lockedMods, group, lockedGroup,
    repeatDelay, repeatInterval, repeatRate, repeatEnabled,
    leds, keysDown: Set, repeatTimers: Map,
    xkb,                           // per-master XKB session; keymap model shared
  },
  grabs: {
    pointer, button, key, keyboard,
    frozen, frozenBy, pending,
    keyboardFrozen, keyboardFrozenBy, keyboardPending,
    lastPointerTime, lastKeyboardTime,
  },
  cursor: {
    resourceId, image, pixels, mask, hotspot, visible, serial,
    lastBox,
  },
  barrierReleases: Map,
  mru: number,                     // last pointer movement, selects hardware cursor
}
```

Compatibility aliases during the refactor:

- `state.input.pointer` is a live view of the core master pointer.
- `state.input.keyboard` is a live view of the core master keyboard.
- `state.input.grabs` is the core pair's active grab record; passive arrays move to `state.input.passive`.
- `state.cursor*` remains the core pointer alias for XFixes/tests.
- New helpers: `core_master(state)`, `master_of_device(state, id)`, `pointer_of(state, master)`, `keyboard_of(state, master)`, `master_for_source(state, source)`.
- Functions accept an optional master/pointer/keyboard parameter, defaulting to the core pair so existing callers/tests remain valid.

### 2.3 Wire behaviour matrix

No new X extension is introduced; existing XInput2, XTest, XFixes and XKB requests are made correct.

| Request / behaviour | Required semantics |
| --- | --- |
| Core pointer requests | `QueryPointer`, `WarpPointer`, `GrabPointer` and related core operations use the client's **ClientPointer** if set, else core pointer `2`. `XISetClientPointer` validates a master pointer and stores it per client; `XIGetClientPointer` emits the XI2 reply layout (`set` byte, pad, `deviceid` u16) and preserves `set`. |
| Core keyboard requests | `SetInputFocus`, `GetInputFocus`, `QueryKeymap`, core keymap/LED controls target core keyboard `3`. Core events are generated only by core masters `2/3`. Non-core masters generate XI2 events only. |
| XI2 device IDs | Events carry `deviceid` = master ID and `sourceid` = originating slave ID; raw events use the source device. `XISelectEvents` device filters (0/all, 1/all-master, master, slave) match a delivered event's master/source. |
| `XIQueryPointer` | Read and honour `deviceid`; resolve a slave to its attached master; return that master's pointer, child and button state. |
| `XIWarpPointer` | Warp the specified master pointer; reject/resolve floating or invalid devices instead of touching core. |
| `XIChangeCursor` | Apply the cursor selection to the specified master pointer; currently the request is only recorded in `state.xiCursor`. |
| `XISetFocus` / `XIGetFocus` | Store/read focus for the specified master keyboard; core focus aliases core keyboard. |
| `XIGrabDevice` / `XIUngrabDevice` | Grab/release the specified master; paired mode grabs the paired master of the other type. A second master must not get `AlreadyGrabbed` merely because another master holds a grab. |
| `XIAllowEvents` | Freeze/thaw/replay the specified master's queue, not a global queue. |
| `XIPassiveGrabDevice` / `XIPassiveUngrabDevice` | Passive storage is global; active matching uses that master's device filter. |
| `XTestFakeInput` | Parse the trailing `deviceid` byte. Core/default maps to `2/3`; a master ID targets that master; a slave resolves to its attached master. |
| XKB requests | Route `deviceSpec`/device IDs to the selected master keyboard. Keymap model is shared; modifier/latched/locked/group/LED state is per master. |
| `XFixes` barriers | Store drawable, geometry, directions and the device list; block motion per pointer; implement `XIBarrierReleasePointer` and BarrierHit/BarrierLeave notifications. |
| XFixes cursor queries | `GetCursorImage`/`GetCursorImageAndName` report the core pointer's cursor; per-master cursor selection is observable through XI2 rendering/behaviour. |
| Selections | Stay display-global; no per-master selection ownership. Separate users require separate X displays (Part B). |
| Device hierarchy | `AddMaster` creates a live pair with pointer/keyboard/cursor/XKB state; `RemoveMaster` cleans grabs, focus, freeze, cursor, repeat state, reattaches slaves per `returnMode` and emits hierarchy/device-changed events. Device IDs remain stable for the session. |

### 2.4 Rendering and cursor

- Maintain a shared cursor image cache keyed by cursor resource/version; each master stores its selected image and hotspot.
- Compute per-master old/new cursor rectangles and add them to screen damage. `damage-frame.js` must account for every visible master cursor and remove the old box for each.
- `compositor.js` draws all visible master cursors. `cursor_in_backend()` must skip only the cursor owned by the hardware plane (the MRU master), not suppress all software cursors.
- Hardware cursor plane selection:
  - On a single-head seat/server with a cursor plane, assign the plane to the MRU master whose position lies on that head.
  - Moving a different master either switches the plane or draws that cursor in software.
  - Multi-head retains software cursors for all masters; if plane switching is unstable, fall back to software for all masters.
- Cursor visibility (`XFixesHideCursor`/`ShowCursor`) remains a server-global baseline; per-master image selection is independent.
- `cursor.js sync_cursor()` accepts a master and never writes another master's DRM cursor state. Core aliases remain for existing callers.
- `head-layout.js clamp_pointer()` clamps every master to the virtual-root bounds.

### 2.5 XKB, backend and lifecycle

- Split `backend/xkb.js` into a shared keymap/model loader and a per-master state factory. `state.xkb` remains the core session alias; every master has its own state over the same model/keymap.
- `evdev.js` applies repeat settings and LED masks to the attached master keyboard only. `sync_leds()` writes each master's mask only to keyboards attached to that master.
- `loop.js pump_repeat()` iterates every master's repeat timers.
- `devices.js` resolves `device_source()` dynamically from the current attachment, never from a stale cached `xiMasterId`.
- A floating slave generates no events. Attaching it to a master immediately routes its next events to that master's pair.
- Removing a master releases its active grabs, flushes/discards frozen queues, clears focus/cursor/repeat state and returns slaves according to `AttachToMaster`/Floating mode.
- Snapshot/restore represent `masters` and per-master grabs/cursors/focus; bump the snapshot version or accept v1 with a single core pair.

### 2.6 Files and changes

New files:

| Path | Responsibility |
| --- | --- |
| `projects/dominux/src/server/input/state.js` | Input factory, master pair creation, core aliases, device/master lookup |
| `projects/dominux/src/server/input/pointer.js` | Hit testing, motion/button/scroll/warp per master |
| `projects/dominux/src/server/input/keyboard.js` | Per-master key, repeat, focus and XKB sync |
| `projects/dominux/src/server/input/cursor.js` | Per-master cursor selection, shared image cache, damage boxes |
| `projects/dominux/src/server/input/allow.js` | AllowEvents/replay/thaw per master |
| `js/rt/x11/server/input/masters.js` | Engine master/device resolution and compatibility aliases |
| `js/rt/x11/server/grabs/passive.js` | Passive grabs and device matching |
| `js/rt/x11/server/grabs/active.js` | Per-master active grabs, freeze queues and replay |

Modified files:

- `projects/dominux/src/server/input.js` (split into `input/*`; keep a thin compatibility facade until callers move), `devices.js`, `hooks.js`, `loop.js`, `damage-frame.js`, `render_ops.js` if readback/cursor needs it.
- `projects/dominux/src/backend/{evdev,evdev_events,xkb,cursor,compositor,kms-present,head-layout,display}.js`.
- `projects/dominux/src/server/migrate/{snapshot,restore}.js`.
- `projects/dominux/src/wayland/seat.js` (parameterize seat ID; core master maps to `wl_seat` 1; additional Wayland seats later).
- `js/rt/x11/server/{state,events,grabs}.js`, `core/{input,pointer-focus,cursor,keyboard}.js`, `ext/{xinput,xinput-device,xinput-events,xinput-hierarchy,xinput-wire,xtest,xfixes,xfixes-cursor,xkb,xkb-state,xkb-wire,xkb-mutators}.js`.
- `projects/dominux/src/server/migrate/plan.js` if resource warnings mention input.

### 2.7 Milestones, tests and risks

| Milestone | Scope | Outcome |
| --- | --- | --- |
| **A0 — Master state model** | Introduce `MasterPair`, compatibility aliases, helpers and split `input.js`/`grabs.js`; update snapshot format/tests. No behaviour change. | Existing suite green; multiple masters representable. |
| **A1 — Two live masters** | Dynamic slave attachments, per-master pointer path/buttons, focus/keyboard state, software cursors all masters, core-only core events, event master/source IDs, dynamic `device_source`. | `xinput create-master` + two pointers/keyboards work independently on one display. |
| **A2 — MPX protocol compatibility** | Per-master active grabs/freeze/replay, `XIGrabDevice`/`XIAllowEvents`, correct `XIQueryPointer`/`XIWarpPointer`/`XIChangeCursor`/`XISetFocus`/`XIGetFocus`, ClientPointer core aliasing, fixed `XIGetClientPointer`, XTest deviceid, XKB `deviceSpec`. | Toolkits, menus, drags and multi-pointer tools behave per master. |
| **A3 — Cursor/XKB/lifecycle polish** | MRU hardware cursor plane, shared cursor cache, per-master LEDs, real barriers/release, AddMaster/RemoveMaster cleanup, Wayland core mapping, migration of multiple masters. | Efficient multi-cursor rendering, clean hotplug/removal, migration-safe MPX state. |

Tests (all fake shim/headless, no hardware):

- `tests/input-masters.test.js` — state model, aliases, lookup, master/device mapping.
- `tests/xinput-mpx.test.js` — hand-built XI2 packets: `XIQueryDevice` pair IDs, `XIGetClientPointer` exact reply, `XISetClientPointer`, `XIQueryPointer`, `XIWarpPointer`, `XIChangeCursor`, focus, `XIGrabDevice` isolation.
- `tests/xinput-master-events.test.js` — master/source IDs, core-only core delivery, reattachment and raw events.
- `tests/xtest-device.test.js` — XTestFakeInput deviceid routing.
- `tests/cursor-multi.test.js` — two cursor positions/images, old/new damage, shared cache, MRU/HW selection.
- `tests/xkb-master.test.js` — Shift/Caps/group/LED isolation.
- `tests/barriers.test.js` — geometry, directions, device list, release.
- Existing `core-input`, `xinput-*`, `cursor*`, `xkb-*`, `migrate` tests remain green; add snapshot/restore multi-master round-trip.

Risks:

- Toolkits/WMs may select XI2 on core masters; validate with GTK/Qt/i3 and real menus.
- Per-master grabs/focus can regress popups; keep core path byte-compatible and feature-test `XIAllowEvents`.
- Native XKB state per master may be costly; share models/keymaps and create lazily.
- Hardware cursor switching can flicker or leave trails; software fallback must remain reliable.
- Master removal and snapshot version changes can break sessions if cleanup/versioning is incomplete.

---

## 3. Part B — Multiseat / multiuser

### 3.1 Chosen architecture

- **One server process per seat.** Each seat gets its own X server display, single-screen virtual root (one or more heads on its assigned card), input subset, Xauthority and session coordinator. Selections, grabs, focus, cursor and client crash domains are naturally per seat.
- **Session-per-seat instances, not a daemon.** The existing root display manager (`dominux-dm.service` / `dominux dm`) is the seat coordinator. It reads `/etc/dominux/seats.json` and spawns one seat session/worker process per enabled seat. A seat session has session id `<profile>-<seat>-<display>` (e.g. `dominux-seat1-2`), runtime root `<STATE_DIR>/runtime/<session-id>`, state root `<STATE_DIR>/service/<session-id>` and logs under `<STATE_DIR>/logs/<session-id>`, matching `SUBSYSTEMS.md`.
- **No `dominux-seatd` service/daemon.** Shared-GPU KMS leasing needs a root DRM master that creates leases. That broker is a function of the existing root DM coordinator, not a new catalog service or standalone daemon. It exposes `/run/dominux/seatd.sock` for lease requests. The name is a protocol label; docs must state that the DM process hosts it.
- **Separate cards first, leases for shared GPU.** A seat assigned a distinct `/dev/dri/cardN` opens that card and takes DRM master itself. A seat sharing a card gets a KMS lease fd for its CRTC/connector/primary/cursor plane set. Without leases/shared-GPU support, fallback is one active seat per card via VT handover.
- **VT modes are explicit:** `handover`, `seat`, `none` (see §3.4). Concurrent multiseat does not use the global active-VT sysfs as a gating signal.

### 3.2 Seat and session schemas

`/etc/dominux/seats.json` (config; `/etc/dominux/seats/<seat>.json` optional override):

```json
{
  "seats": {
    "seat0": {
      "display": 1,
      "vt": 1,
      "vtMode": "handover",
      "cards": [
        { "path": "/dev/dri/card0", "connectors": ["DP-1", "HDMI-A-1"], "shared": false }
      ],
      "inputs": { "seat": "seat0", "paths": [], "names": [] },
      "profile": "dominux",
      "dm": true,
      "lease": null
    },
    "seat1": {
      "display": 2,
      "vt": 2,
      "vtMode": "seat",
      "cards": [
        { "path": "/dev/dri/card1", "connectors": ["HDMI-A-1"], "shared": false }
      ],
      "inputs": { "seat": "seat1", "paths": [], "names": [] },
      "profile": "dominux",
      "dm": true,
      "lease": null
    }
  }
}
```

Validation (pure, `src/seat/model.js`):

- unique seat id, display, VT;
- each connector and input path belongs to at most one seat;
- sharing a card requires `lease`/broker mode; non-leased servers may not own the same CRTC/connector;
- display/VT must not collide with existing X locks or running state;
- auth, display-file, log and runtime paths derive from seat/session id.

Runtime state written by the root DM coordinator:

`/run/dominux/seats/<seat>.json`:

```json
{
  "seat": "seat1",
  "sessionId": "dominux-seat1-2",
  "display": 2,
  "vt": 2,
  "vtMode": "seat",
  "state": "greeter|session|stopped|failed",
  "dmPid": 1234,
  "serverPid": 1240,
  "serverUid": 1000,
  "cookieRoot": "/run/dominux/seats/seat1/auth/root-...",
  "cookieUser": "/run/dominux/seats/seat1/auth/user-...",
  "displayFile": "/run/dominux/seats/seat1/display.json",
  "log": "/run/dominux/seats/seat1/dm-server.log",
  "lease": null
}
```

Session instances use the foundation roots:

```
session-id  = <profile>-<seat>-<display>
runtime     = <STATE_DIR>/runtime/<session-id>
service state = <STATE_DIR>/service/<session-id>
logs        = <STATE_DIR>/logs/<session-id>
```

The root DM's `/run/dominux/seats/<seat>.json` is system runtime metadata for the coordinator, not a worker-computed path.

### 3.3 Cards, outputs and KMS leases

- Add card/output allowlists in `src/config.js`/`backend/outputs.js`: `open_cards()`/`list_card_paths()`/`refresh_cards()` and `merge_outputs()` see only the seat's assigned card(s)/connectors. Hotplug rescans stay inside the seat's scope.
- A seat's multi-head screen uses the existing `head-*` records on its assigned cards. Per-seat multi-card heads can follow after single-card multiseat; the data model already carries card identity per head.
- Lease object set: at least one CRTC, one connector and, with universal planes, the primary and cursor planes for each seat output. `DRM_IOCTL_MODE_CREATE_LEASE` creates another DRM master over those objects (kernel UAPI `struct drm_mode_create_lease`).

Root DM coordinator lease socket:

```text
/run/dominux/seatd.sock        mode 0600, root/DM only
```

Not a daemon: the existing root DM coordinator owns the shared card's DRM master and listens on this socket. Requests are JSON lines plus `SCM_RIGHTS` for the lease fd:

```json
{"op":"lease","seat":"seat1","card":"/dev/dri/card0",
 "objects":{"crtcs":[41],"connectors":[11],"planes":[1001,2001]}}
```

Reply metadata `{"ok":true,"leaseId":7,"fd":-1}` with the lease fd in ancillary data. Other operations: `{"op":"release","leaseId":7}`, `{"op":"revoke","leaseId":7}`, `{"op":"status"}`. The per-seat server consumes this fd as its card fd (`config.leaseFd`/`backend.leaseFd`), filters resources to leased objects, and never calls `drmSetMaster` on the shared card. The root coordinator must create a lease for every seat (including greeter/session) when it holds master for a shared card.

If lease creation is unsupported or the broker is absent:

- seats on separate cards continue normally;
- same-card seats fall back to `vtMode: handover` with one active DRM master at a time (VT switch/handover), not concurrent scanout;
- no silent fallback to sharing one unleased card.

### 3.4 VT modes and presentation

Extend `vt.js`/`console.js`:

| Mode | Use | Behaviour |
| --- | --- | --- |
| `handover` | Single visible seat, fast user switching on one output | Existing `VT_PROCESS`/watcher handover; explicit VT; current server releases/acquires DRM master and gates presentation. Do not auto-activate a VT at startup when configured as non-foreground. |
| `seat` | Concurrent multiseat | No global active-VT presentation gate. Rely on per-seat DRM master/lease and logind session/device state. Only the console-owning seat uses `KD_GRAPHICS`; other seats must not be frozen by `/sys/class/tty/tty0/active`. |
| `none` | Headless/nested/test | No VT control or console gating. |

- `open_vt()` accepts explicit `vt` and `activate: false`; it must not run `VT_OPENQRY`/`VT_ACTIVATE` when a seat already has an assigned VT.
- Never use the global active-VT watcher as a concurrency gate for `vtMode: seat`.
- Fast user switching: park each user's server on its VT in `handover` mode; switch VT/logind session; do not stop the old session. Starting a new login creates a new session instance with a fresh display/cookie/server; old sessions keep their own cookie/display. Concurrent visibility still follows the one-active-master rule per card.

### 3.5 Input, udev and logind

- Device discovery: **sysfs + netlink `NETLINK_KOBJECT_UEVENT`**, no libudev. Base-shim additions: `dx_socket_netlink()` and `dx_bind_netlink()` (syscall-level; rung a). Hotplug: uevent add/remove triggers a sysfs rescan of `/sys/class/input/event*` and `/sys/class/drm/card*`.
- Seat assignment precedence:
  1. explicit `/etc/dominux/seats.json` paths/names;
  2. `ID_SEAT` from the udev property database, read with a tiny own parser (`/run/udev/data` text where present), treating an unset/missing value as `seat0`;
  3. path/topology hints and logind seat/session metadata;
  4. default `seat0`.
  No libudev and no `ID_SEAT` hard dependency.
- Logind integration uses the existing `src/dbus` client, not libsystemd:
  - `Manager.ListSeats/GetSeat/GetSessionByPID/ActivateSession/TerminateSession`;
  - `Seat.{Id,ActiveSession,Sessions,CanGraphical,CanMultiSession}`;
  - `Session.{Seat,VTNr,Display,Active,State,User,Remote}`;
  - `Session.TakeControl/ReleaseControl/TakeDevice/ReleaseDevice`, `PauseDevice`/`ResumeDevice` signals.
  Extend `src/dbus/socket.js` and codec for `UNIX_FDS` header + `dx_recv_fds`/`dx_send_fds`; fd ownership is explicit and closed after use.
- Input exclusivity:
  - `EVIOCGRAB` takes a scalar ioctl argument; add base-shim `dx_ioctl_val(fd, request, value)` (or reuse the existing libc scalar ioctl pattern). Do not use `dx_ioctl`, which passes a pointer.
  - Active seat input devices are grabbed while active; release before VT/session release.
  - Add `input.pause()`/`input.resume()`: on release, stop draining/ungrab; on resume, drop stale queued events and call the existing `resync`/key-state/absinfo recovery before emitting.
  - A physical device is owned by one seat; shared devices require a single broker later, never two readers.

### 3.6 DM, sessions, cookies, fast switching

- Root DM coordinator (`dominux dm`/existing system unit) reads the seat config, allocates resources, spawns per-seat session workers, and hosts the lease socket when needed. No new seat service/unit. Per-seat workers may be child processes of the DM (`dominux dm seat --seat <id>`), with per-seat logs/state; under a future systemd-managed deployment, per-seat sessions are still session instances, not new catalog daemons.
- Per seat lifecycle:
  1. choose display/VT, create cookie directory under `/run/dominux/seats/<seat>/auth/`;
  2. start greeter server as root with a root-only cookie file;
  3. run greeter; PAM authentication happens in the greeter/session path;
  4. stop the greeter server; create a **fresh** user cookie (root auth file + user-owned copy) and start the user session instance/server, or run `dominux session --own-server` after PAM opens so the server can run as the user and receive logind device ACLs;
  5. on logout, stop the user server/session, rotate the cookie, return to a fresh greeter server;
  6. in fast-switch mode, park the session server on its VT/display instead of stopping it.
- Cookies:
  - server `-auth` reads a root-owned file once; never chown that file to a user.
  - give the user a separate `0600` copy; a previous user's cookie must not authenticate after logout.
  - per-seat/per-login random suffix; old files removed on session end.
- `dominux session`:
  - per-display session lock (not one per-user `session.lock`) so one user can run sessions on multiple seats;
  - session id includes seat/display, so private D-Bus/audio runtime paths differ for two seats of the same user;
  - `--own-server`/seat options pass explicit card/output/input/VT/auth/lease config to the server;
  - PAM session opens before user-owned server spawn.
- `xdg`/session env: parameterize the hardcoded `seat0`/`tty1` in `tools/dm/graphical.js`/`greeter.js`; pass `XDG_SEAT`, `XDG_VTNR`, `DISPLAY`, `XAUTHORITY` and per-seat `DOMINUX_DISPLAY`.
- `xhost` and access control remain per server. Per-seat `xrandr`, `xhost`, `xauth` and `:N` display numbers are independent.
- Audio/D-Bus stay session-scoped per the foundation default; each seat gets its own private runtime/bus. Do not introduce a new user-scope audio/dbus service in this feature.

### 3.7 Files and changes

New files:

| Path | Responsibility |
| --- | --- |
| `projects/dominux/src/seat/model.js` | Seat/lease/session config normalization, defaults, overlap validation |
| `projects/dominux/src/seat/discovery.js` | sysfs + netlink uevent + optional udev property-db parser + config; logind metadata adapter |
| `projects/dominux/src/seat/plan.js` | Assign display/VT/cards/connectors/inputs, produce per-seat argv/env/auth/lease plan |
| `projects/dominux/src/seat/state.js` | `/run/dominux/seats/<seat>.json` records |
| `projects/dominux/src/seat/lease.js` | Lease request/response model, object-set validation, fd protocol |
| `projects/dominux/src/seat/logind.js` | D-Bus seat/session/device calls with injectable bus/fds |
| `projects/dominux/src/seat/udev.js` | Own sysfs/uevent/property-db reader; no libudev |
| `projects/dominux/tools/seat/worker.js` | Per-seat DM/session worker |
| `projects/dominux/tools/cli/seat.js` | `dominux seat list|status|plan|validate`; reads DM state/socket |
| `projects/dominux/src/backend/lease.js` | KMS lease ioctl encoding/fd abstraction and lease card-open path |
| `projects/dominux/src/backend/netlink.js` (or `sock.js` extension) | uevent/netlink socket/bind wrappers; future generic-netlink helper |

Modified files:

- `projects/dominux/src/config.js`, `src/main.js`: seat/cards/outputs/VT/lease/input config; display-file path per seat; auth root file.
- `projects/dominux/src/backend/{outputs,display,modeset,modeset-rescan,hotplug,vt,console,evdev,evdev_probe,drm,drm_common,shim}.js`.
- `projects/dominux/src/dbus/{socket,message,wire}.js` for `UNIX_FDS`/fd passing.
- `projects/dominux/tools/dm/{graphical,greeter,cookie,xauth,units,manager}.js`: coordinate per-seat workers, parameterized display/VT/seat/auth/log paths, cookie rotation.
- `projects/dominux/tools/cli/session.js`: per-display lock, session id includes seat, `--own-server`, server env/auth.
- `projects/dominux/tools/session/{runtime,env,pam,plan}.js`: per-seat runtime/env pass-through; preserve PAM-session-owned vars.
- `projects/dominux/tools/service/catalog/*` is not used for multiseat; no seat catalog service. Existing DM unit remains the coordinator.
- `native/dominux_shim.{c,h}`, `src/backend/shim.js`, `native/README.md`: syscall additions.
- `docs/{CLI,VT,ARCHITECTURE,NETWORK,BACKEND}.md`, `systemd/README.md`: seat/session/cookie/VT/lease behavior.

### 3.8 Milestones, tests and risks

| Milestone | Scope | Outcome |
| --- | --- | --- |
| **B0 — Resource scoping** | Per-seat card/output/input allowlists, explicit VT/no-auto-activate, lease config plumbing; no config hardcodes. | Multiple servers on distinct cards do not see each other's outputs or input. |
| **B1 — Session-per-seat DM** | Seat config/validation/plan/status, DM per-seat workers, per-seat display/auth/log/display-file, fresh cookie/server per login, parameterized seat/VT env. | Two cards/inputs/seats get independent greeter/session/display; xrandr/xhost/xauth are isolated. |
| **B2 — Devices, VT modes and logind** | sysfs/netlink uevent + ID_SEAT/config discovery, EVIOCGRAB/pause/resume/resync, `vtMode` handover/seat/none, logind D-Bus metadata + fd passing, per-display session lock, fast-switch parking. | Devices are exclusive and paused/resynced cleanly; concurrent seat mode is not frozen by global VT; logind paths are optional and degrade. |
| **B3 — Shared-GPU leases** | Root DM-hosted `/run/dominux/seatd.sock`, KMS lease object sets, fd passing, lease card path, revoke/fallback, same-card concurrent seats. | Two seats run concurrently on disjoint connectors/CRTCs of one GPU; fallback remains separate cards/single-active. |

Tests:

- `tests/seat-model.test.js` — normalization, overlaps, display/VT/input/connector uniqueness, session id.
- `tests/seat-discovery.test.js` — config + fake sysfs/uevent/property-db; missing ID_SEAT defaults seat0; logind metadata with fake bus.
- `tests/seat-plan.test.js` — per-seat argv/env/paths/auth; no shared display/cookie/log; no card leakage.
- `tests/evdev-grab.test.js` — fake shim: EVIOCGRAB scalar, pause/resume, stale queue discard + resync.
- `tests/lease-wire.test.js` — lease struct/ioctl encoding, object set validation, JSON+SCM_RIGHTS protocol over fake Unix socket.
- `tests/dm-seat.test.js` — per-seat worker lifecycle, cookie rotation, server-per-login, no hardcoded seat0/tty1, DM state files.
- `tests/session-seat.test.js` — per-display lock, per-seat runtime/D-Bus/audio paths, PAM env preservation, `--own-server`.
- Existing VT tests extended for explicit VT/no activation and `vtMode` separation; existing dm/session tests updated for coordinator behavior.

Manual acceptance: two cards + two seats; shared GPU with leases; same-output fast switch; no old-user cookie after logout; keyboard/mouse exclusivity; `xrandr`/`xhost` isolation; `ID_SEAT` hotplug.

Risks:

- Global Linux VT semantics: `vtMode: seat` must never depend on `tty0/active`; verify on target kernels with fbcon.
- KMS lease support varies by driver; revocation and error handling must degrade cleanly; one unleased master per card remains fallback.
- Root DM/coordinator privileges: root servers are a larger trust boundary. Prefer user-owned session servers after PAM/logind where device ACLs and VT delegation work; document privileged fallback.
- Cookie/server rotation changes DM timing and can affect greeter startup/tests; keep seat session state explicit and test login/logout cycles.
- Input model: multiple readers, pause races and stale key state are high-risk; resync tests must cover evdev `SYN_DROPPED` and VT/session transitions.
- Per-session vs per-user `dbus`/`audio` (open in SUBSYSTEMS §15): starting a second session for the same user creates another private runtime. Keep this default; moving to user scope needs a separate decision.
- `src/dbus` fd passing and logind bus policy are prerequisites; avoid letting missing logind break non-logind multiseat.

---

## 4. Part C — Mesh

### 4.1 Simple design and non-goals

`mesh` is a **rootless window proxy** between two dominux hosts:

- Source app stays on host A, with its original X connection and GPU/local resources.
- Host B displays a proxy window managed by B's local WM.
- Pixels/damage travel A → B; input and text clipboard travel B ↔ A.
- Retargeting a window to host C is a view move: B closes its proxy, C opens one, A keeps the same app/window.

Non-goals this round:

- no browser viewer, WebRTC, audio, hardware video encode or full-desktop streaming;
- no cloud relay/account;
- no Vulkan command remoting;
- no live seat migration (snapshot/restore remains a separate later feature);
- no TailRemote code (AGPL forbidden), only its simplicity/size philosophy;
- no Wayland surfaces initially.

### 4.2 User-visible semantics

| Action | Meaning |
| --- | --- |
| `share` | On A, explicitly make a local top-level X window available to a configured peer. The source window remains on A. |
| `open` | On B, create a proxy X window with source title/class/size hints; normal windows are WM-managed, override-redirect popups are override-redirect proxies. |
| `mirror` | The same source window may be shown on multiple peers; each has an independent subscription/proxy. |
| `move` | Retarget a view to another peer (`dominux mesh move <window> --to <peer>`). App/window on A is unchanged; B closes, C opens; focus can follow. |
| `unshare` | Stop accepting new subscribers; existing proxies close after their peers acknowledge. |

- **Fixed-size proxies initially.** B's proxy uses the source window's client size. B WM can move/stack/workspace it; resize forwarding is a later negotiation. If B tiles it at another size, the daemon letterboxes/scales or reports unsupported; app geometry remains source-authoritative.
- The source window stays visible on A. For an exclusive remote-only view, launch the app in a headless/export dominux display on A; hiding a managed source window requires source WM cooperation and is deferred.
- Override-redirect menus/popups are included in the window list and proxied as override-redirect windows relative to their parent proxy; full source grab fidelity is best-effort initially.
- Clipboard is text-only and opt-in per peer. No automatic file transfer.

### 4.3 Transport, trust and discovery

- Direct TCP between configured peers on an existing **kernel WireGuard**, Tailscale, or LAN interface. No cloud relay and no daemon dependency on Tailscale.
- Default `listen` is loopback (`127.0.0.1:7444` or configured loopback port); exposing to WireGuard/Tailscale/LAN is explicit config. Bind/connect use base-shim host-aware TCP wrappers.
- Per-peer 32-byte shared token; handshake uses HMAC-SHA256 challenge/response through runtime crypto (`rt:token`/`WebCrypto`), nonce/replay protection, protocol version and capability negotiation. No new crypto library or userspace WireGuard stack.
- LAN/WireGuard trust policy: WireGuard/Tailscale provides encryption; raw LAN is only used when the user explicitly opts into that network. If future mesh needs its own encrypted transport, evaluate libsodium (ISC, rung c) with justification; not now.
- Kernel WireGuard generic netlink is the rung (a) path for a future dominux-managed network interface; this user-scope agent consumes an already existing interface. External `tailscaled` is rung (f) only if configured by the user. No `wireguard-go`/`boringtun`/Tailscale code is bundled.
- Optional peer discovery: own mDNS/DNS-SD in JS over `rt:net` UDP multicast, no Avahi. Static config works first; mDNS is a later C4 feature with tests that use `rt:net` fakes.

### 4.4 Pixel path

1. A's mesh source is an X11 client on the local display. It enumerates mapped top-level windows (root/`_NET_CLIENT_LIST` + query tree, including override-redirect popups), selects `Damage`, and captures via `GetImage` on the window drawable.
2. In dominux, `GetImage` reads the window's own image even when obscured; `Composite.NameWindowPixmap` is not required initially. Standard Xorg sources with redirected/obscured windows may require Composite backing later (documented limitation).
3. Direct-scanned/Present windows must be captured through the server's readback/composition path; shared windows may opt out of direct scanout in the first version to guarantee content.
4. Wire pixel format is **BGRA/BGRX 8888, 32-bit, little-endian**. Source converts from its image byte order if needed.
5. Source captures full frame at subscribe, then coalesces damaged rectangles into a frame. One frame per window/peer outstanding; `WINDOW_ACK`/`PAINT_ACK` provide backpressure. Drop/coalesce stale damage rather than queueing unbounded frames.
6. Optional negotiated `deflate-raw` uses the runtime's built-in `CompressionStream`/`DecompressionStream`; raw is default. No new native codec.
7. B creates the proxy window and paints through `src/x11p` PutImage presenter or a small memfd-backed surface adapter; later DRI3/Present can reuse `x11p` when GPU import is available.

### 4.5 Input path

- B's mesh daemon owns the proxy window and selects key/button/pointer/focus/enter/leave events. On button press inside a proxy it takes an active pointer grab until release so drags continue outside the window.
- B sends window-relative motion, button, scroll, key and focus events. Keysyms are resolved via core `GetKeyboardMapping` + current modifiers; A maps keysym to its own keycode with raw keycode fallback.
- A injects through a **dedicated virtual master pointer/keyboard** created with XI2 `AddMaster` (Part A), using XTest `deviceid` and per-master focus/warp. This keeps A's local pointer/focus unaffected and isolates multiple peers.
- Fallback without Part A: core XTest with explicit target focus; accepts local pointer movement. A may reject remote input if no safe injection path.
- Input is rejected for unshared/destroyed windows and never sent to root/desktop. Override-redirect popups are proxied best-effort with pointer/keyboard grab while mapped.

### 4.6 Clipboard path

- Mesh daemon on each side is an X selection owner/requestor for `CLIPBOARD` and `PRIMARY`.
- Copy on A → source daemon requests selection content → sends to subscribed peers → B claims selection with the text; local paste works.
- Copy on B → B sends to A → A claims selection so remote app paste works.
- Text targets (`UTF8_STRING`, `STRING`, `TEXT`), size cap (e.g. 1 MiB; use INCR over 64 KiB), opt-in per peer. Binary/file transfer is out of scope.

### 4.7 Protocol and schemas

Wire frame (little-endian; one logical message):

```text
0   4  magic "DMSH"
4   2  version (1)
6   1  type
7   1  flags
8   4  sequence
12  4  metadata length (UTF-8 JSON)
16  4  payload length
20  4  payload encoding (0 raw, 1 deflate-raw)
24  M  JSON metadata
24+M N payload bytes
```

Limits: metadata ≤ 1 MiB, payload ≤ 16 MiB, one pending frame per window/peer unless a future streaming mode says otherwise.

| Type | Direction | Metadata / payload |
| --- | --- | --- |
| `HELLO` | either | `{proto:1,id,display,nonce,caps:["dirty","deflate-raw","clipboard"]}` |
| `CHALLENGE`/`AUTH` | both | nonces + HMAC-SHA256 token proof |
| `WELCOME`/`ERROR` | server | result/message |
| `WINDOW_LIST` | source→peer | `{windows:[WindowMeta]}` |
| `WINDOW` | source→peer | `{action:"add"|"update"|"remove",window:WindowMeta}` |
| `SUBSCRIBE`/`UNSUBSCRIBE` | peer→source | `{window:"host/display/xid",mode:"mirror",clipboard:true}` |
| `FRAME` | source→peer | `{window,serial,width,height,format:"bgra8888",full,rects:[{x,y,w,h}]}`; payload = concatenated rect rows, width*4 bytes/row |
| `WINDOW_ACK`/`PAINT_ACK` | peer→source | applied serial / backpressure |
| `INPUT` | peer→source | `{kind:"motion"|"button"|"key"|"scroll"|"focus",...}` |
| `CLIPBOARD_OFFER`/`REQUEST`/`DATA` | either | selection/mime/data |
| `PING`/`PONG` | both | connection health |

`WindowMeta`:

```json
{
  "window": "host/display/0x400001",
  "title": "Terminal",
  "class": ["xterm", "XTerm"],
  "geometry": {"x": 100, "y": 80, "width": 800, "height": 600, "border": 0},
  "override_redirect": false,
  "transient_for": null,
  "wm_type": "normal",
  "size_hints": {"min_w": 0, "min_h": 0, "max_w": 0, "max_h": 0},
  "parent": null
}
```

Mesh control socket (`mesh/control`; manager-created Unix stream, `0600`, inherited fd in worker; standalone tests may self-bind):

```text
$XDG_RUNTIME_DIR/dominux/mesh/control
```

Newline-delimited JSON (64 KiB max line, same request/response style as SUBSYSTEMS control sockets):

```json
{"id":1,"op":"status"}
{"id":2,"op":"list"}
{"id":3,"op":"share","window":"0x400001","peers":["laptop"]}
{"id":4,"op":"open","peer":"laptop","window":"desktop-a/1/0x400001"}
{"id":5,"op":"move","window":"desktop-a/1/0x400001","to":"laptop2"}
{"id":6,"op":"unshare","window":"0x400001"}
```

Config `~/.config/dominux/mesh.json` (mode 0600; state dir `STATE_DIR/mesh` per catalog):

```json
{
  "id": "desktop-a",
  "displays": [":1"],
  "listen": "127.0.0.1:7444",
  "peers": {
    "laptop": {
      "address": "100.64.0.3:7444",
      "token": "base64-32-byte-shared-token",
      "allow_clipboard": true,
      "allow_input": true
    }
  },
  "share": { "mode": "manual", "include_override_redirect": true },
  "fps": 20,
  "max_frame_bytes": 16777216,
  "mdns": false
}
```

One user-scope agent can serve multiple configured displays of that user; a window ID includes host/display/xid. `listen` defaults loopback; peer TCP listener is an application socket owned by the worker, not manager socket activation. The manager only activates `mesh/control`.

### 4.8 Files and changes

New files:

| Path | Responsibility |
| --- | --- |
| `projects/dominux/tools/service/catalog/mesh.js` | Frozen catalog definition from SUBSYSTEMS |
| `projects/dominux/src/subsystems/mesh/worker.js` | `run_mesh(ctx)`: manager env, inherited `control` fd, readiness, signals, lifecycle |
| `projects/dominux/src/mesh/wire.js` | DMSH frame header, metadata/payload framing/limits |
| `projects/dominux/src/mesh/protocol.js` | Message constructors/parsers, WindowMeta, input/clipboard shapes |
| `projects/dominux/src/mesh/handshake.js` | HELLO/CHALLENGE/AUTH HMAC, capability negotiation |
| `projects/dominux/src/mesh/config.js` | Config load/validate, peer/token storage, share policy |
| `projects/dominux/src/mesh/transport.js` | Direct TCP listener/connectors, queues, abstract transport for tests |
| `projects/dominux/src/mesh/loop.js` | Poll loop over control fd, X client fd, peer connections |
| `projects/dominux/src/mesh/peer.js` | Per-peer state/subscriptions/backpressure |
| `projects/dominux/src/mesh/source.js` | Local X window enumeration/metadata/damage subscriptions |
| `projects/dominux/src/mesh/capture.js` | GetImage + damage → BGRA frames, coalescing, direct-scanout guard |
| `projects/dominux/src/mesh/proxy.js` | Proxy window creation/update/override/transient placement |
| `projects/dominux/src/mesh/present.js` | Memfd surface + `x11p` PutImage presenter; later DRI3 |
| `projects/dominux/src/mesh/input.js` | B-side proxy input capture/grab/focus translation |
| `projects/dominux/src/mesh/inject.js` | A-side virtual master (Part A) + XTest/XI2 injection |
| `projects/dominux/src/mesh/clipboard.js` | Selection relay, text/INCR, opt-in |
| `projects/dominux/src/mesh/keys.js` | Keysym/keycode mapping and modifier translation |
| `projects/dominux/src/mesh/mdns.js` | Optional own mDNS over `rt:net` UDP; no Avahi |
| `projects/dominux/src/mesh/status.js` | Runtime status/control records |
| `projects/dominux/tools/cli/mesh.js` | `dominux mesh` peer/window/control CLI; service lifecycle via `dominux subsystem` |
| `projects/dominux/src/x11p/surface-bytes.js` | Memfd/CPU surface adapter for received frames |

Modified files:

- `js/rt/x11.js`, `js/rt/x11/wire.js`, `js/rt/x11/connection.js`, `js/rt/x11/channel.js`: setup auth (MIT-MAGIC-COOKIE from XAUTHORITY), client request builders for properties/QueryTree/GetImage/Damage/XTest/XI2/XGrab, and event decoding.
- `projects/dominux/src/x11p/{connection,presenter,present-putimage}.js`: auth-aware local display connection and raw-frame surface path.
- `projects/dominux/tools/dominux.js`, `tools/cli/help.js`: register `mesh` CLI (and consume `subsystem` from SUBSYSTEMS).
- `projects/dominux/src/subsystems/index.js`: static `WORKERS.mesh = run_mesh`; `scripts/standalone.js` remains reachable through worker map.
- `projects/dominux/src/config.js` / session profile component: optional mesh enable/peer config; no ad-hoc spawn from session components—service starts through catalog/supervisor.
- `projects/dominux/native/dominux_shim.{c,h}`, `src/backend/shim.js`: host-bound TCP and netlink wrappers.
- `projects/dominux/docs/{CLI,NETWORK,ARCHITECTURE,BACKEND}.md`, `systemd/README.md`: mesh service/catalog, control socket, trust/limits.

### 4.9 Milestones, tests and risks

| Milestone | Scope | Outcome |
| --- | --- | --- |
| **C0 — Existing remote X hardening** | Bind-address option for X11 TCP, auth/ xhost documentation, client auth setup in `rt:x11`. | Secure `DISPLAY=B:1` fallback works over a tunnel; auth-enabled DM servers are reachable by structured clients. |
| **C1 — Mesh service skeleton/transport** | Catalog `mesh`, worker map, inherited `mesh/control`, config/peer store, DMSH frame/handshake/transport, status/list over control socket. | Service starts via `dominux subsystem start mesh`; two agents do authenticated handshake and list windows. |
| **C2 — Proxy window + input** | Source window enumeration/Damage/GetImage, proxy window creation, memfd/PutImage presentation, basic input with Part A virtual master + XTest fallback, popup metadata. | xterm on A appears in B's WM; typing/clicking/scroll works; app remains on A. |
| **C3 — Move, clipboard, multi-peer** | Retarget/unsubscribe/subscribe, ack/backpressure/reconnect, text clipboard with INCR, override-redirect popups, multiple subscribers. | `dominux mesh move` retargets view without app restart; copy/paste works; two viewers can observe. |
| **C4 — Optional discovery/fast path** | Own mDNS over `rt:net` UDP (no Avahi), DRI3/Present fast path or dirty-tile compression, direct-scanout capture, per-user service documentation; Vulkan surface streaming notes. | Usable on WireGuard/Tailscale LAN; discovery optional; performance path defined. |

Tests (no real network):

- `tests/mesh-wire.test.js` — header/version/limits, fragmented/coalesced frames, invalid metadata/payload, deflate negotiation.
- `tests/mesh-protocol.test.js` — WindowMeta/input/clipboard/frame round-trip; retarget semantics.
- `tests/mesh-handshake.test.js` — HMAC vectors, bad token/replay/version rejection.
- `tests/mesh-peer.test.js` — in-memory fake transport: subscribe/unsubscribe, full frame/damage, ack/backpressure, multiple peers, reconnect.
- `tests/mesh-proxy.test.js` — fake X client/presenter: normal/override/transient proxy windows, memfd PutImage banding, no ID collisions.
- `tests/mesh-input.test.js` — B events → protocol → A virtual master/XTest deviceid mapping, keysym map, focus/grab, destroyed-window rejection.
- `tests/mesh-clipboard.test.js` — selection relay, opt-in, INCR, size cap.
- `tests/mesh-mdns.test.js` (C4) — fake `rt:net` UDP; no Avahi/network dependency.
- `tests/service-catalog.test.js` (foundation) — `mesh` record validates, `WORKERS.mesh` exists, standalone includes worker.
- Integration without network: two fake daemons over in-memory transport; optional two headless dominux states behind a Unix socket.

Risks:

- Capture correctness for direct-scanout/Present windows; verify or force composition/readback for shared windows.
- Raw BGRA damage is not enough for video/4K long-term; coalescing/ack/optional deflate is first, GPU encode later.
- Input grab/popup fidelity and keysym mapping across layouts need real GTK/Qt/terminal tests.
- Source WM remains geometry-authoritative; resizing/hiding is deferred and must be explicit in UI/docs.
- Clipboard is sensitive; opt-in, text-only, size-capped.
- Raw LAN TCP with HMAC authenticates but does not encrypt; require WireGuard/Tailscale or explicit opt-in; TLS/Noise later only with justification.
- `rt:x11` auth and event builders are prerequisites for DM-hosted displays; missing auth must be an explicit error, not silent failure.
- Wayland and non-X surfaces are not covered.

### 4.10 Vulkan network transparency later

Vulkan has no network-transparent command protocol. Do not attempt GPU-command remoting in this round. The fast path is **remote surface streaming**: app Vulkan stays local on A; A reads back/composites the surface (dmabuf/external memory or renderer readback), streams compressed frames/damage over the mesh transport, and B presents them in a proxy window. Virtio-gpu venus/virgl or Vulkan command remoting over TCP/vsock is research only; explicit sync and hardware encode are later surface-streaming optimizations.

---

## 5. Consuming ADR-0001 / SUBSYSTEMS

### 5.1 `mesh` catalog definition

`mesh` is the only new service and must match the SUBSYSTEMS catalog shape exactly:

```json
{
  "name": "mesh",
  "description": "dominux mesh agent",
  "scope": "user",
  "kind": "daemon",
  "provides": ["mesh"],
  "exec": { "builtin": "mesh" },
  "inherit": "never",
  "prefer": "builtin",
  "wants": ["dbus"],
  "after": ["dbus"],
  "sockets": [{ "name": "control", "path": "mesh/control", "mode": 384 }],
  "ready": "notify",
  "runtimeDir": "mesh",
  "stateDir": "mesh",
  "restart": "on-failure",
  "startLimit": { "count": 3, "intervalSec": 30 },
  "health": { "kind": "socket", "path": "mesh/control" },
  "enabledBy": []
}
```

- Scope `user`, no capabilities, no devices, no `user`/`group` fields. Runner is the user.
- The manager resolves `DOMINUX_RUNTIME_DIR` (`$XDG_RUNTIME_DIR/dominux`), `DOMINUX_SERVICE_STATE_DIR` (`STATE_DIR/mesh`), `NOTIFY_SOCKET`, and supplies the bound `control` listener on fd 3 with `DOMINUX_LISTEN_NAMES=control` or systemd `LISTEN_FDNAMES=control`.
- Worker entry: `dominux service exec mesh` → `src/service/worker.js` → `src/subsystems/index.js` `WORKERS.mesh = run_mesh` → `src/subsystems/mesh/worker.js`. `scripts/standalone.js` imports the worker map; catalog test verifies reachability.
- Worker sends `READY=1` only after control listener/state/config are initialized and peer/control paths work; sends `STATUS`, `STOPPING`, handles SIGTERM/SIGINT and exits 0. It must not bind/unlink `mesh/control` under a manager; standalone tests may self-bind.
- Peer TCP listener is not a catalog socket because it is an application network endpoint with configurable address/port; the worker owns it. Only `mesh/control` uses manager socket activation.
- Mesh has no root capabilities and no root ports. `wants`/`after` `dbus` are best-effort metadata only; core mesh works without D-Bus or a session bus. Cross-scope ordering is never relied on; no cross-scope `requires`.
- Service lifecycle uses `dominux subsystem list|status|start|stop|restart|log|enable|disable|install`; `dominux mesh` is the feature control CLI, not a second supervisor.

### 5.2 Multiseat session-per-seat contract

- No multiseat catalog daemon and no `dominux-seat.service`. The existing root DM (`dominux-dm.service`/`dominux dm`) is the coordinator. It spawns one session-per-seat worker/server instance per enabled seat.
- Session id is `<profile>-<seat>-<display>` (e.g. `dominux-seat0-1`, `dominux-seat1-2`). Session-scope services use `<STATE_DIR>/runtime/<session-id>`; state/log roots follow SUBSYSTEMS §7. The root coordinator's seat state is `/run/dominux/seats/<seat>.json`.
- Seat assignment, input routing and extra cursors live in the server (Parts A/B); the seat worker is a session coordinator, not a catalog service.
- Shared-GPU lease broker is a function of the existing root DM coordinator at `/run/dominux/seatd.sock`, not a new daemon/service. No catalogue entry, no unit.
- On hosts with real systemd, DM/session instances may use session-scoped units if installed, but the default is DM-spawned session workers; no new always-on user/system service is required.

### 5.3 Cross-scope and CLI split

- **Part A** is entirely in-server (`src/server/*`, `js/rt/x11/server/*`) and can be loaded without any service manager.
- **Part B** is per-seat session instances spawned by DM; it does not depend on `mesh` and does not require a user supervisor daemon.
- **Part C** is the user-scope `mesh` service; it may use a session's X display/DBus opportunistically, but never requires a session-scope service to be ordered before it. Mesh core depends only on its own control socket, config/state, X client connection and peer transport.
- CLI split:

| Command | Owns |
| --- | --- |
| `dominux service` | Existing session/update units and `service exec <worker>` entry; unchanged meaning. |
| `dominux subsystem` | Catalog service lifecycle/status/plan/log/install/doctor. `dominux subsystem start mesh` starts the mesh service. |
| `dominux seat` | Seat config validation/plan/list/status and lease/socket status; no daemon start verb (DM/coordinator owns lifecycle). |
| `dominux mesh` | Mesh control client: status/list/share/unshare/open/move/peer; talks to inherited `mesh/control`; never launches a daemon itself. |
| `dominux dm` | Existing display manager; reads seats, spawns per-seat session instances, hosts optional lease broker socket. |

- `tools/dominux.js` registers `seat` and `mesh` in `COMMANDS`; `tools/cli/help.js` documents them; `tools/session/*` continues to use `tools/service/*` for catalog workers and never spawns mesh directly.

---

## 6. Consuming ADR-0002 / ADR-0003 / VENDORING

### 6.1 Dependency decisions by rung

| Capability | Rung | Decision |
| --- | --- | --- |
| Device discovery/hotplug | **a** | sysfs + netlink `NETLINK_KOBJECT_UEVENT` through base-shim syscalls. Own optional parser for `/run/udev/data` `ID_SEAT`; **no libudev**. |
| Input/seat kernel APIs | **a** | evdev ioctls and `EVIOCGRAB` through `dx_*`; no libinput/libudev. |
| KMS leases | **a** | DRM ioctl (`CREATE_LEASE`, revoke/get) through base-shim syscall wrappers; no libdrm runtime dependency. |
| WireGuard / mesh transport | **a** | Kernel WireGuard interface, managed externally or via future generic-netlink syscall path; no userspace crypto stack. Tailscale only external rung (f) if user configures it. |
| Mesh peer auth | **b** | Per-peer 32-byte token + HMAC-SHA256 using runtime crypto/`rt:token`; no new library. libsodium (ISC) only if a future encrypted transport justifies rung (c). |
| LAN discovery | **b** | Own mDNS/DNS-SD in JS over `rt:net` UDP; **no Avahi**. |
| D-Bus/logind integration | **b** | Existing `src/dbus` client/server codec; add fd passing; **no libsystemd/sd-bus**. |
| Mesh protocol / X11 client / XTest / XI2 / Damage | **b** | Own JS in `js/rt/x11` and `src/mesh`; reuse `src/x11p` presenter. |
| TailRemote | forbidden | AGPL-3.0; never vendored or embedded. No WebRTC/HEVC/browser viewer this round. |
| libudev, Avahi, libsystemd | avoid | Not dependencies; sysfs/netlink, own mDNS and `src/dbus` cover the requirements. |

### 6.2 Feature `.so` decision

No new feature `.so` is created for this feature:

- `libdominux-seat.so.1` is **not** created. Seat/card/VT/config policy is JS; all required kernel operations are syscall-level base-shim wrappers.
- `libdominux-mesh.so.1` is **not** created. Mesh protocol, X11 client, token HMAC, mDNS and transport are JS over `rt:*` and the base shim.
- If a later native codec/crypto/transport is justified, it must be a separate lazy `libdominux-<feature>.so.1` with hidden visibility, flat `dx<feat>_*` ABI, ABI version, <= 512 KiB stripped, manifest/audit/notices, and degradation on missing library. No such need is demonstrated now.
- The base shim remains <= 128 KiB stripped with C-runtime-only NEEDED entries; the added syscalls must be audited and sized.

### 6.3 Base-shim additions

All additions are syscall-level (rung a), not display policy:

| Symbol | Purpose |
| --- | --- |
| `int dx_ioctl_val(int fd, unsigned long request, long value)` | Scalar ioctls such as `EVIOCGRAB`; `dx_ioctl` passes a pointer and is wrong for these. |
| `int dx_socket_netlink(int protocol)` / `int dx_bind_netlink(int fd, unsigned int groups)` | `NETLINK_KOBJECT_UEVENT` for hotplug; generic-netlink operations later. |
| `int dx_bind_tcp_host(int fd, const char *host, int port)` | Bind mesh/X TCP to a specific WireGuard/Tailscale/loopback address; IPv4 numeric first, IPv6 if straightforward. |
| `int dx_connect_tcp_host(const char *host, int port)` | Mesh peer connections and future X TCP client. |
| `int dx_drm_create_lease(int fd, const uint32_t *ids, uint32_t count, uint32_t flags, uint32_t *lease_id, int *lease_fd)` | KMS lease ioctl wrapper; returns a lease fd. |
| `int dx_drm_revoke_lease(int fd, uint32_t lease_id)` (and get/list if needed) | Lease lifecycle/revocation. |
| Consume `dx_socket_dgram_unix`, `dx_dup3`, `dx_peer_cred` | Required by SUBSYSTEMS M1 for notify/control/socket activation and peercred. Do not reimplement; verify available in base shim. |

- No `sendto/recvfrom` generic-netlink configuration is added now; mesh uses existing kernel WireGuard interfaces. If dominux later manages WireGuard peers, add the minimal generic-netlink send/receive syscall wrappers under the same rung (a) review.
- `native/layout.c` verifies any shared kernel struct offsets (`drm_mode_create_lease`) against JS layouts; C wrappers construct UAPI structs without exposing vendor types.
- Update `native/README.md`, `docs/BACKEND.md`, `src/backend/shim.js` symbol table, `native/libs.manifest` base ABI symbol list, and `scripts/audit-native.sh` expectations.

### 6.4 `rt:x11` and x11p changes

- Add MIT-MAGIC-COOKIE setup auth to `js/rt/x11/wire.js`/`x11.js` (read `XAUTHORITY`/explicit auth file); an auth failure is an Error value, not a silent retry.
- Add client request builders for `GetImage`, Damage, QueryTree/properties/ConfigureWindow, XTestFakeInput, XI2 AddMaster/XIWarpPointer/focus/grab; add minimal event decoding for mesh/core events.
- Keep `rt:x11/server/*` pure protocol/state code untouched by client auth except shared codecs; no server dependency on mesh.
- Add x11p raw/memfd surface adapter and auth-aware connection; reuse `present-putimage.js` rather than duplicating PutImage framing.
- No Rust dependency; no new `rt:` module requiring a Cargo change unless the runtime team chooses to stage client helpers as part of existing `rt:x11`.

### 6.5 Build, staging, doctor and docs changes

- No new vendored sources, no new licence notices, no new feature `.so` manifest entries. Update the base-shim ABI symbol list and audit/size budget; the release build must still pass `readelf -d` NEEDED allowlist and base ≤ 128 KiB.
- `scripts/standalone.js` must statically include `tools/cli/{seat,mesh,subsystem}.js`, `src/service/worker.js` and therefore `src/subsystems/index.js` with `WORKERS.mesh = run_mesh`. No worker may be dropped by `jsrex compile`.
- `tools/service/catalog/mesh.js` must be imported by the catalog index and covered by the foundation catalog test.
- `dominux doctor` adds rows for: seat config validity, card/input/VT overlap, lease socket/DRM lease capability, sysfs/netlink availability, `ID_SEAT` source, logind availability, Xauth root/user separation, mesh control socket/state/config, token file mode, TCP bind address (warn on non-loopback without WireGuard/Tailscale), and no libudev/Avahi dependency expectations.
- Docs: `docs/CLI.md` (`seat`/`mesh` split), `docs/VT.md` (`handover`/`seat`/`none`, no global gate for concurrent seats), `docs/NETWORK.md` (bind address, mesh trust/no cloud), `docs/ARCHITECTURE.md` (in-server MPX, per-seat servers, user mesh agent), `docs/BACKEND.md` (new shim symbols), `systemd/README.md` (mesh catalog service, DM per-seat sessions, no seat daemon).
- Mandatory gates: `sh scripts/check.sh` including native export/NEEDED/size/reproducibility checks; `jsrex test 'projects/dominux/tests/**/*.test.js'`; no test requires a real network, systemd, logind, DRM hardware or X server. Missing netlink/lease/logind/optional discovery degrades to Error/status hint, never crashes.

---

## 7. Open questions and proposed amendments

1. **Lease socket ownership without a daemon.** `/run/dominux/seatd.sock` is intentionally hosted by the existing root DM coordinator, not a separate `seatd` service. If a future host has no DM but wants shared-GPU multiseat, a root coordinator instance or system-scope helper would be needed; that is outside this round and would require an ADR-0001 service definition.
2. **WireGuard interface management.** Mesh consumes an existing kernel WireGuard/Tailscale/LAN interface. If dominux should create/configure WireGuard interfaces itself, that needs a system-scope generic-netlink integration (base-shim `sendto`/`recvfrom` additions and privileges), not the user-scope mesh agent. No userspace crypto stack is proposed.
3. **Mesh multi-display scope.** The catalog defines one user-scope `mesh` agent. This spec has it serve all configured displays of that user via `displays: [":1", ...]`. If per-display isolation or multiple independent mesh identities per user are needed, revisit; do not silently create multiple un-catalogued workers.
4. **`wants`/`after` `dbus` across scopes.** The mesh record follows SUBSYSTEMS' catalog answer. It is treated strictly as best-effort metadata; mesh core readiness never waits on session D-Bus, and no cross-scope ordering/`requires` is used. If the foundation later forbids even this metadata, remove those two fields without changing mesh behaviour.
5. **Per-user vs per-session `dbus`/`audio`.** Kept session-scoped per foundation default; each seat has its own private runtime/bus. If a later decision makes them user-scoped, two seats of the same user would share names and runtime paths; that is a separate SUBSYSTEMS decision.
6. **Fast user switching on one physical seat.** This spec supports parked session-per-VT servers in `handover` mode and fresh servers per login. True concurrent same-output sessions (two users visible on one monitor) are not a requirement; if needed, use KMS leases with separate outputs or a compositor-level session switch later.
7. **Native feature library.** None is proposed now. If profiling shows JS HMAC/compression/X11 client parsing is a bottleneck, a `libdominux-mesh.so.1` within 512 KiB is the only candidate; it must follow ADR-0003/ADR-0002 and not merge into the base shim.

**Proposed foundation amendment:** none. The apparent `seatd.sock`/no-daemon tension is resolved by hosting the lease socket in the existing root DM coordinator; cross-scope `wants/after dbus` is metadata only and never an ordering dependency.

---

## Milestone checklist

### A0 — Master state model
- [ ] Introduce `MasterPair` model, core aliases and master/device helpers in `src/server/input/*` and `js/rt/x11/server/input/*`
- [ ] Split `src/server/input.js` and `js/rt/x11/server/grabs.js` without changing observable behaviour
- [ ] Update migration snapshot/restore for multiple masters (versioned) and existing input tests

### A1 — Two live masters
- [ ] Resolve evdev sources from live master/slave attachments; remove hardcoded `2/3` master mapping
- [ ] Give each master pointer path/buttons/position, keyboard focus and XKB state
- [ ] Deliver core events only from core masters; emit master `deviceid` and slave `sourceid` for XI2
- [ ] Draw software cursors for all masters with per-master damage

### A2 — MPX protocol compatibility
- [ ] Make active grabs, freeze queues, `AllowEvents` and passive-device matching per master
- [ ] Implement device-aware `XIQueryPointer`, `XIWarpPointer`, `XIChangeCursor`, `XISetFocus`, `XIGetFocus`, `XIGrabDevice`
- [ ] Fix `XIGetClientPointer` reply and use ClientPointer for core pointer requests
- [ ] Honour `deviceid` in `XTestFakeInput` and per-master XKB `deviceSpec`
- [ ] Implement XFixes barrier geometry/devices and `XIBarrierReleasePointer`

### A3 — Cursor, hotplug and migration polish
- [ ] Add shared cursor image cache and MRU hardware cursor plane selection with software fallback
- [ ] Sync per-master LEDs/repeat settings and clean up removes on `RemoveMaster`
- [ ] Map core master to `wl_seat` 1 without regressing existing Wayland seat behaviour
- [ ] Snapshot/restore multiple masters and cursors; verify with migration tests

### B0 — Seat resource scoping
- [ ] Add card/output/input allowlists and explicit VT/no-auto-activate config
- [ ] Filter `outputs`, hotplug rescan and display heads to the seat's assigned resources
- [ ] Add lease configuration plumbing and seat validation models

### B1 — Session-per-seat DM
- [ ] Implement `/etc/dominux/seats.json` model, validation, plan and `dominux seat` read/config CLI
- [ ] Spawn one seat session instance per seat from the existing DM coordinator; session id `<profile>-<seat>-<display>`
- [ ] Parameterize display/VT/seat/VT mode/auth/log/display-file paths; remove seat0/tty1 hardcodes
- [ ] Use a fresh cookie and server per login; keep root auth file separate from user copy; per-display session lock

### B2 — Devices, VT modes and logind
- [ ] Add sysfs + netlink uevent discovery and own optional `/run/udev/data` `ID_SEAT` parsing (no libudev)
- [ ] Add `EVIOCGRAB` via `dx_ioctl_val`, input pause/resume and resync-on-resume
- [ ] Implement `vtMode` `handover`/`seat`/`none`; remove global active-VT gating for concurrent seats
- [ ] Add logind D-Bus seat/session/TakeDevice support via `src/dbus` with fd passing; no libsystemd
- [ ] Park session servers on VTs for fast switching without cookie reuse

### B3 — Shared-GPU KMS leases
- [ ] Implement KMS lease struct/ioctl wrapper and `src/backend/lease.js` card/lease path
- [ ] Host `/run/dominux/seatd.sock` in the existing root DM coordinator (no seatd daemon)
- [ ] Implement JSON+SCM_RIGHTS lease/release/revoke protocol and per-seat lease object validation
- [ ] Support concurrent same-card seats with leases; fall back to separate cards or single-active handover

### C0 — Existing remote X and auth client
- [ ] Add host-bound TCP bind for X11 and document xhost/cookie policy
- [ ] Add MIT-MAGIC-COOKIE setup auth to the `js/rt/x11` client
- [ ] Add minimal X11 client request/event helpers needed by mesh

### C1 — Mesh service skeleton and transport
- [ ] Add `tools/service/catalog/mesh.js`, `WORKERS.mesh`, `src/subsystems/mesh/worker.js` and `dominux service exec mesh`
- [ ] Implement DMSH framing, config/peer store, HMAC handshake, peer transport and inherited `mesh/control`
- [ ] Report readiness via notify; verify worker static import in standalone/release tests

### C2 — Proxy windows and basic input
- [ ] Enumerate local windows and capture initial/damage frames via `GetImage`/Damage with direct-scanout guard
- [ ] Create/update normal/override/transient proxy windows on B and paint via `x11p` PutImage/memfd surface
- [ ] Implement B input capture/grab/keysym mapping and A injection through Part A virtual master + XTest deviceid (with fallback)
- [ ] Reject input for unshared/destroyed windows; keep source window alive on A

### C3 — Move, clipboard and multi-peer
- [ ] Implement retarget (`move`) by unsubscribe/subscribe and proxy close/open; focus follows
- [ ] Add frame ack/backpressure/coalescing and reconnect handling
- [ ] Add opt-in text clipboard relay with INCR and size caps
- [ ] Support multiple subscribers and override-redirect popup placement

### C4 — Optional discovery and performance
- [ ] Implement optional own mDNS/DNS-SD over `rt:net` UDP (no Avahi) with fake-transport tests
- [ ] Add DRI3/Present or dirty-tile/compression fast path using existing `x11p` and runtime compression
- [ ] Add direct-scanout/readback capture verification and Vulkan surface-streaming notes
- [ ] Update doctor/security/status docs for mesh bind/trust and per-seat sessions
