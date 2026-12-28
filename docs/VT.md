# VT ownership and DRM master handover

A display manager needs the X server to survive Ctrl+Alt+F2 and to give the
text console back when it exits. dominux used to open the card and never talk to
the console, so the kernel had nobody to hand the VT switch to: the server kept
scanning out on top of the new VT, `vt_mode` stayed `VT_AUTO`, and a crashed
server left the console in a state only a reboot or a blind switch could fix.

`src/backend/vt.js` owns the control and `src/backend/console.js` holds the VT
ioctl plumbing, screen text and active-VT read. `open_display` opens the control
on the DRM path only — nested, headless and non-DRM cards are untouched — after
choosing the driven card and before attaching heads, and attaches it as
`display.vt` / `backend.vt`. `on_acquired` calls `reacquired(state)`.

## The two owners: the console and the card

Two independent handovers happen on every switch:

- **The VT console.** `/dev/tty0`, `/dev/tty` and `/dev/console` are tried in
  that order. Each candidate is opened `O_RDWR | O_NOCTTY` and validated with
  `VT_GETSTATE`: a failed ioctl (`ENOTTY` on a pty or `/dev/console`) or a zero
  active VT rejects the fd and closes it. The first candidate that names a real
  foreground VT wins. With `VT_SETMODE(VT_PROCESS)` the kernel does not switch
  away by itself; it sends `relsig` and waits for `VT_RELDISP`. On the way back
  it sends `acqsig`.
- **DRM master.** Only the DRM master may call `SETCRTC`, page flip or cursor
  ioctls. The first opener is master automatically; on release the server must
  `drmDropMaster` so fbcon or the next master can take the card, and
  `drmSetMaster` when the VT returns.

When VT_PROCESS or a usable console is unavailable, the control falls back to a
sysfs active-VT watcher (`/sys/class/tty/tty0/active`, polled at most every
250 ms) that drops DRM master when the VT leaves and re-takes it on return.

Both signals are `SIGRTMIN` (34 on glibc), chosen so the handshake cannot be
confused with the runtime's trace toggles (`SIGUSR1`/`SIGUSR2`) or an
operator's `kill -USR2`.
`rt:os`'s `onSignal` installs one process-wide handler that only bumps a
counter (and wakes an eventfd), so the handler never runs in the middle of an
ioctl and the delivery cannot land on a bystander thread. The control compares
that counter with what it has seen on the next `display.present` or
`display.drain` tick.

## Startup

1. `open_tty` walks `['/dev/tty0', '/dev/tty', '/dev/console']` and validates
   each fd with `VT_GETSTATE` as above; the result is `{ fd, path, active }`.
2. `locate` uses the VT reported by `VT_GETSTATE`. If the console reports none,
   it reads the original VT from `/sys/class/tty/tty0/active`, asks
   `VT_OPENQRY` for a free VT, runs `VT_ACTIVATE` and `VT_WAITACTIVE`, and
   reopens the console candidates — `/dev/tty0` binds to the foreground VT at
   open time, so the old fd would still address the old VT. The old fd stays
   open until the reopen attempt finishes. If the reopen fails, the original VT
   is re-activated (`VT_ACTIVATE`/`VT_WAITACTIVE`) before the old fd is closed
   and the error is returned.
3. `start` saves the current `vt_mode` with `VT_GETMODE` and requests
   `VT_PROCESS` with `relsig = acqsig = SIGRTMIN` through `VT_SETMODE`. If
   `VT_SETMODE` is refused, the control still tries
   `KDSETMODE(KD_GRAPHICS)` and continues with `VT_PROCESS` not set, using the
   watcher path.
4. On the `VT_PROCESS` path, if the current VT differs from the located VT the
   server runs `VT_ACTIVATE` and `VT_WAITACTIVE`, then `KDSETMODE(KD_GRAPHICS)`
   so fbcon stops drawing over the scanout. A failure here restores the saved
   `vt_mode` before returning the error; the control then falls back to the
   watcher.
5. The startup line records what was acquired:
   `dominux: VT console <path>; VT <n>; VT_PROCESS set|not set`.

The control starts out `active()` (active and master). The `VT_PROCESS` path
asks `VT_GETSTATE` on its first tick; the watcher path reads sysfs instead.

## `VT_PROCESS` release and acquire

The server calls `display.vt.tick()` at the top of `display.present` and
`display.drain`; `tick()` returns whether KMS work should run this frame.
`present` and `drain` are wrapped, so no server phase bypasses the check.

| Delivery | State | Transition | `tick()` |
| --- | --- | --- | --- |
| — | active | nothing | `true` |
| `SIGRTMIN` | active | release | `false` |
| `SIGRTMIN` | released | acquire | `true` when master, else `false` |
| — | released | nothing | `false` |

