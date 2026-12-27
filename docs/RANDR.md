# RandR in the dominux X server

The generic RANDR extension lives in `js/rt/x11/server/ext/randr.js`; the
dominux backend publishes its output table through `hooks.ext.randr.outputs(state)`,
applies `SetCrtcConfig` through `hooks.ext.randr.configure(state, change)` and
refreshes connectors through `hooks.ext.randr.rescan(state)`.

## Outputs and modes

- Every `/dev/dri/cardN` is opened at start-up. All connectors from all cards
  appear in `GetScreenResources`, connected or not.
- Connector and CRTC ids keep their DRM value on card 0 and are namespaced with
  the card index on other cards, so two GPUs cannot collide.
- A connector name that exists on more than one card is prefixed with its card
  index. `backend.outputs` keeps `cardIndex`, `cardPath`, `connectorId` and the
  real `drmCrtcId` for KMS.
- `GetOutputInfo` and `GetScreenResources` list every mode the connector
  reports. `GetCrtcInfo` reports the active mode and geometry.
- `config.mode` (name or `WxH`) forces the start-up mode of the chosen primary
  output. Other usable connected outputs on the driven card take their
  preferred mode (then largest area, then highest refresh).
- The backend output table is rebuilt with `merge_outputs` and a layout
  selection: active heads carry real `x/y/width/height/mode`, and inactive or
  disconnected outputs remain enumerable.

## Multi-head scanout (M1)

At start-up the server enumerates every connected output with a usable mode on
the **primary card** and assigns each one a distinct CRTC (`pick_crtc`, honouring
`possibleCrtcs`) and a primary plane. One Vulkan device/renderer is shared by all
heads, and it is selected for the driven card rather than by enumeration order:
`create_vulkan` receives the card path, reads its vendor/device and PCI slot
from sysfs (`device/vendor`, `device/device`, `device/uevent` `PCI_SLOT_NAME`;
a caller-supplied `deviceUUID` is also honoured), requires a device with a
GRAPHICS|COMPUTE queue that advertises `VK_EXT_external_memory_dma_buf` and
`VK_KHR_external_memory_fd`, and matches vendor/device, PCI bus/device/function
(when both sides report it) and normalised deviceUUID. It logs
`dominux: Vulkan device <deviceName> (<vendor>:<device>) card <path>`; an
unidentifiable card or unmatched device is an error.

Each head allocates three scanout targets. The default target is a KMS dumb
buffer exported through PRIME and imported into Vulkan with `SCANOUT_USAGE`
(`TRANSFER_SRC | TRANSFER_DST | COLOR_ATTACHMENT`), an explicit LINEAR DRM
modifier layout whose `rowPitch` is the dumb pitch, and a
`vkGetImageSubresourceLayout` check that the imported rowPitch equals that
stride. A failed import or a pitch mismatch destroys the imported image and
falls back to an owned linear scanout image (`create_scanout_image`) exported
as a dmabuf, imported to a GEM handle and wrapped in an FB2. If creating the
targets fails outright, `head-prime` retries with three owned
`create_scanout_image` exports; only if that also fails does `head-scanout`
fall back to a CPU dumb-buffer pair. The renderer refuses a target whose format
is not B8G8R8A8_UNORM or whose usage lacks `COLOR_ATTACHMENT`, so a mismatched
import fails instead of scanning black.

Per-head records live in `backend.heads` (`head-model.js` / `head-scanout.js`).
Each head carries its KMS identity (`cardIndex`, `cardFd`, `connectorId`,
`drmCrtcId`, `planeId`, `cursorPlaneId`, `mode`, `modeId`), position/size, and
its own scanout buffers, flip state, missed-damage lists and residual damage.
The original scalar fields (`backend.kms`, `drmFd`, `exportImages`, `exportFbs`,
`primeFront`, `primeFlipTo`, `flipPending`, `modeSet`, ...) remain as aliases of
the primary head so the single-output path and older helpers keep working.
Attach allocates the primary plane (and the cursor plane for startup heads), mode
blob and scanout targets but does not program the CRTC (`modeSet = false`,
`firstFrame = true`). The first composed
frame for a head issues `SETCRTC` with the composed framebuffer instead of a page
flip; startup heads and hotplug/RandR-enabled heads all wait for that frame. A
failed first commit is logged and the head stays pending with full residual
coverage for a later retry. If a head cannot get a plane, scanout targets or a
mode blob at attach, it is logged and skipped; the server only fails when zero
heads can be enabled.

