# Live migration of a seat

A **seat** in dominux is one running server instance bound to one DRM device:
the KMS scanout, the input devices it owns, and the entire X server state that
clients see. Migration moves that seat to another dominux instance while its
clients observe, at worst, a bounded stall.

This document defines the model, the state that moves, the state that cannot,
and the invariants a client must never see violated. The code in
`src/server/migrate/` implements the state half: snapshot, wire, plan and
restore.

> Status: snapshot/restore/wire/plan are implemented and tested. DRM, input and
> socket handoff are specified here and require the runtime wiring listed at the
> end. There is no end-to-end migration entry point yet.

---

## 1. What a seat contains

| Layer | State | Owner today |
| --- | --- | --- |
| Device | DRM card, CRTCs, connectors, modes, planes, cursor plane, master/lease | `src/backend/drm*`, `display.js` |
| Scanout | Vulkan instance/device/queues, scanout images, framebuffers, page-flip fence | `src/backend/vk*`, `framebuffer.js` |
| Input | evdev fds, EVIOCGRAB, libinput-equivalent axis state, repeat timers | `src/backend/evdev.js`, `src/server/input.js` |
| X core | `state.clients`, `state.nextClientId/Base`, resource table, atoms, screen/visual/depth tables, time | `rt:x11/server/state.js` |
| Windows | tree + sibling order + geometry + border + attributes + event masks + properties + redirect + painted flag | `windows.js`, `properties.js`, `ext/composite.js` |
| Drawables | GCs, colormaps, RENDER pictures, glyph sets, regions, cursors, fonts | `core/*`, `ext/render-*`, `ext/xfixes.js` |
| Pixels | window images, pixmap images, depth-1 bitmaps, damage accumulation | `drawables.js`, `render_ops.js` |
| IPC | selection owners, grabs (active/passive), focus, pointer/keys, XKB mods, keymap overrides | `selections.js`, `grabs.js`, `input.js`, `keymap.js` |
| Extensions | RANDR CRTC overrides/primary/selection, XI2 client pointers/cursor/passive grab, XFIXES selections/cursor names/barriers, DAMAGE, COMPOSITE, RENDER, PRESENT, MIT-SHM, SYNC, XKB | `ext/*` |
| Wayland | `wl_display`, globals, `wl_surface`/`xdg_surface` tree, shm and dmabuf buffers, seat, data devices | `src/wayland/*` |
| Sockets | accepted unix/TCP fds, per-client input buffer, output queue, fd queue | `connection.js`, `loop.js` |

The generic state is exactly the `rt:x11/server/state.js` record. The snapshot
module does not invent a parallel model: it walks `state.resources`,
`state.clients`, `state.selections`, `state.input`, `state.atoms` and the
whitelisted extension fields.

---

## 2. Migration model

```
   source seat                         destination seat
   ───────────                         ────────────────
1. QUIESCE   stop dispatch, drain GPU
             in-flight requests only
2. SNAPSHOT  take_snapshot(state)      (may run concurrently:
             capture pixmap readbacks   open DRM, Vulkan, evdev)
3. TRANSFER  encode_snapshot → frame → dedicated channel → decode
4. RESTORE                             restore_state(snapshot)
                                       re-upload pixels, rebuild tree,
                                       acquire DRM master, rebuild input
5. RESUME    ack, forward socket bytes destination dispatch loop runs
```

### Definitions

- **Cold**: the source is stopped, its snapshot is on disk, clients have already
  disconnected. Only server state moves; no socket or device handoff is needed.
- **Warm**: the seat is quiesced, clients are told to reconnect (or their
  connections are allowed to close), and they rebuild their own state on the
  destination. Server state still moves, so windows and pixmaps reappear, but
  new resource IDs, a new setup handshake and client-side reinitialisation are
  expected. This is the fallback for unix clients when the source cannot stay
  alive as a relay.
- **Live**: clients keep the same X connection and the same sequence space. The
  source stalls dispatch for a bounded pause (target < 100 ms, hard ceiling
  250 ms) and then either relays bytes to the destination or transfers its
  socket. No client sees a disconnect, a reset sequence number, or a reply for
  a request the destination did not execute.