Release, in order: mark inactive, `drmDropMaster`, `KDSETMODE(KD_TEXT)`,
`VT_RELDISP(1)` (completes the switch the kernel is waiting for); log
`dominux: VT released`, notify the display, then no more frames. Acquire, in
order: `drmSetMaster`; if it succeeds, `KDSETMODE(KD_GRAPHICS)`; then
`VT_RELDISP(VT_ACKACQ)`; mark active with the master result, log
`dominux: VT acquired` (or `dominux: VT acquire: DRM master refused`); when
master was acquired, `on_acquired` re-programs every active CRTC with its last
scanned-out framebuffer and marks the whole screen damaged, so the next tick
recomposes and flips a full frame.

A release that arrives while the previous flip is still in flight drops the
pending flip bookkeeping on acquire (`flipPending`, `primeAwait`, `primeStaged`,
`primeFlipTo`, `directPending`); the kernel may have cancelled the event when
the card changed hands.

`drmSetMaster` returns `EBUSY` while another fd is master. That is a value, not
a crash: the frame is skipped, the failure is logged once, and the acquire is
retried at most every 250 ms. On acquire, `active()` stays false until master
is held.

One signal cannot name a direction, and the kernel coalesces identical pending
signals: if the user switches to our VT and immediately away again inside one
tick, the acquire and the release arrive as one delivery. That delivery looks
like an acquire, and `VT_RELDISP(VT_ACKACQ)` then completes the pending switch
away. To catch this, the tick after every successful acquire (and on the first
tick after startup) asks `VT_GETSTATE` which VT is foreground; if it is not ours
the control drops master, returns the console to text, marks itself inactive
and logs `dominux: VT lost; presentation paused` until the next real acquire.
The cost is one extra ioctl per switch.

## Active-VT watcher fallback

The watcher path is used when no console candidate opens or validates, the
ioctl loader or signal watch fails, `locate`/`start` fails, or `VT_SETMODE`
refused `VT_PROCESS`. `open_vt` logs one line naming the skipped piece and still
returns a control (only a shim-load failure returns `null`). The watcher wraps
the same DRM master set/drop calls and reads `/sys/class/tty/tty0/active`
(`ttyN`) at most every `WATCH_MS` (250 ms). Its initial VT is the located VT
when known, otherwise the first sysfs read.

- When the active VT differs from ours and the server is active: drop DRM
  master, mark inactive, log `dominux: VT left; presentation paused`, notify
  the display.
- When the active VT returns to ours: `drmSetMaster`, mark active with the
  result, log `dominux: VT acquired` (or the master-refused line), and run
  `on_acquired` when master was acquired. A refused master is retried at most
  every 250 ms.
- The watcher issues no `VT_RELDISP` or `KDSETMODE` toggle per switch; it
  suspends presentation by dropping master. `stop()` still returns the console
  to text and restores the saved `vt_mode`.
- `wait_ms()` reports the watcher interval (`0` on the signal path);
  `attach_vt` caps `display.poll_timeout` at it so an idle loop wakes for the
  sysfs check.
- When no console fd was opened, the watcher's io record has no-ops for
  `kd_mode`, `release_vt`, `restore_mode` and `close`, and only drives
  `set_master`/`drop_master` on the driven card.

## VT modes and seats

`open_vt()` takes `vtMode` (`handover`, `seat`, `none`) plus an explicit `vt`
and `activate` flag:

- **`handover`** is the VT_PROCESS/watcher handover described above. An explicit
  `vt` skips `VT_OPENQRY`; `activate: false` (`-no-auto-activate`,
  `DOMINUX_VT_ACTIVATE=0`) skips `VT_ACTIVATE`/`VT_WAITACTIVE`, so a
  non-foreground seat starts without stealing the console. Switching away parks
  presentation; switching back reacquires master and redraws.
- **`seat`** is the concurrent multiseat mode. It never consults
  `/sys/class/tty/tty0/active` or installs the global watcher gate. A leased card
  never calls `drmSetMaster`/`drmDropMaster`; a separate-card seat drops master
  only when it stops. Only a seat that owns the console (`consoleOwner`) uses
  `VT_PROCESS`/`KD_GRAPHICS`; the other seats stay unfrozen.
- **`none`** is headless/nested/test: presentation is never gated and no VT
  ioctls or master calls are issued.