The virtual root spans the layout bounding box (`layout_bounds`): for the usual
left-to-right three-monitor case, 1920x1080 + 1920x1080 + 1680x1050 gives a
5520x1080 root. `state.screen`, the root window size and millimetres, pointer
clamp, evdev device bounds / coordinate scaling, and the magnify view are all
recomputed by `relayout_screen` whenever a head moves, changes mode, enables or
disables. A layout or mode change carries full-root damage and invalidates the
wallpaper cache. When the active layout shrinks back to one head, the root image
is resized to that head and the old virtual-root image is freed.

### Presentation

- Composed multi-head frames land in one virtual-root Vulkan image sized to
  `state.screen`. `compose_rects`/`compose_damage` still run unchanged against
  root coordinates (wallpaper, windows, borders, splash and software cursor).
  The root wallpaper cache spans the virtual root, while the splash frame
  (`splash.js`) is sized to the primary head and the box `splash_damage` pushes
  is the primary head's rectangle (falling back to the root screen when no head
  is known).
- For each head whose local crop intersects the new root damage (or its own
  residual/first-frame damage), the server acquires a free export buffer, blits
  only that head's crop from the virtual root into the export image, and flips
  that head's CRTC. Idle heads are not written. Each export buffer tracks the
  local damage it missed while it was off screen; damage for a head whose flip
  is still in flight is kept as per-head residual damage and presented on the
  next free flip.
- `poll_fds` includes every opened card fd plus input fds. `drain` reads all
  cards with `read_drm_events` and routes `DRM_EVENT_FLIP_COMPLETE` by
  `(cardIndex, crtcId)` to the matching active head; unknown or disabled CRTCs
  are ignored.
- The Present/vblank clock remains one canonical clock anchored to the primary
  (or first active) head's real flip event. Other heads complete using
  `current_msc` on that clock. A composed frame binds the awaiting presents to a
  frame token containing every head that will carry it; the presents complete
  only after all of those heads have flipped (or the flip fails / the entry
  expires). Present source retention and idle-fence release use `heads_flipping`
  (every active head's pending flip/await/staged state, not just the primary
  alias), so PresentIdleNotify and the source idle fence wait until every head
  has stopped flipping.
- Direct scanout is refused while more than one head is active
  (`scanout.js` guard and `present_direct`), and stays on the composed path for
  the multi-head virtual root. The single-head path keeps its direct-scanout
  and direct-to-export prime/CPU presentation unchanged.
- Hardware cursors are disabled in multi-head mode: the pointer is composed as
  a software ARGB cursor into the virtual root and consequently reaches the
  head crop under the pointer. Single-head keeps the hardware cursor plane.

### `SetCrtcConfig` contract

`hooks.ext.randr.configure(state, change)` receives:

```
{ crtc, crtcId, outputId, outputIds, mode, modeId, x, y, rotation, reflect, off, primary }
```

and returns `{ ok, status }` (`Success` 0 / `Failed` 3) or an `Error`. Backend
behaviour:

- **Position/primary change** (same mode): updates the head position and
  relayouts screen/root/view/input bounds, damages the new layout, and leaves
  scanout buffers and CRTCs untouched.
- **Mode change**: allocates new scanout targets and a mode blob first, commits
  the CRTC with the new fb/mode, and only then releases the old targets. A
  failure releases the new allocation and leaves the old head, mode and screen
  unchanged.
- **Off / mode None / no outputs**: disables only that head's CRTC, cancels its
  pending flips and present tokens, frees its buffers, relayouts the remaining
  root (shrinking when the disabled head defined an edge) and damages it. Other
  heads are untouched; disabling the primary moves the primary flag to an
  active head.
- **Re-enable**: an already-known inactive output can be enabled again on the
  same or a free CRTC; its old record is replaced with fresh resources. The
  fresh head defers its first `SETCRTC` until its first composed frame, like a
  startup or hotplugged head.
- **Validation**: cloning (`outputIds.length > 1`, or a CRTC already used by
  another active head), moving an active output off its bound CRTC, and any
  non-zero rotation/reflection are rejected with `Failed`; no KMS call is made.

### Rescan and hotplug (M2)

`hooks.ext.randr.rescan(state)` refreshes connectors per card, rebuilds the
output table and auto-syncs heads on the driven card. Hotplug is event-driven:

- `drm-drain.js` collects `DRM_EVENT_HOTPLUG` per card in
  `backend.hotplugEvents` and schedules a per-card debounced rescan
  (`hotplug.js`: 80 ms debounce, one 350 ms settle retry for USB-C/DP alt-mode
  and EDID settle). Repeated events on a card coalesce and slide the debounce;
  the 5 s fallback rescan still runs when no hotplug is pending.
- The poll timeout includes the next debounce/retry/fallback deadline
  (`kms-timeout.js` via `rescan_wait`), so the loop wakes without waiting for
  the 5 s timer. `randr_serial.js` serializes every `SetCrtcConfig` and rescan:
  an auto-enable/remove never interleaves with a client configure.
- Card refresh errors are isolated per card (logged once) so a wedged secondary
  card cannot stall the loop. Only the driven primary card is auto-managed;
  connectors on other cards are still enumerated inactive and explicit
  cross-card enables remain rejected.

**Auto-enable.** Any connected connector on the driven card with a sized mode,
no head and no explicit RandR disable gets its preferred mode (`pick_mode`;
`config.mode` overrides only the configured primary output), a free CRTC and
plane, and placement right of the existing layout (`auto_place`). The new head
allocates its plane/mode blob/scanout targets without committing the CRTC yet
(`modeSet = false`), updates layout, root, screen, millimetres, view, pointer
clamp, input bounds and wallpaper, damages its full box and emits RandR events
(`notify_hotplug` with added/changed produces `OutputChange`, `CrtcChange`,
`ResourceChange`, `ScreenChangeNotify`). The first composed frame commits its
CRTC. A failure (no CRTC/plane, or target/mode-blob allocation) releases partial
allocations and fds/mode blobs, leaves existing heads untouched, leaves the
output connected but inactive, logs once and retries on a later rescan; a
failed first commit is logged and retried with the next composed frame. A
connector that appears before it reports modes is picked up by the settle retry
or the 5 s fallback once modes appear.

**Auto-disable.** An active head whose connector vanished, disconnected or
became unusable has its CRTC disabled first, then pending flips and present
frame tokens are cancelled/completed (so client fences cannot stick), scanout
targets/images/fbs and the mode blob are released, the head is removed and the
layout is recomputed (remaining heads shift to re-origin at 0, pointer/input
bounds clamp, remaining heads are damaged). The first remaining head is
promoted to primary when the primary disappears (updating `state.randrPrimary`
and clearing the stale clock anchor). Other heads keep scanning uninterrupted.
Disconnecting every head keeps the server alive on a minimal 1x1 screen with a
single log line; a later replug restores the layout and presentation path.

**Identity and flapping.** Connect/disconnect flapping inside one debounce
window coalesces without tearing down the head. A connector that reappears
with a new id/name (DP-1 ↔ DP-2, USB-C glasses) is treated as remove+add: the
old head is disabled, released and removed, and the new connector gets a fresh
output record/id and head. Repeated unplug/replug cycles release every fb,
export image, GEM handle, fd and mode blob (`DESTROYPROPBLOB`). A previously
disabled output (RandR `--off`) stays off across rescans until explicitly
re-enabled. When the active layout shrinks back to one head, the sticky
multi-head flag is cleared: the single-head presenter and hardware cursor are
restored, the root image is resized to the remaining head (the old virtual-root
image is freed), and direct scanout becomes eligible again.

`SetScreenSize` is clamped to the active layout floor (it can grow the root
framebuffer for a pending mode, never shrink below the heads) and updates the
config timestamp and `ScreenChangeNotify`. `SetOutputPrimary` reaches the
backend through the optional `hooks.ext.randr.primary` hook so head primary
flags, the canonical clock anchor and `state.randrPrimary` stay in sync.

## Known limitations / follow-ups

- **M3**: per-head direct scanout is not implemented; with more than one
  active head the composed virtual-root path is always used. Single-head direct
  scanout is restored when the layout returns to one active head.
- **M3**: hardware cursor planes per head and per-head colour management are
  follow-ups; multi-head currently uses the software cursor and no per-head
  gamma.
- **M3**: hotplug auto-enable/remove is limited to the driven primary card.
  Connectors on other cards stay enumerable inactive and enabling them is
  rejected until multi-GPU support. VT ownership drops and re-takes DRM master
  only on the driven card.
- **M3**: a hotplugged head that becomes the only head is restored to the
  single-head path, but its hardware cursor plane is only installed when the
  head already carried cursor-plane metadata from start-up (the hotplug and
  RandR re-enable paths do not query a cursor plane).