### Quiesce rules

Quiesce is a state machine, not a global lock:

1. Set `state.migrating = true`; the loop stops calling `receive` for client
   sockets but keeps reading bytes into `client.input` (bounded by the existing
   `MAX_INPUT`). This preserves TCP backpressure and never drops a byte.
2. Finish every request already framed in `client.input` — a request is atomic
   at the dispatch boundary. A partial trailing frame stays in `client.input`
   and moves with the client snapshot.
3. Stop accepting new clients. Existing clients' `out` queues are flushed; a
   partial write remains in `client.pending` and moves in the snapshot.
4. Flush the renderer (`renderer.flush({ wait: true })`), then capture pixmaps
   with `renderer.readback` (the existing drawable image path). A present or
   DRI3 fence in flight is waited on or reported lost.
5. Only after all of the above does `snapshot_state` run. Any request that
   arrives during steps 2–4 is buffered for the destination, never executed by
   both sides.

The pause is bounded by step 4's GPU drain. Pixmap capture reads only drawables
the destination needs; a client-owned dmabuf that cannot be read is reported by
`plan.js` instead of blocking the pause.

---

## 3. What cannot migrate

These are kernel or client-owned objects. No serialization makes them portable.

| Object | Why | Degradation |
| --- | --- | --- |
| Open DRM fd / DRM master / lease | fd is per-process; master is exclusive | source drops master, destination opens the card and calls `drmSetMaster` |
| evdev fd / `EVIOCGRAB` | fd is per-process | source releases grab, destination opens and grabs its own devices, or receives fds with `SCM_RIGHTS` on the same host |
| Vulkan instance/device/queues/scanout images | driver objects, not serializable | destination creates its own and repaints from restored pixmaps |
| DRI3 dmabuf pixmaps and `BufferFromPixmap` handles | client-owned GEM buffer + fd | read back through the server GPU when possible; otherwise recreate an empty pixmap and emit `Expose`/damage; the client must allocate a new buffer |
| DRI3/Present fences and syncobjs | fd-backed GPU timeline | signal completion at the destination (or recreate the fence object); never carry the fd |
| MIT-SHM segments | fd/anonymous mapping | copy bytes if still mapped; otherwise the segment is lost and clients using it must reattach |
| GLX contexts, EGL/GL driver state, pbuffers | client-side driver | lost; the client must recreate. GLX requests answer normally but old context IDs are invalid |
| Wayland dmabuf buffers | client-owned GEM | lost; the client is expected to attach a new buffer. shm buffers are copied |
| Pending fds in `client.outFds` / `client.fds` | SCM_RIGHTS queue | reported lost; a client waiting for an fd must retry |
| Frozen pointer events in `grabs.pending` | queued input not yet delivered | discarded; the pointer is thawed on restore |
| Server-local selection bridge (`state.localSelectionClient`) | a JS closure, not a socket | the Wayland clipboard owner is re-established on the destination; X selection ownership is reported |

`plan.js` classifies every resource as `migratable`, `recreate` or `lost` and
prints the reasons. A lost resource is omitted from the destination; it is
never silently dropped.

### Per-extension state

| Extension | What moves | What is lost |
| --- | --- | --- |
| RANDR | CRTC overrides (`randrCrtcs`), primary output, selection, screen size, output/crtc/mode tables (rebuild from the destination card) | gamma ramps, leases |
| XInput2 | device tree (masters/slaves, attachments, enabled), client pointers, `xiCursor`, `xiPassiveGrab`, focus | open device fds, `XIAllowEvents` side effects, per-client event selections on lost resources |
| DAMAGE | damage objects, their `drawable`, `level`, `notify`, pending rectangles | in-flight compositor damage for drawables whose pixels are lost |
| XFIXES | selection selections, cursor selections and names, pointer barriers, disconnect mode | cursor images held only in the backend |
| COMPOSITE | `window.redirect`, `backingPixmap` names, region resources | backing pixmap bytes that were never read back |
| RENDER | pictures (format + values + source), glyph sets, clip regions | pictures whose only source is a client dmabuf |
| PRESENT | queued present state is not transferred; clients resubmit | present fences, MSC baselines, in-flight swap chains |
| MIT-SHM | nothing fd-backed | segments, attached mappings, SHM pixmap content not readable |
| SYNC | client counters that are plain numbers | system counters are rebuilt; fences and awaits are lost |
| XKB | full `state.input.keyboard` (mods, latched/locked, group, LEDs, repeat), keymap overrides, pointer/modifier maps | per-client XKB selection masks |
| GLX | nothing | contexts, pbuffers, drawables, current context |

