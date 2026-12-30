# native/bt

`libdominux-bt.so.1` is the kernel-facing native foundation of the dominux
Bluetooth stack (`BLUETOOTH` M0/M3/M4 native surface). It exposes a flat
`dxbt_*` C ABI and is loaded lazily by `src/backend/bt.js` through the single
adapter `src/bt/backend.js`. Protocol state machines, mgmt framing, SDP, ATT/GATT
and the BlueZ object model live in JS under `src/bt/`; this library owns only
kernel ABI glue.

## Rung decisions

| Capability | Rung | Decision |
| --- | --- | --- |
| mgmt control channel, L2CAP/RFCOMM/SCO sockets, HIDP ioctls, `/dev/uhid` | **a** | Own C in this directory; `bt_abi.h` declares the kernel ABI constants/structs itself. No BlueZ or GPL kernel headers included or copied. |
| Mgmt/EIR/SDP/ATT/GATT/AVDTP profiles and BlueZ D-Bus objects | **b** (JS) | `src/bt/*`; no BlueZ daemon, no `libbluetooth`. |
| Audio/media data plane and SBC | M5 (deferred) | Not built yet; `dxbt_media_*` and `dxbt_audio_caps()` return `DXBT_ERR_UNSUPPORTED`. HID works without them. |

License: MITNC-1.1 (dominux). No third-party native code is linked or vendored.

## Build

`native/Makefile` defaults `FEATURES ?= wayland popup audio bt`; `bt` builds
`libdominux-bt.so.1` (SONAME) and the `libdominux-bt.so` link. Objects live in
`native/build/bt/`, compiled as C11 with hidden visibility. The link uses
`-Wl,--exclude-libs,ALL -Wl,--gc-sections -Wl,-z,defs -Wl,-z,relro,-z,now`,
`bt/bt.map` (exports only `dxbt_*`) and no `-l` libraries. The ELF `NEEDED`
entry is only `libc.so.6`. The size budget is 512 KiB in `native/budget.json`.

`make -C native layout` also runs `bt/layout_bt.c`, printing the sizes and
offsets of `dxbt_event` and the kernel structs so JS offset tables can be
cross-checked.

## ABI

`bt.h` is the complete contract. Errors are negative codes: `DXBT_OK 0`,
`DXBT_ERR -1`, `DXBT_NO_LIB -2`, `DXBT_ERR_AGAIN -3`, `DXBT_ERR_PERM -4`,
`DXBT_ERR_INVALID -5`, `DXBT_ERR_UNSUPPORTED -6`, `DXBT_ERR_NO_DEVICE -7`,
`DXBT_ERR_IO -8`. `dxbt_error()` returns a host-owned string valid until the
next call or dispatch. Nothing aborts, exits or throws.

- Lifecycle: `dxbt_abi()`, `dxbt_start()`, `dxbt_stop()`, `dxbt_fd()`
  (library-owned epoll fd), `dxbt_dispatch(timeout_ms)` (bounded epoll wait,
  emits readiness/state events), `dxbt_subscribe(cb, user)` (callback only
  fires inside dispatch), `dxbt_events(out, capacity)` (drains fixed
  88-byte `dxbt_event` records), `dxbt_watch(fd, token, kind)` /
  `dxbt_unwatch(token)` (caller-owned fds, never closed by the library).
  The ring has `DXBT_EVENT_RING` (256) slots; overflow inserts
  `DXBT_EV_OVERFLOW` so JS resyncs from mgmt/state.
- mgmt: `dxbt_mgmt_open()` creates a nonblocking `AF_BLUETOOTH`/`BTPROTO_HCI`
  socket bound to `sockaddr_hci{HCI_DEV_NONE, HCI_CHANNEL_CONTROL}` and returns
  its fd; `dxbt_mgmt_send(frame, len)` / `dxbt_mgmt_recv(buf, cap)` transport
  raw frames. JS owns the `mgmt_hdr`/payload encoding.
- Sockets: `dxbt_sock_open(proto)` (`DXBT_PROTO_L2CAP 0`, `SCO 2`, `RFCOMM 3`,
  `HIDP 6`), `dxbt_l2cap_bind/connect(fd, addr_text, addr_type, psm, cid)`,
  `dxbt_rfcomm_bind/connect(fd, addr_text, channel)`,
  `dxbt_sco_connect(fd, addr_text)`, `dxbt_accept(fd)`,
  `dxbt_set_security(fd, level)` (`BT_SECURITY`, levels 1..4),
  `dxbt_send/recv(fd, buf, len)`, `dxbt_close(fd)`,
  `dxbt_set_nonblock(fd)`. Addresses are BlueZ text and converted to the
  packed little-endian `bdaddr_t` here. Nonblocking connect returns
  `DXBT_OK` when the kernel reports `EINPROGRESS`/`EALREADY`/`EISCONN`.
- HIDP: `dxbt_hidp_add(ctrl_fd, intr_fd, rd, rd_len, name, vendor, product,
  version, subclass)` opens an internal `BTPROTO_HIDP` socket and issues
  `HIDPCONNADD`; `dxbt_hidp_del(addr_text)` issues `HIDPCONNDEL`.
- UHID: `dxbt_uhid_open()`, `dxbt_uhid_create(fd, rd, rd_len, name, vendor,
  product, bus)` (`UHID_CREATE2`), `dxbt_uhid_send(fd, kind, report_id, data,
  len)` (`DXBT_UHID_KIND_INPUT` → `UHID_INPUT2`; nonzero `report_id` is
  prepended), `dxbt_uhid_close(fd)`, `dxbt_uhid_destroy(fd)` (`UHID_DESTROY`
  then close). Missing `/dev/uhid` returns `DXBT_ERR_NO_DEVICE`; classic HID
  is unaffected.

## Files

- `bt.h` — public flat ABI, constants, `dxbt_event`, ownership/capacity notes.
- `bt_abi.h` — own kernel ABI constants and structs (no BlueZ/kernel headers).
- `bt_internal.h` — hidden state and helpers.
- `bt.c` — lifecycle, epoll dispatch, event ring, snapshot/media stubs.
- `mgmt.c` — control-channel socket and frame I/O.
- `sock.c` — AF_BLUETOOTH socket wrappers, address parsing, BT_SECURITY.
- `hidp.c` — HIDPCONNADD/HIDPCONNDEL ioctls.
- `uhid.c` — `/dev/uhid` open/create/input/destroy.
- `bt.map` — version script: global `dxbt_*`, local `*`.
- `layout_bt.c` — offset/size printer for `make layout`.

## Deferred

Media/SBC thread and snapshot versioning (`dxbt_media_*`,
`dxbt_audio_caps`, `dxbt_snapshot` state transitions) arrive with M5.