Each server discovers its seat's devices from explicit config first, then
`ID_SEAT` in `/run/udev/data` and `/sys/class/input` / `/sys/class/drm`,
refreshed by the live `NETLINK_KOBJECT_UEVENT` listener when devices are added
or removed. The pure decoder/debouncer live in `src/seat/udev.js`, the socket
transport in `src/seat/netlink.js`/`netlink-libc.js`, and the server watcher in
`src/server/discovery.js`. The DM probe feeds the same discovered groups into
`build_plan` for seats with no explicit card/input allowlist.

## Fast switching and VT parking

Fast switching keeps a logged-in user's server alive on its own VT/display
instead of stopping it when another login appears:

- `dominux session --park` (or `DOMINUX_FAST_SWITCH=1`) starts the server with
  stdout/stderr redirected to the session log and leaves it out of the session
  supervisor's stop set. The display lock and X socket stay in place, so the next
  login picks a different display/VT.
- A parked server keeps its VT ownership; when the console switches away the
  existing `VT_PROCESS` (or watcher) release drops DRM master and pauses
  presentation, and switching back reacquires it. In `seat` mode there is no
  global VT gate, so a parked server is not frozen by another seat's console.
- The parked record lives at `/run/dominux/seats/<seat>/parked-<display>.json`
  (`src/seat/parking.js`) with the seat, session id, display, VT, VT mode,
  server pid, uid, cookie paths, display file, log, optional logind session id
  and lease metadata. `src/seat/parking.js` enforces that root and user cookie
  files are distinct and that a new login never reuses any cookie path owned by
  a parked session; the old login keeps its own cookie and is never handed to
  the next user.
- `tools/session/parking.js` resumes a parked record through
  `logind.ActivateSession` when a session id comes from the DM, else through
  `VT_ACTIVATE` on the recorded VT, and degrades to reporting the target when
  neither is available.
- `dominux session --own-server` passes explicit `-seat`, `-cards`/`-card`,
  `-outputs`/`-output`, `-input`, `-vt`, `-vt-mode`, `-no-auto-activate`,
  `-auth`, `-auth-dir`, `-display-file`, `-lease-fd`, `-lease-socket` and
  `-lease` options plus the matching `DOMINUX_SEAT_*`, `DOMINUX_VT_*`,
  `DOMINUX_DISPLAY`, `DOMINUX_LEASE_FD`, `DOMINUX_LEASE_SOCKET`,
  `DOMINUX_SEAT_LEASE` and `XAUTHORITY` environment values. With an auth file the
  own server drops `-noauth`; the lease fd hook passes an inherited lease fd
  straight through to the server's leased-card open path. `--own-server` is
  rejected when combined with `--attach`.

## Gating presentation

`attach_vt(display, vt, backend)` records `display.vt` and `backend.vt` and
wraps the display contract:

- `display.present` and `display.drain` call `vt.tick()` and return `null`
  without touching the display unless it is true. `present_kms` and
  `drain_display` also check the VT, and multi-head `present_kms_heads` /
  `flush_head_renders` return early unless the VT is active. While released,
  there is no DRM event drain, head render flush, composition flip, scanout or
  direct present, and input is not drained either.
- `backend.presentScanout` returns `null` and `backend.presentDirect` returns
  `false` while the VT is not owned.
- `display.close` awaits `vt.stop()` before closing the original display fds.
- `display.poll_timeout` is capped at `vt.wait_ms()` when the watcher is in
  use.

## Stop

`display.close()` calls `vt.stop()` before the DRM fds are closed:

1. mark the control stopped and inactive (idempotent),
2. `drmDropMaster` if master is still held,
3. `KDSETMODE(KD_TEXT)`,
4. `VT_RELDISP(VT_ACKACQ)` (a no-op unless a switch is pending),
5. `VT_SETMODE` with the saved mode (`VT_AUTO` if none was readable),
6. close the console fd (a no-op when no console was opened), log
   `dominux: VT restored`, and dispose the signal watch.

Dropping master before `KD_TEXT` and the mode restore lets fbcon reclaim the
CRTC immediately when the server exits.

## Failure modes

Every failure is a value; nothing here can take the server down.

- Shim load failure: one log line, `open_vt` returns `null`, `display.present`
  is not wrapped and behaves as before.
- No usable console, ioctl/signal failure, or `locate`/`start` failure: one log
  line (`dominux: no VT console; continuing without VT control; VT_PROCESS not
  set; watching active VT` or the specific reason) and a watcher control is
  still returned, so presentation stays gated and DRM master is dropped when
  the VT leaves.
- `VT_SETMODE` refusal: best-effort `KD_GRAPHICS`, `VT_PROCESS` not set, and
  the watcher path runs.
- `VT_ACTIVATE`/`KDSETMODE` failure after `VT_SETMODE`: the saved `vt_mode` is
  restored before the error is returned and the watcher path runs.