The screen description (depths, visuals, `PIXMAP_FORMATS`) is captured as data.
The destination must advertise the same formats; a mismatch is a version-level
failure, not a per-resource one.

### Wayland

Wayland object IDs and buffers are scoped to a `wl_display` connection. There
is no equivalent of the X sequence space that lets a second server adopt a live
connection, so the foundational module does not migrate Wayland state. The
rules are:

- **Globals** (`wl_compositor`, `wl_shm`, `xdg_wm_base`, `wl_seat`, outputs,
data-device manager, decoration, fractional scale) are server-owned and are
recreated identically by the destination's normal bootstrap.
- **Surfaces, subsurfaces, popups, xdg geometry, input regions, scale and
decoration state** are plain data, but keyed by connection-scoped IDs. A later
phase can snapshot them once a Wayland connection-adoption path exists.
- **wl_shm buffers** can be copied (they are ordinary mappings); **dmabuf
buffers** are client-owned GEM handles and are lost, exactly like DRI3.
- A Wayland client that survives a move must therefore reconnect (warm); the
destination re-advertises globals and the client recreates its surfaces. X
clients can be live because their protocol has an adoptable sequence space.

This is a deliberate split: live migration is an X11 feature first. Wayland
warm migration is a follow-up, and the `plan` report must say so rather than
pretend a surface moved.

### Surfaces that need damage after restore

A window whose pixels could not be captured is restored with its geometry,
stacking and properties, but an empty image. The destination marks the whole
window damaged and emits `Expose` to clients selecting `Exposure`, and DAMAGE
notifications to clients holding damage objects. This is the same contract as
a newly mapped window; a correct client repaints.

---

## 4. Transport

Migration uses a dedicated channel, not the X11 client transport. It may be a
unix socket (`/run/dominux/migrate.sock`), a TCP connection, or an `ssh` pipe;
the wire module is transport-agnostic.

### Frame format (`wire.js`)

All integers little-endian.

```
offset size field
0      4    magic 'D','M','I','G'
4      2    version (1)
6      2    flags (0 now)
8      4    payload length in bytes
12     4    FNV-1a 32 checksum of payload
16     N    payload: UTF-8 JSON
```

The JSON layer encodes `Uint8Array` as `{"__dmig_bytes":"<base64>"}` and leaves
numbers/strings/arrays/objects alone. The frame is length-prefixed, so a
transport can split or coalesce writes; the checksum detects truncation and
corruption. `decode_snapshot` rejects a bad magic, an unknown version, a length
mismatch, a checksum mismatch and a non-UTF-8/JSON payload as values, never
exceptions.

`encode_snapshot` is deterministic for a given snapshot object: retrying the
same transfer sends identical bytes. `decode_snapshot` is idempotent. A
snapshot is applied by `restore_state` into a **fresh** state; if restore
returns `ok: false`, the destination discards that state and the previous seat
is untouched.

### Protocol

```
source                                  destination
  │  HELLO {version, capabilities}          │
  │ ───────────────────────────────────────►│
  │  ACCEPT {version, max_frame}            │
  │ ◄───────────────────────────────────────│
  │  SNAPSHOT {frame}                       │
  │ ───────────────────────────────────────►│
  │                                         │ restore_state; acquire master
  │  READY {ok, report, missing}            │
  │ ◄───────────────────────────────────────│
  │  COMMIT / ABORT                         │
  │ ───────────────────────────────────────►│
  │  socket bytes / relay fds when live     │
```

The source keeps the snapshot and its DRM master until `READY {ok:true}`. On
`ABORT` (or a timeout) it resumes dispatch and the destination tears down its
fresh state. This is the rollback path. A repeated `SNAPSHOT` after a lost
connection is safe: the destination restores into another fresh state.

