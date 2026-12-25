# VT ownership and DRM master handover

A display manager needs the X server to survive Ctrl+Alt+F2 and to give the
text console back when it exits. dominux used to open the card and never talk to
the console, so the kernel had nobody to hand the VT switch to: the server kept
scanning out on top of the new VT, `vt_mode` stayed `VT_AUTO`, and a crashed
server left the console in a state only a reboot or a blind switch could fix.

`src/backend/vt.js` owns the console now. `open_display` attaches the control on
the DRM path only — nested, headless and non-DRM cards are untouched — and
returns it as `display.vt`.

## The two owners: the console and the card

Two independent handovers happen on every switch:

- **The VT** (`/dev/tty0`, falling back to `/dev/console`). With
  `VT_SETMODE(VT_PROCESS)` the kernel does not switch away by itself; it sends
  `relsig` and waits for `VT_RELDISP`. On the way back it sends `acqsig`.
- **DRM master**. Only the DRM master may call `SETCRTC`, page flip or cursor
  ioctls. The first opener is master automatically; after a switch away the
  server must `drmDropMaster` so the next master can take the card, and
  `drmSetMaster` when it comes back.

Both signals are `SIGRTMIN` (34 on glibc), chosen so the handshake cannot be
confused with the runtime's trace toggles (`SIGUSR1`/`SIGUSR2`) or an
operator's `kill -USR2`.
`rt:os`'s `onSignal` installs one process-wide handler that only bumps a
counter (and wakes an eventfd), so the handler never runs in the middle of an
ioctl and the delivery cannot land on a bystander thread. The control compares
that counter with what it has seen on the next `display.present` tick.

## Startup

1. Open `/dev/tty0` (`O_RDWR | O_NOCTTY`), else `/dev/console`.
2. Ask `VT_GETSTATE` which VT is foreground; `/dev/tty0` binds to that VT at
   open time. If the console reports none, ask `VT_OPENQRY`, then `VT_ACTIVATE`
   and `VT_WAITACTIVE` and reopen the console — the old fd would still address
   the old VT.
3. Save the current `vt_mode` with `VT_GETMODE`.
4. `VT_SETMODE` with `VT_PROCESS`, `relsig = acqsig = SIGRTMIN`.
5. Activate the VT if a switch happened during setup.
6. `KDSETMODE(KD_GRAPHICS)`, so fbcon stops drawing over the scanout.

The control starts out `active()` and presents on the first tick.

## Release and acquire

The server calls `display.vt.tick()` at the top of `display.present`; `tick()`
returns whether the display should present this frame. `present` is wrapped, so
no code in `src/server/**` changed.

| Delivery | State | Transition | `tick()` |
| --- | --- | --- | --- |
| — | active | nothing | `true` |
| `SIGRTMIN` | active | release | `false` |
| `SIGRTMIN` | released | acquire | `true` when master, else `false` |
| — | released | nothing | `false` |

Release, in order: `drmDropMaster`, `KDSETMODE(KD_TEXT)`, `VT_RELDISP(1)`
(completes the switch the kernel is waiting for), then no more frames. Acquire,
in order: `drmSetMaster`, `KDSETMODE(KD_GRAPHICS)`, `VT_RELDISP(VT_ACKACQ)`,
then the existing modeset path re-programs the CRTC with the last scanned-out
framebuffer and the whole screen is marked damaged, so the next tick recomposes
and flips a full frame.

A release that arrives while the previous flip is still in flight drops the
pending flip bookkeeping on acquire (`flipPending`, `primeAwait`, `primeStaged`,
`primeFlipTo`, `directPending`); the kernel may have cancelled the event when
the card changed hands.

`drmSetMaster` returns `EBUSY` while another fd is master. That is a value, not
a crash: the frame is skipped, the failure is logged once, and the acquire is
retried at most every 250 ms.

One signal cannot name a direction, and the kernel coalesces identical pending
signals: if the user switches to our VT and immediately away again inside one
tick, the acquire and the release arrive as one delivery. That delivery looks
like an acquire, and `VT_RELDISP(VT_ACKACQ)` then completes the pending switch
away. To catch this, the tick after every acquire (and after startup) asks
`VT_GETSTATE` which VT is foreground; if it is not ours the control drops master,
returns the console to text and stops presenting until the next real acquire.
The cost is one extra ioctl per switch.

## Stop

`display.close()` calls `vt.stop()` before the DRM fd is closed:
`KDSETMODE(KD_TEXT)`, `VT_RELDISP(VT_ACKACQ)` (a no-op unless a switch is
pending), `VT_SETMODE` with the saved mode (`VT_AUTO` if none was readable),
then close. Closing the DRM fd drops master if it was still held.

## Failure modes

Every failure is a value; nothing here can take the server down.

- No `/dev/tty0` (container, no console): one log line, control is `null`,
  `display.present` is not wrapped and behaves exactly as before.
- An ioctl refused (`EPERM` without `CAP_SYS_TTY_CONFIG`, `ENOTTY` on
  `/dev/console`): same — the console is restored if it was touched and the
  control is `null`.
- A runtime ioctl failure (drop/set master, `KD_TEXT`): logged once per distinct
  message, the handshake continues with the remaining steps.
- `KDSETMODE` failure at startup restores the saved `vt_mode` before giving up.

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

- The transition runs on the next `display.present` after the signal. An idle
  server still wakes at least every 250 ms (the scale check), so a switch is
  handled within a tick or two rather than instantly.


- `dx_ioctl` passes its third argument as a pointer, which is wrong for
  `VT_ACTIVATE`, `VT_WAITACTIVE`, `VT_RELDISP` and `KDSETMODE` — those take the
  value in that register slot. `vt.js` calls libc's `ioctl` through `rt:ffi`
  with an integer prototype for those four; the pointer-taking requests still
  go through the shim.
- evdev input is not grabbed or suspended while the VT is released. Input that
  arrives on another VT is still delivered to the X clients; only presentation
  and master are suspended.

## Proven and unproven

Proven by `tests/vt.test.js`: the ioctl numbers and struct layouts, the
release/acquire/stop sequences, the coalesced-signal recheck, the `EBUSY` retry,
error-as-value behaviour, and "no console → `null` control, server keeps
running".

Proven by `scripts/bootcheck.sh`: the real ioctl calls under
`CAP_SYS_TTY_CONFIG`, libc's variadic `ioctl` ABI under `rt:ffi`,
`VT_WAITACTIVE` at startup, the kernel's `SIGRTMIN` delivery through the
process-wide handler, Ctrl+Alt+F1/F2 release and re-acquire with no relay, and
the re-acquire modeset against the virtio driver.

Proven live on host2 (RTX 3060, KMS, Fix pass 3): `chvt` away and back logged
`dominux: VT released` then `dominux: VT acquired`, and the post-switch cadence
ran at 16353.8 µs mean with zero drops/late frames.

Still unproven: DRM master handover between two independent masters on bare
metal, and a display manager that switches to the VT before spawning the server
in a separate boot stage.