- A runtime ioctl failure (drop/set master, `KD_TEXT`): logged once per
  distinct message, the handshake continues with the remaining steps.
- A failed reopen after activating a free VT restores the original VT and
  closes the old fd.

## Kernel constants

The values below are read from `linux/vt.h`, `linux/kd.h` and `linux/drm.h`.
Three of them differ from what a first reading of the ioctl names suggests:

| Name | Value | Note |
| --- | --- | --- |
| `VT_OPENQRY` / `VT_GETMODE` / `VT_SETMODE` / `VT_GETSTATE` | `0x5600`–`0x5603` | |
| `VT_RELDISP` / `VT_ACTIVATE` / `VT_WAITACTIVE` | `0x5605`–`0x5607` | |
| `KDSETMODE` | `0x4b3a` | |
| `KD_TEXT` / `KD_GRAPHICS` | `0x00` / `0x01` | |
| `VT_AUTO` / `VT_PROCESS` / `VT_ACKACQ` | `0` / `1` / `2` | `VT_PROCESS` is 1, not 0 |
| `VT_RELDISP` argument | `1` to release, `VT_ACKACQ` to acknowledge | |
| `struct vt_mode` | 8 bytes | `u8 mode, u8 waitv, s16 relsig, s16 acqsig, s16 frsig`, native endianness |
| `struct vt_stat` | 6 bytes | `u16 v_active, u16 v_signal, u16 v_state` |
| `DRM_IOCTL_SET_MASTER` | `_IO(0x64, 0x1e)` = `0x641e` | |
| `DRM_IOCTL_DROP_MASTER` | `_IO(0x64, 0x1f)` = `0x641f` | |

## Gotchas

- The transition runs on the next `display.present` or `display.drain` after
  the signal. An idle server still wakes at least every 250 ms (the scale
  check, and the watcher's capped poll timeout), so a switch is handled within
  a tick or two rather than instantly.
- `dx_ioctl` passes its third argument as a pointer, which is wrong for
  `VT_ACTIVATE`, `VT_WAITACTIVE`, `VT_RELDISP` and `KDSETMODE` — those take the
  value in that register slot. `console.js` calls libc's `ioctl` through
  `rt:ffi` with an integer prototype for those four; the pointer-taking
  requests still go through the shim.
- evdev input is not grabbed or suspended while the VT is released. The drain
  phase, including evdev input draining, is skipped until the VT is owned
  again; presentation, DRM master and KMS work stay suspended while released.

## Proven and unproven

Proven by `tests/vt.test.js`: the ioctl numbers and struct layouts, the
release/acquire/stop sequences (with `drmDropMaster` first), the coalesced-signal
recheck, the `EBUSY` retry, error-as-value behaviour, and the no-console watcher
fallback. Proven by `tests/vt-watch.test.js`: `/dev/tty0` EACCES falling back to
`/dev/tty`, pty/`ENOTTY` rejection, sysfs active-VT parsing, the 250 ms watcher
dropping and re-taking DRM master, present/drain/scanout/direct gating,
`drain_display` early return, and the failed-reopen restore of the original VT.
Proven by `tests/vt-modes.test.js`: `none` and `seat` never read the global
active VT, a leased `seat` never touches DRM master, and explicit handover VT
with activation off skips `VT_OPENQRY`/`VT_ACTIVATE`. Proven by
`tests/seat-netlink.test.js` and `tests/seat-watch.test.js`: sockaddr/uevent
decoding, debounced device filtering, sysfs/udev `ID_SEAT` discovery, the server
watcher, and DM plan filling from discovery with fake sockets/readers. Proven by
`tests/session-parking.test.js` and `tests/session-own-server.test.js`: parked
record validation/atomic files, cookie-reuse refusal, logind/VT resume
selection, VT parking policy, and `--own-server` explicit server argv/env and
lease-fd hook.

Proven by `scripts/bootcheck.sh`: the real ioctl calls under
`CAP_SYS_TTY_CONFIG`, libc's variadic `ioctl` ABI under `rt:ffi`,
`VT_WAITACTIVE` at startup, the kernel's `SIGRTMIN` delivery through the
process-wide handler, Ctrl+Alt+F1/F2 release and re-acquire with no relay, and
the re-acquire modeset against the virtio driver.

Proven live on host2 (RTX 3060, KMS, Fix pass 3, as a root-owned server):
`chvt` away and back logged `dominux: VT released` then `dominux: VT acquired`,
and the post-switch cadence ran at 16353.8 µs mean with zero drops/late frames.

Not covered by the suite: two independent masters contending for one card, a
display manager that switches to the VT before spawning the server in a
separate boot stage, and a live two-user fast-switch cycle on real hardware
(synthetic parking/resume and cookie checks are covered).