---

## 5. Client sockets, sequence numbers and replies

An X client's sequence number is per connection and increments once per
request. Replies and events carry it, and a client rejects a reply whose
sequence is lower than expected. Therefore the destination must restore
`client.sequence`, `client.next`, `client.base` and `client.mask` verbatim;
`snapshot_state` does. Two handoff strategies exist:

### (a) Proxy / relay — required for transparent live migration

The source keeps the accepted socket and forwards its bytes to the
destination over the migration channel. Both directions are relayed: client
requests to the destination, destination replies/events back to the client.
The destination uses an **adopted client** that skips the setup handshake:

- the client object is created from the snapshot with the same `base`, `mask`,
  `sequence`, `next` and byte order;
- the `client.input` remainder (a partial request) is forwarded first;
- bytes already accepted before `COMMIT` are replayed in order, and the source
  remembers how many bytes it forwarded so a reconnect does not duplicate a
  request;
- the source never dispatches again, so the only writer to the destination's
  client state is the relay.

Reply ordering is preserved because the relay is order-preserving and the
destination's output queue is FIFO. Events generated by restored state (for
example `Expose`) must be emitted **before** any forwarded request is
dispatched, or a client can observe an event for a request it has not sent.

This works for TCP clients and for unix clients on the same host, because the
accepted unix fd never moves: the source process remains a relay. It does not
work if the source must die before the destination takes over.

### (b) Re-establish — required when the source dies

The client sees EOF, reconnects, performs setup, and receives a new base and
sequence space. Its old resources are gone; anything it had created server-side
must be represented by a new ID chosen by the client. Real Xlib clients treat
connection loss as fatal, so this is **warm**, not live. It is the only option
for a unix client whose source cannot stay alive, and for cross-host migration
where the old socket cannot be relayed.

The snapshot still transfers windows, properties and pixmaps so a
reconnecting window manager can rebuild; it cannot make the old connection
continue. The migration report names which clients were in which category
(`client.local`, queued fds).

### Pending output

`snapshot_state` captures `client.out` as one byte string and `client.pending`
as another. `restore_state` puts the output back in front of the queue and
keeps `pending` as the short-write remainder, so `take_output` reconstructs the
original order. A relayed socket therefore sees exactly the bytes the source
would have written next. Queued fds cannot be reconstructed and are reported.

---

## 6. Scanout, DRM and input handoff

### DRM master

Only one process can hold DRM master on a card. On the same card:

1. Destination opens the card and creates its Vulkan device **while the source
   still scans out**.
2. Destination calls `drmSetMaster`. If the source still holds master this
   fails; the source then calls `drmDropMaster` (step 3) and the destination
   retries with a bounded backoff.
3. Source stops page flips, drops master, and parks. It does **not** exit,
   because it still owns client sockets and evdev fds in live mode. It may keep
   a mirror of the last scanout image if the destination is remote.
4. Destination reconfigures CRTCs/planes from the restored screen description,
   imports or creates scanout images, and repaints the restored window tree.
5. Destination calls `drmSetMaster` and starts page flips.

On a different card or a different host there is no contention; the source
parks or mirrors and the destination owns its own card.

The source is never killed by migration. It becomes one of: a byte relay, a
mirror, or (after `COMMIT`) a dormant process that exits on a timer.

### Input

evdev fds and `EVIOCGRAB` are process-local. Same-host migration can pass the
fds over the migration channel with `SCM_RIGHTS`; the source must drop the grab
before the destination takes it. Cross-host migration reopens devices by
`/dev/input/eventN` or by name (the existing `-input` filter already selects
devices). Pointer position, button mask, key-down set, modifiers, group, LEDs,
repeat settings, focus, and the device hierarchy move in the snapshot. Repeat
timers do not; the destination restarts a timer only for keys still down.

---

## 7. Failure modes and invariants

| Failure | Effect | Response |
| --- | --- | --- |
| Snapshot readback hangs | pause grows past the ceiling | abort, resume source, report the offending drawable |
| Checksum/version mismatch | destination rejects frame | source retransmits; state untouched |
| Restore fails midway | destination fresh state partially filled | discard it; `ok:false`; source resumes |
| Destination cannot take DRM master | no scanout | abort before `COMMIT`; source keeps master |
| Source dies before `COMMIT` | live handoff impossible | clients see EOF; warm reconnect path |
| Relay disconnects mid-request | destination has a partial frame | keep `client.input`; resume relay; never dispatch partial |
| Lost pixmap/fence/segment | content or completion missing | report, recreate empty, damage/Expose, or fail the present at the client |
| Duplicate snapshot frame | duplicate restore | restore into a new state; old one discarded |

Invariants that must hold for a client never to see a protocol violation:

1. **Atomic request boundary.** A snapshot is taken between requests. No
   half-applied request is visible.
2. **Sequence continuity.** Restored `client.sequence` is the sequence of the
   last request the destination's state includes. The next byte received is the
   next request, and its reply carries `sequence + 1`.
3. **ID ownership.** Resource IDs, bases and masks are unchanged. A client is
   never told an ID it owns is invalid.
4. **Ordering.** Bytes from the client are processed in order; output bytes are
   queued in the order the source would have written them. Restored events
   precede forwarded requests.
5. **No invented errors.** A resource classified `lost` is not restored as a
   half-object that would answer `BadDrawable` for every request. It is either
   recreated with a valid empty object or omitted with a report.
6. **All-or-nothing restore.** `restore_state` builds a fresh state; a failure
   never mutates a live seat.
7. **Master exclusivity.** At most one dominux instance holds DRM master on a
   card at any instant.
8. **Time monotonicity.** X times are 32-bit milliseconds. The destination
   seeds `state.time` with `max(sourceTime, Date.now())` (or a shared clock
   offset) so a grab taken before migration still compares correctly.

---

## 8. Module map

| File | Responsibility |
| --- | --- |
| `src/server/migrate/record.js` | reduce one resource record to plain data; rebuild it |
| `src/server/migrate/snapshot.js` | capture clients, atoms, resources, selections, input, extension data |
| `src/server/migrate/pixels.js` | capture/upload pixmap bytes through `drawable_image` and the renderer |
| `src/server/migrate/wire.js` | versioned, checksummed, length-prefixed frame |
| `src/server/migrate/plan.js` | classify resources and print the migration report |
| `src/server/migrate/restore.js` | rebuild a fresh live state and re-upload pixels |
| `src/server/migrate/base64.js` | byte-string encoding for the wire |

### Runtime wiring the coordinator must add

1. **A migration endpoint.** A listener (unix or TCP) in `loop.js`, with
   `HELLO/ACCEPT/SNAPSHOT/READY/COMMIT` from §4. It is a second poll fd; it
   must not be an X client fd.
2. **Quiesce hooks in `loop.js`.** A `state.migrating` flag that stops
   `receive`/accept but keeps reading; a `flush` + `readback` phase before
   `snapshot_state`; a resume path that restarts the loop.
3. **Adopted clients in `connection.js`.** A factory that builds a client from
   a snapshot entry without consuming setup, plus a relay API that feeds
   `client.input` and writes `take_output(client)` back to the source. The
   source must mark those sockets non-dispatching.
4. **A destination bootstrap in `main.js`/`loop.js`.** Call `restore_state`
   with a factory that attaches the already-open `state.backend`, call
   `install_extensions` on the restored state (majors are destination policy),
   re-run `apply_pixels` after the Vulkan device exists, then reconfigure
   CRTCs/planes, repaint, and start the tick.
5. **DRM handoff.** `drmDropMaster`/`drmSetMaster` wrappers in `src/backend/drm*.js`
   and a park path in `display.js`; no existing behaviour changes when
   `state.migrating` is false.
6. **Input handoff.** `evdev` release-grab and reopen-by-name helpers, or an
   `SCM_RIGHTS` path on the migration channel.
7. **A dry-run CLI.** `dominux --migrate-plan <snapshot>` calling
   `format_report` so operators can see lost resources before committing.

None of those edits are in this changeset; the modules above are deliberately
pure enough to be wired without touching them until the coordinator chooses the
transport and the source/destination lifecycle.
