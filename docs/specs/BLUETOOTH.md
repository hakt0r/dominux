# BLUETOOTH — kernel-API Bluetooth stack and BlueZ-compatible D-Bus

- Status: proposed
- Scope: `src/bt/*`, `src/subsystems/bluetooth/*`, `native/bt/*`, `tools/service/catalog/bluetooth*.js`,
  `tools/cli/bt.js`, `src/subsystems/index.js`, `src/service/worker.js`, `scripts/standalone.js`,
  `kernel/dominux.config`, `native/Makefile`, `native/libs.manifest`, `native/budget.json`,
  `tools/cli/{layout,install,doctor}.js`, `scripts/{build-release,build-standalone,audit-native,check}.sh`,
  `src/tray/bt/index.js` (bus resolution), `docs/TRAY-BT.md` (later update)
- Consumes: [ADR-0001](../adr/ADR-0001-subsystem-isolation.md),
  [ADR-0002](../adr/ADR-0002-vendoring-and-bundling.md),
  [ADR-0003](../adr/ADR-0003-native-abi-layering.md),
  [`SUBSYSTEMS.md`](./SUBSYSTEMS.md), [`VENDORING.md`](./VENDORING.md)
- Related specs: [`TRAY.md`](./TRAY.md), [`DBUS-SERVER.md`](./DBUS-SERVER.md),
  [`AUDIO-SERVER.md`](./AUDIO-SERVER.md), [`MULTISEAT-MESH.md`](./MULTISEAT-MESH.md)

## 1. Current state

- **The tray already speaks BlueZ D-Bus, not `bluetoothctl`.** `src/tray/bt/index.js:15,33`
  connects to `DBUS_SYSTEM_BUS_ADDRESS` (default `unix:path=/var/run/dbus/system_bus_socket`).
  `backend.js` seeds from `ObjectManager.GetManagedObjects` at `/`, subscribes to
  `InterfacesAdded`/`InterfacesRemoved`/`PropertiesChanged`, and uses `Adapter1`
  (`SetDiscoveryFilter`, `StartDiscovery`, `StopDiscovery`, `RemoveDevice`, `Properties.Set` for
  `Powered`/`Discoverable`/`Pairable`), `Device1` (`Pair`, `Connect`, `Disconnect`,
  `Properties.Set` for `Trusted`/`Alias`), `Battery1.Percentage` and the presence of
  `org.bluez.MediaControl1`. `agent.js` serves `org.bluez.Agent1` on the tray's unique name and
  registers it as `KeyboardDisplay`; `pairing.js` layers the Pair → Trusted → Connect intent with
  a 25 s timeout and the `org.bluez.Error.*` names the tray treats as transient.
- **`docs/TRAY-BT.md` is stale.** It documents `bluetoothctl`, `parse.js`, `commands.js` and
  `state.js`, none of which exist in `src/tray/bt/`. The feature spec for tray/Bluetooth must
  replace that description; this spec defines the service-side contract the tray consumes.
- **The minimal kernel has no Bluetooth.** `kernel/out/.config` has `# CONFIG_BT is not set`, no
  `CONFIG_RFKILL`, `CONFIG_FW_LOADER`, `CONFIG_INPUT_MISC`, `CONFIG_UHID` or HIDP. The kernel is
  `tinyconfig` + `kernel/dominux.config` with `# CONFIG_MODULES is not set`, so Bluetooth and any
  HCI driver/firmware path must be built in.
- **Mgmt ownership is not kernel-enforced.** `HCI_CHANNEL_CONTROL` allows multiple sockets;
  `CAP_NET_ADMIN` makes a socket trusted (`HCI_SOCK_TRUSTED`), untrusted sockets are limited to a
  read-only opcode whitelist (`mgmt_untrusted_commands`). All trusted sockets see shared device,
  pairing, key and settings events and can race each other. True exclusivity exists only for
  `HCI_CHANNEL_USER` (`-EUSERS` + `mgmt_index_removed`), which removes kernel L2CAP/RFCOMM/SCO/SMP
  from the path. Dominux therefore treats mgmt as single-owner by policy, not by kernel primitive.
- **Host BlueZ coexistence.** A host may already run `bluetoothd` and own `org.bluez` on the host
  system bus (this checkout's host does: `bluetooth.service` active, `hci0` present). The resolved
  `bluetooth` service inherits that host contract by default; dominux only starts its own stack
  when explicitly enabled and the host contract is absent or taken over deliberately.
- **No built-in system bus yet.** `docs/DBUS.md` describes only the session-bus client and
  `tools/session/plan.js` starts `dbus-daemon --session`. `SUBSYSTEMS.md` defines `dbus-system`
  (system scope) and makes `bluetooth` require it. Until `DBUS-SERVER.md` lands its broker,
  `dbus-system` may resolve to an external host `dbus-daemon --system` or be disabled; the
  Bluetooth contract is the same D-Bus object model on either bus.
- **Existing non-Bluetooth tray providers depend on the host system bus.** `src/tray/net`,
  `energy` and `account` read NetworkManager/UPower/accounts on the system bus. Dominux must
  never rewrite the global `DBUS_SYSTEM_BUS_ADDRESS` just to expose a dominux Bluetooth bus.

## 2. Kernel-API contract

### 2.1 Mgmt control channel (`HCI_CHANNEL_CONTROL`)

Open `socket(AF_BLUETOOTH, SOCK_RAW | SOCK_CLOEXEC, BTPROTO_HCI)` and bind
`sockaddr_hci{ hci_family=AF_BLUETOOTH, hci_dev=HCI_DEV_NONE (0xffff), hci_channel=HCI_CHANNEL_CONTROL (3) }`.
Frames are `struct mgmt_hdr { le16 opcode; le16 index; le16 len; }` followed by the payload.
Replies are `MGMT_EV_CMD_COMPLETE (0x0001)` or `MGMT_EV_CMD_STATUS (0x0002)` keyed by opcode and
index; the rest are asynchronous events. Dominux owns the mgmt framing/encode/decode in JS
(`src/bt/mgmt/*`), and the C shim only transports raw frames.

Required/used opcodes:

| Purpose | Opcodes |
| --- | --- |
| Version / commands / index list / info | `READ_VERSION 0x0001`, `READ_COMMANDS 0x0002`, `READ_INDEX_LIST 0x0003`, `READ_INFO 0x0004` |
| Settings | `SET_POWERED 0x0005`, `SET_DISCOVERABLE 0x0006`, `SET_CONNECTABLE 0x0007`, `SET_FAST_CONNECTABLE 0x0008`, `SET_BONDABLE 0x0009`, `SET_LINK_SECURITY 0x000A`, `SET_SSP 0x000B`, `SET_HS 0x000C`, `SET_LE 0x000D`, `SET_DEV_CLASS 0x000E`, `SET_LOCAL_NAME 0x000F` |
| Advertised services / identity | `ADD_UUID 0x0010`, `REMOVE_UUID 0x0011`, `SET_DEVICE_ID 0x0028`, `SET_PRIVACY 0x002F`, `SET_SECURE_CONN 0x002D`, `SET_STATIC_ADDRESS 0x002B`, `SET_APPEARANCE 0x0043` |
| Bond keys | `LOAD_LINK_KEYS 0x0012`, `LOAD_LONG_TERM_KEYS 0x0013`, `LOAD_IRKS 0x0030` |
| Connections | `DISCONNECT 0x0014`, `GET_CONNECTIONS 0x0015`, `GET_CONN_INFO 0x0031`, `LOAD_CONN_PARAM 0x0035`, `ADD_DEVICE 0x0033`, `REMOVE_DEVICE 0x0034` |
| Pairing | `PIN_CODE_REPLY 0x0016`, `PIN_CODE_NEG_REPLY 0x0017`, `SET_IO_CAPABILITY 0x0018`, `PAIR_DEVICE 0x0019`, `CANCEL_PAIR_DEVICE 0x001A`, `UNPAIR_DEVICE 0x001B`, `USER_CONFIRM_REPLY 0x001C`, `USER_CONFIRM_NEG_REPLY 0x001D`, `USER_PASSKEY_REPLY 0x001E`, `USER_PASSKEY_NEG_REPLY 0x001F` |
| OOB (not MVP) | `READ_LOCAL_OOB_DATA 0x0020`, `ADD_REMOTE_OOB_DATA 0x0021`, `REMOVE_REMOTE_OOB_DATA 0x0022` |
| Discovery | `START_DISCOVERY 0x0023`, `STOP_DISCOVERY 0x0024`, `START_SERVICE_DISCOVERY 0x003A`, `START_LIMITED_DISCOVERY 0x0041` |
| Name / blocking / advertising | `CONFIRM_NAME 0x0025`, `BLOCK_DEVICE 0x0026`, `UNBLOCK_DEVICE 0x0027`, `SET_ADVERTISING 0x0029`, `ADD_ADVERTISING 0x003E`, `REMOVE_ADVERTISING 0x003F`, `SET_SCAN_PARAMS 0x002C`, `SET_BREDR 0x002A`, `SET_WIDEBAND_SPEECH 0x0047` |

`START_DISCOVERY`'s `type` is the kernel bitmask: `0x01` BR/EDR, `0x06` LE
(public + random), `0x07` interleaved (`hci_core.h: DISCOV_TYPE_*`). LE IO capability is
`SMP_IO_KEYBOARD_DISPLAY = 4`.

Required/used events:

| Event | Opcode | Notes |
| --- | --- | --- |
| `CMD_COMPLETE`, `CMD_STATUS`, `CONTROLLER_ERROR` | `0x0001`, `0x0002`, `0x0003` | request completion/error |
| `INDEX_ADDED`, `INDEX_REMOVED` | `0x0004`, `0x0005` | adapter hotplug |
| `NEW_SETTINGS`, `CLASS_OF_DEV_CHANGED`, `LOCAL_NAME_CHANGED` | `0x0006`–`0x0008` | settings/power/alias updates |
| `NEW_LINK_KEY`, `NEW_LONG_TERM_KEY`, `NEW_IRK`, `NEW_CSRK` | `0x0009`, `0x000A`, `0x0018`, `0x0019` | persist when `store_hint` is set |
| `DEVICE_CONNECTED`, `DEVICE_DISCONNECTED`, `CONNECT_FAILED`, `AUTH_FAILED` | `0x000B`–`0x000D`, `0x0011` | connection state |
| `PIN_CODE_REQUEST`, `USER_CONFIRM_REQUEST`, `USER_PASSKEY_REQUEST`, `PASSKEY_NOTIFY` | `0x000E`, `0x000F`, `0x0010`, `0x0017` | agent prompts |
| `DEVICE_FOUND`, `DISCOVERING` | `0x0012`, `0x0013` | EIR/AD + RSSI + flags |
| `DEVICE_BLOCKED`, `DEVICE_UNBLOCKED`, `DEVICE_UNPAIRED`, `DEVICE_ADDED`, `DEVICE_REMOVED` | `0x0014`–`0x0016`, `0x001A`, `0x001B` | device cache/block state |
| `NEW_CONN_PARAM`, `UNCONF_INDEX_*`, `EXT_INDEX_*`, `NEW_CONFIG_OPTIONS`, `EXT_INFO_CHANGED`, `EXP_FEATURE_CHANGED`, `DEVICE_FLAGS_CHANGED` | `0x001C`–`0x002A` | optional/advanced |

Kernel mgmt/SMP/SSP performs pairing cryptography, key derivation and bond loading; dominux
never re-implements SMP in userspace for the MVP.

### 2.2 HCI channels and `/dev/vhci`

- `HCI_CHANNEL_CONTROL (3)` is the only HCI channel the stack uses in production.
- `HCI_CHANNEL_RAW (0)` is not a data path. Writes of non-whitelisted HCI commands require
  `CAP_NET_RAW`; useful only for diagnostics or a raw HCI host, neither of which we need.
- `HCI_CHANNEL_MONITOR (2)` requires `CAP_NET_RAW`; optional diagnostics/test tracing, never
  required to run Bluetooth.
- `HCI_CHANNEL_USER (1)` (**rejected**): it is exclusive, sets `HCI_USER_CHANNEL`, rejects a
  second opener with `-EUSERS`, calls `mgmt_index_removed`, and hides the controller from kernel
  mgmt/L2CAP/RFCOMM/SCO/SMP. We would have to rebuild the entire host stack. Dominux uses mgmt +
  `AF_BLUETOOTH` sockets.
- `/dev/vhci` (`CONFIG_BT_HCIVHCI`) creates a virtual controller for tests: opening it schedules
  controller creation after 1 s, or writing packet type `0xff` + opcode `0x00` creates immediately;
  writes inject HCI events/ACL/SCO and reads see host→controller packets. It is root-only; tests
  that use it are opt-in and never part of default `jsrex test`.

### 2.3 `AF_BLUETOOTH` sockets

| Protocol | Value | Use in dominux | Kernel covers | Capability / note |
| --- | --- | --- | --- | --- |
| `BTPROTO_L2CAP` | 0 | SDP (PSM 1), HIDP control/interrupt (PSM 17/19), AVDTP/AVCTP (PSM 25/23), LE ATT (CID 4), LE CoC | L2CAP signalling, ERTM/streaming, LE credit flow, security (`BT_SECURITY`) | Binding PSM `< 0x1001` (and fixed LE PSMs) needs `CAP_NET_BIND_SERVICE`; raw L2CAP needs `CAP_NET_RAW` |
| `BTPROTO_RFCOMM` | 3 | SPP, HFP/HSP AT, OBEX channel | RFCOMM multiplexing/credit | no extra capability in kernel `rfcomm/sock.c` |
| `BTPROTO_SCO` | 2 | HFP/HSP voice | SCO/eSCO link | mSBC/PLC remains userspace |
| `BTPROTO_HIDP` | 6 | classic HID host | HIDP + HID/input device registration via `HIDPCONNADD` | `CAP_NET_ADMIN` (`hidp/sock.c`) |
| `BTPROTO_BNEP` | 4 | PAN (later) | BNEP bridging/netdev | `CAP_NET_ADMIN`; requires netdev integration |
| `BTPROTO_ISO` | 8 | LE Audio (later) | ISO channels | later |
| `BTPROTO_AVDTP` | 7 | — | reserved enum, no kernel AVDTP socket implementation | use L2CAP PSM 25 |

Classic HID via kernel HIDP: SDP provides the HID record and **report descriptor**; dominux
connects two L2CAP sockets (control PSM 0x11, interrupt PSM 0x13) and calls
`ioctl(HIDPCONNADD, struct hidp_connadd_req)` with `ctrl_sock`, `intr_sock`, `rd_data/rd_size`,
`name`, `vendor`, `product`, `version`, `subclass`. Kernel creates the HID/input device; the
existing dominux evdev path (`src/backend/evdev.js` rescan `RESCAN_MS = 1000`,
`src/server/devices.js` `attach_evdev`) picks up `/dev/input/eventN` as an XI2 slave device with no
server change. Battery reporting for classic HID is limited by kernel HIDP ownership of the
control socket; MVP exposes `Battery1` where the kernel/sysfs exposes a power supply and can later
move classic HID to userspace HIDP + `/dev/uhid` if full feature-report polling is required.
BLE HOGP has no kernel implementation: dominux implements ATT/GATT over LE L2CAP CID 4 and feeds
the HID report descriptor/reports through `/dev/uhid` (`UHID_CREATE2`, `UHID_INPUT2`,
`UHID_GET_REPORT`, `UHID_SET_REPORT`, `UHID_OUTPUT`), which also makes the kernel create the input
device.

### 2.4 Crypto

Kernel `CONFIG_BT` selects `CRYPTO_ECDH`, `CRYPTO_CMAC`, `CRYPTO_AES`, `CRYPTO_SHA256` and
`CRYPTO_SKCIPHER`; SSP/LE SMP pairing and key derivation run in the kernel (`net/bluetooth/smp.c`,
`mgmt.c`). `AF_ALG` has no ECDH operation and is not needed. Per `VENDORING.md` §2.1, if a future
profile or userspace path genuinely needs crypto, use rung (c) **TinyCrypt** (Apache-2.0) when its
ECC/AES/SHA coverage suffices and **mbedTLS** (Apache-2.0, verify pinned version) only for full
ECDH/TLS; never write our own crypto. M0–M6 vendor neither because mgmt handles pairing; adding
either requires the vendor directory, `SOURCE`, license/notice and size-budget updates.

### 2.5 Ownership, coexistence and host BlueZ

- Kernel mgmt is not exclusive (see §1). Dominux enforces single ownership by policy:
  1. resolve/inherit host `org.bluez` on the target bus and do not start otherwise;
  2. take an exclusive service lock in `${DOMINUX_RUNTIME_DIR}/bluetooth/lock` (or scope state)
     and refuse a second dominux instance;
  3. when a hostile/foreign `org.bluez` owner exists on the system bus, readiness/health reports
     conflict and the worker exits with a clear log (no duelling mgmt writes);
  4. replacing host BlueZ requires the operator to stop and mask `bluetooth.service` before
     enabling the builtin `bluetooth` service. No automatic kill of a host daemon; an explicit
     takeover helper is an open question (§7).
- `HCI_CHANNEL_USER` is not used to force exclusivity (see §2.2).
- If the host has no Bluetooth hardware (`/sys/class/bluetooth` empty), the worker still owns
  `org.bluez` and publishes zero `Adapter1` objects; the tray's existing "no adapter" state
  applies. `doctor` explains why.

### 2.6 Privileges, rfkill, udev and kernel config

- Privileges: `CAP_NET_ADMIN` is required for trusted mgmt and HIDP/BNEP; `CAP_NET_RAW` for
  monitor/raw HCI diagnostics; `CAP_NET_BIND_SERVICE` for binding well-known L2CAP PSMs (SDP 1,
  AVRCP 23, AVDTP 25) as an acceptor. The foundation `bluetooth` catalog declares
  `CAP_NET_ADMIN` + `CAP_NET_RAW` and `user: root`; the `CAP_NET_BIND_SERVICE` gap is a proposed
  amendment in §7 (root retains it unless a bounding set removes it).
- `/dev/uhid` (and `/dev/uinput` where used) is `root:input 0660` on a stock host. With `user:
  root` the service can open it; if a dedicated non-root user is later used, add
  `groups: ["input"]` and a udev rule/logind ACL. The minimal rig has no udev; devtmpfs creates the
  nodes and the root session coordinator owns them.
- `/dev/vhci` is root-only and declared for the test/rig device checks, not a production
  requirement.
- rfkill is read from `/sys/class/rfkill/rfkill*/{type,soft,hard,name}` (no libudev); writing
  `soft` requires root/CAP_NET_ADMIN. The worker polls sysfs in its tick (or listens on
  `/dev/rfkill` when available) and maps blocked state to `Adapter1.PowerState`
  (`off-blocked`/`on-blocked`); `Set Powered true` fails with `org.bluez.Error.NotReady`/`Failed`
  while hard- or soft-blocked. Enabling `CONFIG_RFKILL=y` provides the class.
- Kernel config additions to `kernel/dominux.config` (the fragment merged over `tinyconfig`; all
  `=y` because modules are off):

```text
CONFIG_BT=y
CONFIG_BT_BREDR=y
CONFIG_BT_LE=y
CONFIG_BT_LE_L2CAP_ECRED=y
CONFIG_BT_RFCOMM=y
CONFIG_BT_HIDP=y
CONFIG_BT_BNEP=y          # later PAN; harmless
CONFIG_BT_HCIVHCI=y       # vhci smoke tests / rig
CONFIG_RFKILL=y
CONFIG_FW_LOADER=y
CONFIG_INPUT_MISC=y
CONFIG_INPUT_UINPUT=y
CONFIG_UHID=y
```

Target production hardware also needs its HCI transport built in (for example
`CONFIG_BT_HCIBTUSB=y`, `CONFIG_BT_HCIUART=y` + `CONFIG_BT_HCIUART_H4=y` and vendor protocol
options) and firmware files in the initramfs/rootfs `/lib/firmware` (or `CONFIG_EXTRA_FIRMWARE`);
this follows the existing DRM driver comment in `kernel/dominux.config`. `CONFIG_BT` auto-selects
the crypto symbols above; `CONFIG_CRYPTO_USER_API*` stays off.

## 3. Protocol and profile scope

### 3.1 Controller setup and lifecycle

- On start: `READ_VERSION`/`READ_COMMANDS`, `READ_INDEX_LIST`, per-index `READ_INFO` and optional
  `READ_EXT_INFO`/`READ_CONTROLLER_CAP`; publish `/org/bluez/hciN` with `Address`, `AddressType`,
  `Name`, `Alias`, `Class`, `Powered`, `PowerState`, `Discoverable`, `DiscoverableTimeout`,
  `Pairable`, `PairableTimeout`, `Discovering`, `UUIDs`, `Modalias`, `Roles`, `Manufacturer`,
  `Version`.
- Apply persisted adapter settings and load keys **before** `SET_POWERED true`: `SET_BONDABLE`,
  `SET_SSP`, `SET_SECURE_CONN`, `SET_LE`, `SET_BREDR`, `SET_IO_CAPABILITY` (`KeyboardDisplay`),
  `SET_LOCAL_NAME`, `SET_DEV_CLASS`, `ADD_UUID` for our supported services, and
  `LOAD_LINK_KEYS`, `LOAD_LONG_TERM_KEYS`, `LOAD_IRKS` from the bond store.
- Handle `INDEX_ADDED/REMOVED`, `NEW_SETTINGS`, `CONTROLLER_ERROR`; keep `Powered`/`Discovering`
  in sync with `NEW_SETTINGS` and `DISCOVERING`.

### 3.2 Inquiry and LE scanning

- `StartDiscovery`/`StopDiscovery` are per-client sessions (keyed by D-Bus sender) with
  BlueZ-style refcounting: start mgmt discovery when the first session begins, stop when the last
  ends or the client disconnects (`NameOwnerChanged`).
- `SetDiscoveryFilter` is userspace policy: `Transport` (`auto`/`bredr`/`le`) selects the mgmt
  type bitmask; `UUIDs`, `RSSI`, `Pathloss`, `Pattern`, `Discoverable`, `DuplicateData` filter/merge
  `DEVICE_FOUND` records in JS. `GetDiscoveryFilters` reports the supported list.
- EIR/AD decoder in JS handles flags, local name, TX power, class of device, 16/32/128-bit UUIDs,
  manufacturer data, service data, appearance and LE address type. `DEVICE_FOUND` creates or
  updates `Device1` paths `/org/bluez/hciN/dev_XX_XX_XX_XX_XX_XX` with `Name`, `Alias`, `Icon`,
  `Class`, `UUIDs`, `RSSI`, `TxPower`, `AddressType`, `Adapter`, `Connected`, `Paired`,
  `Trusted`, `ServicesResolved` as known.

### 3.3 Pairing, agents and bond store

- `Device1.Pair` → `MGMT_OP_PAIR_DEVICE` with `io_cap` (honour the requesting client's registered
  agent if any, otherwise the default agent). Translate:
  - `USER_CONFIRM_REQUEST` → `Agent1.RequestConfirmation` (numeric comparison) →
    `USER_CONFIRM_REPLY`/`USER_CONFIRM_NEG_REPLY`;
  - `USER_PASSKEY_REQUEST` → `RequestPasskey` → `USER_PASSKEY_REPLY`/neg;
  - `PASSKEY_NOTIFY` → `DisplayPasskey` (with `entered`);
  - `PIN_CODE_REQUEST` → `RequestPinCode`/`DisplayPinCode` (legacy PIN) → `PIN_CODE_REPLY`/neg;
  - `Cancel`/client disconnect → `CANCEL_PAIR_DEVICE`/neg reply, error
    `org.bluez.Error.Rejected`/`Canceled`.
- Kernel SSP/LE SMP handles just-works, numeric comparison, passkey and LE legacy/Secure
  Connections; the worker only relays prompts and persists `NEW_LINK_KEY`,
  `NEW_LONG_TERM_KEY`, `NEW_IRK`, `NEW_CSRK` events when `store_hint` is set. `UNPAIR_DEVICE`
  removes the bond and emits `InterfaceRemoved`/`PropertiesChanged` as appropriate.
- Bond store: `$DOMINUX_SERVICE_STATE_DIR` (system `/var/lib/dominux/bluetooth`, session
  `<runtime>/service/<id>/bluetooth`) created 0700; `settings.json`, `devices/<ADDR>.json`,
  `keys.json`; files 0600, written temp+rename atomically, never logged. Optional one-time import
  of host BlueZ `/var/lib/bluetooth/<hci>/<addr>/info` for migration.
- AgentManager1 registry maps agent object paths to the caller's unique bus name; agents and
  pending prompts are dropped on disconnect. Errors use BlueZ names
  (`org.bluez.Error.Rejected`, `DoesNotExist`, `AlreadyExists`, `NotReady`, `Failed`,
  `InProgress`, `NotSupported`, `NotAuthorized`, `Canceled`).
- `Device1.Connect`/`Disconnect`/`ConnectProfile`/`DisconnectProfile`, `Trusted`/`Alias` rw,
  `Blocked` rw, `ServicesResolved` and the `Disconnected(reason,message)` signal map to mgmt
  connection events and the connection manager. The connection manager auto-connects
  trusted/paired devices with backoff, prefers HID/A2DP/HFP profile order, and cleans up profile
  sockets on disconnect.

### 3.4 Classic HIDP

- SDP client over L2CAP PSM 1 queries the HID record and report descriptor (and is reusable for
  A2DP/AVRCP/HFP records).
- Open L2CAP PSM 17 (control) and 19 (interrupt) with appropriate `BT_SECURITY`; call
  `HIDPCONNADD` via `dxbt_hidp_add`; removal via `HIDPCONNDEL`/`dxbt_hidp_del`. Kernel creates
  the HID/input device; dominux's evdev hotplug attaches it as an XI2 slave device.
- Expose `Device1.Icon`/`Class`/`UUIDs` consistent with BlueZ (for the tray's device glyph map),
  `Battery1` when available (MVP: kernel/sysfs power supply; later userspace HIDP + uhid for
  feature-report battery/LEDs if needed), and clean disconnect/reconnect.

### 3.5 BLE HOGP and GATT

- ATT client over LE L2CAP `sockaddr_l2{ l2_cid = L2CAP_CID_ATT (4), l2_bdaddr_type = LE public/random }`
  with `BT_SECURITY` medium/high after bonding. Exchange MTU; discover GAP 0x1800, GATT 0x1801,
  Device Information 0x180A, Battery 0x180F and HID 0x1812 services.
- HOGP: read Report Map 0x2A4B, HID Information 0x2A4A, Protocol Mode 0x2A4E; enable
  notifications on Report characteristics (0x2A4D) and boot keyboard/mouse inputs; handle
  Output/Feature reports; pass the descriptor and reports to `/dev/uhid`.
- Battery Service: read Battery Level 0x2A19 and notify/read updates into `Battery1`.
- Generic GATT object model (`org.bluez.GattService1`, `GattCharacteristic1`,
  `GattDescriptor1`) and `GattManager1` are M6; the GATT/ATT codec is built in M4 for HOGP.
- `/dev/uhid` missing or unreadable → classic HIDP still works; HOGP is disabled and logged.

### 3.6 A2DP, AVRCP, SBC and sound integration

- SDP provides A2DP/AVRCP service records (optional but used for version/codec hints). AVDTP runs
  over L2CAP PSM 25: SEP discovery, get capabilities, set configuration, second streaming L2CAP
  channel, open/start/suspend/close. SBC is mandatory: 44.1/48 kHz, mono/joint stereo, bitpool
  negotiation, RTP/SBC payload framing.
- Roles: as A2DP Source (laptop → headset), create a playback node (`Audio/Sink` on the sound
  server) and encode PCM; as A2DP Sink (phone → laptop), create a capture node (`Audio/Source`)
  and decode PCM. `MediaTransport1` exposes `State` (`idle`/`pending`/`active`), `Codec`,
  `Configuration`, `Volume` (0–127), `Delay`, `Device`, `Endpoint`; `Media1` hosts
  `RegisterEndpoint`/`UnregisterEndpoint`/`RegisterApplication`; `MediaControl1` keeps the
  deprecated `Play`/`Pause`/`Stop`/`Next`/`Previous`/`VolumeUp`/`VolumeDown`/`Connected` surface
  for older clients. `MediaTransport1.Acquire()/TryAcquire()` and `Profile1.NewConnection` need
  Unix fd passing; `src/dbus/socket.js` currently uses `recv`/`send` while `dx_recv_fds`/
  `dx_send_fds` exist in the base shim, so `src/dbus` must gain fd send/recv when this lands.
- AVCTP over L2CAP PSM 23 with AVRCP (unit/subunit info, pass-through play/pause/next/previous,
  playback status and absolute-volume notifications) feeds `MediaControl1`/`MediaPlayer1` state
  and volume.
- Codec policy (`VENDORING.md` §2.1): own clean-room SBC is the preferred rung (b/c). MVP may use
  rung (e) `dlopen("libsbc.so.1")` with a checked symbol table, graceful `NO_LIB` degradation,
  verbatim LGPL-2.1+ notice, source/relink note in `THIRD_PARTY_NOTICES.md`, and no GPL `sbc`
  tools; `libsbc` is never statically linked into `libdominux-bt.so.1`. AAC/LDAC are later,
  optional host-only codecs with license/patent review.
- Audio data plane: `libdominux-bt.so.1` does not link or `dlopen` PipeWire. It exposes BT
  media-stream control to the worker and moves PCM through a sound-server-provided ring/fd (the
  `AUDIO-SERVER` contract, mapped to the existing `dxpw_*` PipeWire client path when only host
  PipeWire is present; no second PipeWire client in the BT `.so`). PCM/SBC/RTP processing lives in
  a native media thread that never calls JS; JS polls snapshot/version and a wake fd.

### 3.7 Later profiles

- HFP/HSP: RFCOMM + SDP channel/feature discovery, AT command parser (`AT+BRSF`, `AT+CIND`,
  `AT+CMER`, `AT+CHUP`, `AT+VGS/VGM`, battery), SCO socket (`BTPROTO_SCO`), CVSD passthrough and
  optional mSBC encode/decode + PLC; same sound-server endpoint contract.
- OBEX: separate session-bus service (`org.bluez.obex`) over RFCOMM/L2CAP channel from SDP.
- PAN: BNEP (`CAP_NET_ADMIN`) + netdev integration; `Network1`/`NetworkServer1`.
- LE Audio/ISO: `BTPROTO_ISO` + LC3 (Apache-2.0, verify) later.
- Legacy: legacy PIN pairing, pre-SSP devices, classic HID boot protocol, SDP legacy queries,
  rfkill-blocked power states — included in the pairing/HID milestones as applicable.

### 3.8 BlueZ-compatible D-Bus object model

All objects are served by the dominux D-Bus server implementation in JS on the resolved bus
(system bus / `dbus-system` for the canonical service; session bus for `bluetooth-session` dev).
Use `src/dbus/*` (codec/message/auth/socket/bus) plus a new object/property layer; no `libdbus`,
no BlueZ. Supported objects: `/` ObjectManager, `/org/bluez` AgentManager1/ProfileManager1,
`/org/bluez/hciN` Adapter1 (+ Media1, GattManager1, LEAdvertisingManager1),
`/org/bluez/hciN/dev_XX_...` Device1 + Battery1 (+ MediaControl1, MediaPlayer1),
`/org/bluez/hciN/dev_XX_.../fdN` MediaTransport1.

Minimum interface surface (based on BlueZ 5.88 D-Bus API; existing `tests/tray-bt.test.js` is
the compatibility oracle):

| Interface | Minimum properties / methods / signals | Milestone |
| --- | --- | --- |
| `org.freedesktop.DBus.ObjectManager` (at `/`) | `GetManagedObjects`, `InterfacesAdded`, `InterfacesRemoved` | M1 |
| `org.bluez.Adapter1` | Props `Address`, `AddressType`, `Name`, `Alias` rw, `Class`, `Connectable` rw, `Powered` rw, `PowerState`, `Discoverable` rw, `DiscoverableTimeout`, `Pairable` rw, `PairableTimeout`, `Discovering`, `UUIDs`, `Modalias`, `Roles`, `Manufacturer`, `Version`; methods `StartDiscovery`, `StopDiscovery`, `SetDiscoveryFilter`, `GetDiscoveryFilters`, `RemoveDevice`; `PropertiesChanged` | M1 |
| `org.bluez.Device1` | Props `Address`, `AddressType`, `Name`, `Alias` rw, `Icon`, `Class`, `Appearance`, `UUIDs`, `Paired`, `Bonded`, `Connected`, `Trusted` rw, `Blocked` rw, `WakeAllowed` rw, `Adapter` (`o`), `LegacyPairing`, `RSSI`, `TxPower`, `ServicesResolved`, `AdvertisingFlags`, `AdvertisingData`, `Modalias`; methods `Connect`, `Disconnect`, `ConnectProfile`, `DisconnectProfile`, `Pair`, `CancelPairing`; signal `Disconnected(reason, message)` | M1–M3 |
| `org.bluez.Battery1` | `Percentage` (`y`), optional `Source`, `Device`, `Charging` | M3–M4 |
| `org.bluez.AgentManager1` / `org.bluez.Agent1` | `RegisterAgent(o,s)`, `UnregisterAgent(o)`, `RequestDefaultAgent(o)`; `Release`, `RequestPinCode`, `DisplayPinCode`, `RequestPasskey`, `DisplayPasskey`, `RequestConfirmation`, `RequestAuthorization`, `AuthorizeService`, `Cancel` | M2 |
| `org.bluez.Media1` / `MediaEndpoint1` / `MediaTransport1` / `MediaControl1` | `RegisterEndpoint`, `UnregisterEndpoint`, `RegisterApplication`, `UnregisterApplication`; endpoint callbacks; `Acquire`/`TryAcquire`/`Release`, state/volume/delay; deprecated transport controls | M5 |
| `org.bluez.ProfileManager1`, `GattManager1`, `LEAdvertisingManager1` | `RegisterProfile`/`UnregisterProfile`; `RegisterApplication`/`UnregisterApplication`; `RegisterAdvertisement`/`UnregisterAdvertisement` | M6 |
| `org.freedesktop.DBus.Properties`, `Introspectable` | `Get`/`GetAll`/`Set`, `PropertiesChanged`, `Introspect` | M1 |
| `org.bluez.obex` | separate service-bus session API | later |

Error names must match BlueZ where clients branch on them:
`org.bluez.Error.{AlreadyExists,DoesNotExist,Failed,InProgress,InvalidArguments,NotAuthorized,NotAvailable,NotReady,NotSupported,Rejected,Canceled}` and
`org.freedesktop.DBus.Error.UnknownMethod`.

## 4. Consuming ADR-0001 and `SUBSYSTEMS.md`

### 4.1 Canonical catalog definition (`bluetooth`)

The service is a catalog record in `tools/service/catalog/bluetooth.js`, matching the
`SUBSYSTEMS.md` example exactly (system scope, disabled by default):

```json
{
  "name": "bluetooth",
  "description": "dominux Bluetooth stack (HCI/L2CAP, org.bluez compatible)",
  "scope": "system",
  "kind": "daemon",
  "provides": ["bluez"],
  "exec": { "builtin": "bluetooth" },
  "inherit": "host",
  "prefer": "builtin",
  "requires": ["dbus-system"],
  "after": ["dbus-system"],
  "capabilities": ["CAP_NET_ADMIN", "CAP_NET_RAW"],
  "user": "root",
  "runtimeDir": "bluetooth",
  "stateDir": "/var/lib/dominux/bluetooth",
  "ready": "dbus-name",
  "readyName": "org.bluez",
  "readyBus": "system",
  "restart": "on-failure",
  "restartSec": 2,
  "startLimit": { "count": 3, "intervalSec": 30 },
  "devices": ["/sys/class/bluetooth", "/dev/uhid"],
  "health": { "kind": "dbus-name", "name": "org.bluez", "bus": "system" },
  "enabledBy": []
}
```

- Runtime root is `/run/dominux` (`DOMINUX_RUNTIME_DIR`), private dir
  `/run/dominux/bluetooth`; state root is `/var/lib/dominux`, service state
  `/var/lib/dominux/bluetooth`; logs are `/var/log/dominux/bluetooth.log` under the built-in
  supervisor and journal under systemd. Workers read `DOMINUX_RUNTIME_DIR` /
  `DOMINUX_SERVICE_STATE_DIR` and never recompute paths.
- Resolution follows `SUBSYSTEMS.md` §4: `inherit(host: org.bluez on system bus)` → `builtin` →
  `system` (`bluetoothd`) → `missing`; default disabled (`enabledBy: []`). Host BlueZ is
  inherited and observed, never duplicated.
- Device/condition checks: `devices` is a doctor/hint declaration (SUBSYSTEMS has no `conditions`
  schema field). The worker enumerates `/sys/class/bluetooth`; no adapters is a valid degraded
  state (`STATUS=no adapter`) that still owns `org.bluez`. `/dev/uhid` absence disables BLE HOGP
  only; `/dev/vhci` is checked for rig/test diagnostics; `/dev/rfkill` or sysfs rfkill is probed
  when present.
- Readiness/health: the worker sends `READY=1` after its mgmt/bus setup and owns `org.bluez`;
  the supervisor's `dbus-name:org.bluez` probe (`readyBus: system`) confirms `active`, and
  `health` re-probes the same name. A missing host/system bus marks the service failed with a
  clear `dependency-failed`/`readiness-timeout` reason.

### 4.2 Session/dev mode and tray bus resolution

The canonical record is system scope. For rigs, nested/dev sessions and tests, the catalog adds a
session-scope dev entry (a feature-spec addition, not a change to the canonical record):

```json
{
  "name": "bluetooth-session",
  "description": "dominux Bluetooth stack (session/dev, org.bluez on session bus)",
  "scope": "session",
  "kind": "daemon",
  "provides": ["bluez"],
  "exec": { "builtin": "bluetooth" },
  "inherit": "host",
  "prefer": "builtin",
  "requires": ["dbus"],
  "after": ["dbus"],
  "runtimeDir": "bluetooth",
  "stateDir": "bluetooth",
  "ready": "dbus-name",
  "readyName": "org.bluez",
  "readyBus": "session",
  "restart": "on-failure",
  "restartSec": 2,
  "devices": ["/sys/class/bluetooth", "/dev/vhci"],
  "health": { "kind": "dbus-name", "name": "org.bluez", "bus": "session" },
  "enabledBy": [],
  "traceable": true
}
```

- It has no `capabilities`/`user` fields (validation forbids them on session scope). A root
  session coordinator (minimal rig) can therefore drive trusted mgmt as root; an unprivileged
  session cannot become a trusted mgmt client and degrades to owning `org.bluez` with no adapter
  (use host BlueZ/inherit on normal hosts). Because `inherit: "host"` applies, a live host
  `org.bluez` on the system bus also prevents the dev entry from starting (avoiding a mgmt duel
  with `bluetoothd`); the rig has no host BlueZ so it starts on the session bus.
- The same worker (`exec.builtin: "bluetooth"`) reads `DOMINUX_SCOPE` and selects
  `readyBus: session` vs `system`; no second implementation. Tests run the worker standalone per
  `SUBSYSTEMS.md` §5.5:
  `DOMINUX_STANDALONE=1 DOMINUX_RUNTIME_DIR=<tmp> jsrex run <share>/tools/dominux.js service exec bluetooth`.
  The earlier `dominux bt --service --bus session` daemon spelling is superseded by the catalog
  worker and `dominux service exec`; no ad-hoc service spawning is added.
- **Tray resolution without touching global env:** `src/tray/bt/index.js` resolves the bus in
  this order:
  1. `DOMINUX_BT_BUS_ADDRESS` (explicit override; tests/system integrations);
  2. `DOMINUX_BT_READY` path if set, else `${XDG_RUNTIME_DIR}/bluetooth/ready` (written by the
     session worker; JSON `{ bus:"session", address, adapter, pid, version }`, mode 0600,
     same-uid);
  3. `DBUS_SYSTEM_BUS_ADDRESS` or `unix:path=/var/run/dbus/system_bus_socket` (current host
     BlueZ path).
  In system-replace mode the tray uses the system bus and no ready file. Dominux never sets
  `DBUS_SYSTEM_BUS_ADDRESS` globally for the session, so NM/UPower/accounts tray providers keep
  using the host system bus. The TRAY spec's provider contract keeps the `bt` element/menu
  unchanged.
- Host BlueZ inherit/takeover: if `org.bluez` is owned on the host system bus (or an active
  system `bluetoothd` is detected), the resolver chooses `inherit`; to use the builtin stack the
  operator explicitly enables `bluetooth` (system) after stopping/masking the host `bluetooth`
  service. Conflict detection lives in resolution/health/doctor; replacing a live host daemon is
  never silent. Enabling/disabling units is `dominux subsystem install --scope=system` /
  `systemctl`, rendered from the same definition; no hand-run `dominux bt` daemon.

### 4.3 Worker contract, state and permissions

- Worker entry: `dominux service exec bluetooth` → `tools/cli/service.js` → `src/service/worker.js`
  → `src/subsystems/bluetooth/index.js` exporting `run_bluetooth(ctx)`. `src/subsystems/index.js`
  statically maps `bluetooth: run_bluetooth`; `src/service/worker.js` is imported by
  `scripts/standalone.js` (directly or via `tools/cli/service.js`) and `tools/cli/bt.js` is
  imported by the standalone manifest so `jsrex compile` embeds both.
- `run_bluetooth(ctx)` uses `ctx.ready()`, `ctx.status(text)`, `ctx.stopping()`, `ctx.signal`; it
  installs SIGTERM/SIGINT only in `src/service/worker.js`, exits `0` on clean stop, `1` on
  runtime failure, `2` on bad config, `75` on temporary device failure. `ready: dbus-name` is
  probed by the supervisor; the worker also sends `READY=1` once it owns `org.bluez`.
- Scope env: `DOMINUX_SCOPE` (`system`|`session`), `DOMINUX_RUNTIME_DIR`,
  `DOMINUX_SERVICE_STATE_DIR`, `DBUS_SYSTEM_BUS_ADDRESS` (when `dbus-system` is owned) or
  `DBUS_SESSION_BUS_ADDRESS` (session), `NOTIFY_SOCKET`. No runtime path is hard-coded in a
  worker or feature module.
- State/permissions: service state dir is created 0700 by the manager; `keys.json`/per-device
  files 0600; `settings.json` 0600; dirs 0700; atomic temp+rename; never log key material. System
  mode uses `/var/lib/dominux/bluetooth` (owner root, 0700); session mode uses the session
  service state dir. Rendered systemd unit (`systemd/dominux-bluetooth.service`) sets
  `User=root`, `AmbientCapabilities=CAP_NET_ADMIN CAP_NET_RAW`, `RuntimeDirectory=
  dominux/bluetooth`, `StateDirectory=dominux/bluetooth`, `StateDirectoryMode=0700`,
  `PartOf=dominux-session.target`-equivalent system ordering, and is produced by
  `tools/service/render.js` (canonical templates under `systemd/`).
- `doctor` rows (`tools/cli/doctor.js` + `dominux subsystem doctor`): `bluetooth-service`
  (resolved mode, active state, `org.bluez` owner), `bluetooth-host-conflict`
  (`bluetooth.service` active/name owned), `bluetooth-adapter` (`/sys/class/bluetooth`,
  hci count), `bluetooth-devices` (`/sys/class/bluetooth`, `/dev/uhid`, `/dev/vhci` for rig),
  `bluetooth-caps` (`CAP_NET_ADMIN`/`CAP_NET_RAW` effective or root), state dir 0700/writable,
  kernel config/module presence and firmware hints.
- `tools/cli/bt.js` (`dominux bt ...`, registered in `tools/dominux.js`/`help.js`) is a
  Bluetooth-specific diagnostics/test surface talking to the resolved bus (status/adapters/
  devices/dump/pair-for-tests/vhci trace); lifecycle remains `dominux subsystem
  start|stop|status|install bluetooth`.

## 5. Consuming ADR-0002, ADR-0003 and `VENDORING.md`

### 5.1 Dependency rungs and licensing

| Capability | Rung | Decision |
| --- | --- | --- |
| HCI/mgmt/L2CAP/RFCOMM/SCO/HIDP/BNEP/ISO, `/dev/vhci`, `/dev/uhid`, sysfs rfkill | **a** | Kernel sockets/ioctls through `libdominux-bt.so.1` and `dx_*`; own `native/bt/bt_abi.h` ABI declarations (do not copy GPL BlueZ headers or GPL kernel-internal headers) |
| Mgmt/EIR/SDP/ATT/GATT/AVDTP/AVRCP/HFP-AT state machines, BlueZ D-Bus objects, bond store | **b** | Own JS in `src/bt/*`; no BlueZ daemon/tools, no `libbluetooth` |
| Pairing crypto | **c** (only if ever needed) | Kernel mgmt/SMP already does SSP/LE SMP and derives keys; vendor neither TinyCrypt nor mbedTLS for M0–M6. If a future path needs userspace crypto: TinyCrypt (Apache-2.0) first, mbedTLS (Apache-2.0, verify) only for full ECDH/TLS; never own crypto |
| SBC codec | **b** preferred / **e** conditional | Own clean-room SBC preferred; MVP may `dlopen("libsbc.so.1")` (LGPL-2.1+, GPL-2+ tools excluded) with checked symbols, source/relink notice and graceful fallback; never statically linked into the MIT `.so` |
| Audio data plane | **e** via sound subsystem | Existing PipeWire client path `dxpw_*` / AUDIO-SERVER sound-server stream contract; no PipeWire symbols linked into `libdominux-bt.so.1` |
| BlueZ-compatible D-Bus API | **b** | Own object manager/agent/property layer in JS on `src/dbus`/DBUS-SERVER; BlueZ daemon/tools GPL-2+ forbidden, `libbluetooth` mixed GPL/LGPL forbidden |

`THIRD_PARTY_NOTICES.md` gets an entry only if libsbc is actually dlopened (system `dlopen`
linkage, LGPL-2.1+, relink/source note); TinyCrypt/mbedTLS entries are added only when vendored.

### 5.2 `libdominux-bt.so.1` flat ABI

- Library: `native/bt/` compiled to `libdominux-bt.so.1` (SONAME, hidden visibility, version
  script `bt.map` exporting only `dxbt_*`, `-Wl,--gc-sections -Wl,-z,defs
  -Wl,--exclude-libs,ALL`, stripped in release). Cap: **≤ 512 KiB stripped** per
  `VENDORING.md` §6 (`native/budget.json`). NEEDED entries are only the C runtime; no
  `-lpipewire`, `-lsbc`, `-lbluetooth`, `-lasound`, `-lwayland`.
- Public header `native/bt/bt.h` is the complete ABI contract; no vendor/kernel headers in it;
  `int dxbt_abi(void)` returns the ABI version (bumped when shared structs/signatures change).
  Errors are negative codes: `DXBT_OK 0`, `DXBT_ERR -1`, `DXBT_NO_LIB -2`, plus
  `DXBT_ERR_AGAIN -3`, `DXBT_ERR_PERM -4`, `DXBT_ERR_INVALID -5`, `DXBT_ERR_UNSUPPORTED -6`,
  `DXBT_ERR_NO_DEVICE -7`, `DXBT_ERR_IO -8`; `const char *dxbt_error(void)` is host-owned and
  valid until the next call. C never calls `exit`/`abort` or throws.
- Lifecycle and event/poll surface (ADR-0003 template):
  - `int dxbt_start(void)`, `void dxbt_stop(void)`, `int dxbt_abi(void)`,
    `const char *dxbt_error(void)`;
  - `int dxbt_fd(void)` returns the pollable fd (epoll/multiplex fd; `-1` when stopped);
  - `int dxbt_dispatch(int timeout_ms)` performs the bounded poll/wait and converts readiness
    and state changes into events; `int dxbt_subscribe(dxbt_event_cb cb, void *user)` installs
    the main-loop callback fired only during `dxbt_dispatch`; the event ring is bounded
    (`DXBT_EVENT_RING` slots), fixed `dxbt_event` records (`kind`, `fd`, `token`, `error`, `len`,
    bounded `data[]`), with a documented overflow event so JS can resync from mgmt/state;
  - `int dxbt_watch(int fd, int token, int kind)` / `int dxbt_unwatch(int token)` register
    socket/fd readiness with the multiplex fd; watch/close ownership is explicit (`fd -1` means
    none; owned fds are closed by the receiver; host-retained fds are `dup`ed before return).
- Flat transport/control calls (no structs by value containing pointers; JS owns mgmt/protocol
  bytes, C owns kernel structs):
  - mgmt: `dxbt_mgmt_open(void)` (creates/binds the control socket, returns fd),
    `long dxbt_mgmt_send(const void *frame, size_t len)`,
    `long dxbt_mgmt_recv(void *buf, size_t cap)`; JS encodes/decodes the mgmt header/payload;
  - sockets: `dxbt_sock_open(int type)`, `dxbt_l2cap_bind/connect(fd, addr_text, addr_type,
    psm, cid)`, `dxbt_rfcomm_bind/connect(fd, addr_text, channel)`, `dxbt_sco_connect(fd,
    addr_text)`, `dxbt_accept(fd)`, `dxbt_set_security(fd, level)`, `long dxbt_send(fd, buf,
    len)`, `long dxbt_recv(fd, buf, cap)`, `dxbt_close(fd)`, `dxbt_set_nonblock(fd)`, address
    conversion between BlueZ `AA:BB:...` text and `bdaddr_t`/`sockaddr_*` in C;
  - HIDP: `dxbt_hidp_add(ctrl_fd, intr_fd, rd, rd_len, name, vendor, product, version,
    subclass)`, `dxbt_hidp_del(addr_text)`;
  - UHID: `dxbt_uhid_open(void)`, `dxbt_uhid_create(fd, rd, rd_len, name, vendor, product,
    bus)`, `dxbt_uhid_send(fd, kind, report_id, data, len)`, `dxbt_uhid_close(fd)`;
  - media: `dxbt_media_start(token, pcm_ring_fd, direction, rate, channels)`,
    `dxbt_media_stop(token)`, `dxbt_media_set_volume(token, milli)`,
    `dxbt_media_state(token, ...)` or snapshot/version + wake fd; `dxbt_snapshot()`/
    `dxbt_buffer()` follow the `dxpw_snapshot`/`dxpw_buffer` pattern when state is pulled;
  - codec capability probe (`dxbt_audio_caps()`) reports SBC available via own codec or
    dlopened `libsbc`; missing codec → `DXBT_ERR_UNSUPPORTED` (HID still works).
- Buffers: pointers returned by `dxbt_error()`/`dxbt_buffer()` are valid only until the next call
  or `dxbt_dispatch()`; JS copies with `readMemory` immediately. JS struct offset tables for
  `dxbt_event`/media snapshot are verified by `make -C native layout` (`native/layout.c`
  additions), matching ADR-0003 §5.
- Threads: the control plane runs on the JS tick; only the media data plane may own a native
  thread (mirroring `native/pw*.c`). That thread never calls the JS trampoline: it publishes a
  mutex-protected snapshot with a version counter and a wake fd included in `dxbt_fd()`; JS
  polls/reads it on its tick. One `rt:ffi` call per state transition; no blocking calls on the
  JS isolate; `dxbt_dispatch(timeout_ms)` is bounded.
- JS adapter: exactly one, `src/bt/backend.js`, using the shared `open_native()` resolver from
  `VENDORING.md` (`DOMINUX_BT_LIB` override for tests/dev, then `versions/<v>/lib/libdominux-bt.so.1`,
  then dev candidates), checking `dxbt_abi()` and degrading missing `.so`/symbols to `Error`/`null`
  values. No other JS file calls `dlopen` or names `dxbt_*` symbols.
- Missing library behavior: if `libdominux-bt.so.1` is absent, the worker still owns `org.bluez`
  (if a bus is available), exposes zero adapters, logs a reason and sets `STATUS=degraded:
  native Bluetooth library missing`; it does not throw or kill the session. `doctor` reports the
  missing/mismatched `.so`.

### 5.3 Audio data plane and sound-server integration

- `libdominux-bt.so.1` owns the media thread and (when enabled) AVDTP RTP/SBC/SCO processing; it
  does not contain PipeWire or PulseAudio symbols. The worker registers an endpoint with the
  resolved sound subsystem (builtin `audio`/`dxa_*` when `AUDIO-SERVER` lands, or host
  PipeWire/PulseAudio via the existing `dxpw_*` client path), using a record:
  `{ direction: 'playback'|'capture', mediaClass: 'Audio/Sink'|'Audio/Source', format: 'S16LE',
  rate: 44100|48000, channels: 2, ringFd, ringBytes, nodeName, properties }`.
- The sound side owns the PCM ring/fd/node and client-facing routing; the BT media thread reads
  or writes PCM frames and hands them to/from AVDTP/SCO. When no sound server exists, control
  profiles (HID, discovery, pairing) still work and A2DP reports `UNSUPPORTED`/no audio node
  rather than crashing.
- `MediaTransport1` volume maps to 0–127; the sound server applies the cubic scaling used by the
  existing audio tray (`src/tray/audio/scale.js`). Transport state changes follow AVDTP
  open/start/suspend/close and are flushed in one D-Bus batch per tick.

### 5.4 Module and file layout

| Path | Responsibility |
| --- | --- |
| `src/subsystems/index.js` | `WORKERS = { ..., bluetooth: run_bluetooth, ... }` static map |
| `src/subsystems/bluetooth/index.js` | worker bootstrap: ctx wiring, `run_bluetooth(ctx)`, standalone/test mode |
| `src/bt/index.js`, `service.js` | service composition, single tick, readiness, bus setup |
| `src/bt/config.js` | env/scope/config parsing; adapter hint; dev `DOMINUX_BT_BUS`/ready path |
| `src/bt/backend.js` | single native adapter: symbol table, `open_native`, `dxbt_abi`, event-ring drain, snapshot pull, graceful errors |
| `src/bt/mgmt/{codec,ops,events,client}.js` | mgmt framing, opcode/event tables, request/reply timeouts |
| `src/bt/{adapter,discovery,connection,rfkill}.js` | adapter/settings, discovery sessions/filters, connection manager, rfkill sysfs |
| `src/bt/{pairing,agent_bridge}.js` | pairing state machine, AgentManager1/Agent1 bridge, prompts/timeouts |
| `src/bt/store.js`, `devices.js` | bond/device JSON store atomic/0600, device model records |
| `src/bt/dbus/{server,objects,properties,bluez_adapter,bluez_device,bluez_agent,media}.js` | ObjectManager/Properties/Introspectable, BlueZ interfaces, batched signal flush |
| `src/bt/profiles/sdp/*.js` | SDP client codec + HID/A2DP/AVRCP/HFP record parsers |
| `src/bt/profiles/hid/*.js` | classic HIDP orchestration via SDP + L2CAP + `dxbt_hidp_*`, battery |
| `src/bt/profiles/{att,gatt,hogp}/*.js` | ATT PDU codec, GATT client, HOGP/Report/Battery, uhid bridge |
| `src/bt/profiles/{a2dp,avrcp}/*.js` | AVDTP SEP/state machine, SBC/RTP framing, AVCTP/AVRCP, media D-Bus |
| `src/bt/profiles/hfp/*.js` | later: RFCOMM/AT/SCO/mSBC |
| `native/bt/{bt.h,bt.c,mgmt.c,sock.c,hidp.c,uhid.c,audio.c,sbc.c,sbc_load.c,bt.map,README.md}` | `dxbt_*` ABI, kernel structs/socket glue, HIDP/UHID, media thread, own/dlopen SBC |
| `native/bt/bt_abi.h`, `native/layout.c` additions | own kernel ABI declarations; struct offset checks |
| `tools/service/catalog/{bluetooth,bluetooth-session}.js` | frozen service definitions |
| `tools/service/render.js` + `systemd/dominux-bluetooth.service` | rendered unit (caps/state/runtime/log) |
| `tools/cli/bt.js` | BT diagnostics/test CLI; lifecycle via `dominux subsystem` |
| `tests/bt-*.test.js`, `tests/fixtures/bt/*` | fake shim/mgmt/EIR/SDP/ATT/AVDTP fixtures; D-Bus object/agent tests |
| `kernel/dominux.config` | BT/HIDP/UHID/VHCI/RFKILL/FW_LOADER fragment additions |
| `native/libs.manifest`, `native/budget.json`, `scripts/audit-native.sh` | `libdominux-bt.so.1` entry, 512 KiB cap, export/NEEDED audit |
| `tools/cli/{layout,install,doctor,help}.js`, `tools/dominux.js`, `scripts/{build-release,build-standalone,check}.js/.sh` | manifest-driven staging/materialization, `bt` feature selection, doctor rows, CLI registration |

Runtime constraints from `SUBSYSTEMS.md`: `src/service/*` never imports `tools/*`; `src/subsystems/bluetooth/*` reads paths from env; `src/bt/backend.js` is the only native-symbol consumer for Bluetooth; `src/subsystems/bluetooth/*` may import `src/bt/*` and `src/backend/shim.js` but never spawns a daemon or hard-codes runtime paths.

## 6. Milestones and acceptance tests

All tests run with `jsrex test 'projects/dominux/tests/**/*.test.js'` and `sh scripts/check.sh`.
Default tests never require root, hardware, systemd, a real D-Bus daemon or `/dev/vhci`; probes,
clocks, buses and native shims are injectable (same pattern as `tests/tray-bt.test.js` and
`tests/fixtures/evdev-shim.js`). Existing `tests/tray-bt.test.js` must keep passing unchanged.

### M0 — Foundation: catalog, worker, ABI shell, store, D-Bus skeleton

- Add the catalog definitions (`tools/service/catalog/bluetooth.js`,
  `bluetooth-session.js`), `src/subsystems/index.js` worker registration,
  `src/subsystems/bluetooth/index.js`, `src/bt/*` skeletons, `native/bt/bt.h` + `libdominux-bt.so.1`
  build target (hidden visibility, `bt.map`, SONAME), `src/bt/backend.js`, `native/libs.manifest`,
  `native/budget.json` (512 KiB), `scripts/standalone.js` imports, `tools/cli/bt.js` registration,
  doctor rows and kernel fragment additions.
- Acceptance:
  - `tests/service-catalog.test.js`-style checks: `bluetooth` normalizes, `exec.builtin` exists in
    `WORKERS`, `scripts/standalone.js` reaches `src/service/worker.js` and `tools/cli/bt.js`,
    `bluetooth-session` validates without caps/user on session scope.
  - `tests/bt-native.test.js`: fake `dxbt` shim (queue events, poll fd, error codes); missing
    `.so`/`DXBT_NO_LIB` degrades to no adapters without throwing; `dxbt_abi()` mismatch is an
    `Error`; `make -C native layout` checks `dxbt_event` offsets; export/NEEDED/size gates.
  - `tests/bt-store.test.js`: bond/device store atomic temp+rename, 0600 files, 0700 dirs,
    round-trip, no secret logging; temp state dirs.
  - `tests/bt-dbus.test.js`: ObjectManager/Properties/Introspectable codec and batched
    `InterfacesAdded`/`PropertiesChanged` flush over a fake bus; `tests/tray-bt.test.js` resolves
    its fake BlueZ objects through the same object layer.
  - `tests/bt-service.test.js`: worker standalone (`DOMINUX_STANDALONE=1`, no notify socket)
    becomes ready, owns `org.bluez` on a fake/session bus, writes `${DOMINUX_RUNTIME_DIR}/bluetooth/ready`,
    exits 0 on SIGTERM; missing adapter → zero `Adapter1` objects and ready.
  - `sh scripts/check.sh` passes (native audit, license, size budget, jsrex tests).

### M1 — Controller and discovery

- Mgmt client: `READ_VERSION`/`READ_COMMANDS`/`READ_INDEX_LIST`/`READ_INFO`; settings and key
  load; `Adapter1` properties/methods; `INDEX_ADDED/REMOVED`, `NEW_SETTINGS`, `DISCOVERING`;
  discovery session refcount/filters; EIR/AD parser; `Device1` upsert and `PropertiesChanged`;
  rfkill sysfs/PowerState; `dominux bt status`/diagnostics.
- Acceptance:
  - `tests/bt-mgmt.test.js`: fixed mgmt byte fixtures for every used opcode/event (header/endian/
  `index`), request/reply matching, `CMD_STATUS` mapping to BlueZ error names, timeout and
  malformed-frame handling.
  - `tests/bt-eir.test.js`: EIR/AD fixtures (name, UUIDs, class, TX power, manufacturer/service
  data, flags, appearance, LE address type), duplicate-data suppression, RSSI/Transport filters.
  - `tests/bt-adapter.test.js`: settings transitions, discovery sessions per sender, client
  disconnect cleanup, rfkill blocked → `PowerState`/`Set Powered` error.
  - `tests/bt-dbus-adapter.test.js`: exact `Adapter1`/`Device1` property signatures and
    `GetManagedObjects` shape expected by `tests/tray-bt.test.js`; tray renders `bt off/on/scan`.
  - vhci smoke (`scripts/daily/bt-vhci-probe` or `tests/fixtures/bt/vhci.js`, opt-in/root):
    open `/dev/vhci` (write `0xff 0x00`), emulate controller commands, verify mgmt READ_INFO →
    power on → start discovery → injected `DEVICE_FOUND` creates Device1 and signals; no default
    CI dependency.
  - Hardware checklist: adapter address/version/manufacturer/class; power toggle; scan finds a
    phone/headset with name/RSSI/UUIDs; device disappears on remove; rfkill block/unblock.

### M2 — Pairing, agents and bonds

- `Device1.Pair`/`CancelPairing`/`UNPAIR_DEVICE`; agent bridge for SSP confirm/passkey/just-works,
  legacy PIN and LE legacy/Secure Connections through mgmt; AgentManager1 defaults/per-caller
  agents; prompt UI routed to the existing tray agent; bond key events and load before power;
  pairing/connection state in `Device1`.
- Acceptance:
  - `tests/bt-pairing.test.js`: fake mgmt/clock state machine for every event pair
    (confirm/neg, passkey reply/neg, PIN reply/neg, passkey notify/display, cancel/timeout,
    client disconnect while pending), error names.
  - `tests/bt-agent.test.js`: fake bus AgentManager1/Agent1, KeyboardDisplay registration,
    caller-scoped agent selection, default agent, `RequestConfirmation`/`RequestPasskey`/PIN
    wiring compatible with `src/tray/bt/agent.js`; `tests/tray-bt.test.js` still passes.
  - `tests/bt-bond-store.test.js`: `NEW_LINK_KEY`/`NEW_LONG_TERM_KEY`/`NEW_IRK`/`NEW_CSRK` persist
    only with `store_hint`; restart loads via `LOAD_*` before `SET_POWERED`; unpair removes;
    0600/atomic properties.
  - Hardware checklist: pair a keyboard and phone via tray dialogs (numeric confirmation and
    passkey), reject wrong confirmation, restart service and reconnect without re-pairing,
    unpair/remove clears state.

### M3 — Classic HID host

- SDP client (PSM 1), HID record/report descriptor parsing, L2CAP PSM 17/19, `dxbt_hidp_add`
  (`HIDPCONNADD`), device lifecycle, LED handling via kernel input, best-effort `Battery1`,
  `Icon`/`Class`/`UUIDs` emission.
- Acceptance:
  - `tests/bt-sdp.test.js`: SDP PDU codec + attribute search fixtures (HID, A2DP, AVRCP, HFP),
    fragmented/continuation responses, error/timeout paths.
  - `tests/bt-hid.test.js`: fake shim for L2CAP connect, security level, `HIDPCONNADD` ioctl args
    (report descriptor, name, vendor/product), removal, disconnect cleanup, missing
    `/dev/uhid` irrelevant to classic HID.
  - Integration/hardware checklist: real keyboard/mouse pair+connect; `/dev/input/eventN` appears
    within one evdev rescan; dominux server emits XI2 `SlaveAdded/SlaveAttached` and keys/motion
    work (`xev`/XI2 probe); Caps/Num LED sync; disconnect removes device (synthetic releases);
    reconnect; `Battery1` shown if supported.

### M4 — BLE HOGP and GATT foundation

- ATT PDU client over LE L2CAP CID 4 (`BT_SECURITY`), GATT discovery/read/write/notify, HID
  service 0x1812 (Report Map/Input/Output/Feature, CCCD, Protocol Mode), Battery service 0x180F,
  `/dev/uhid` create/input/get/set/output, reconnect/bonding, `Battery1`.
- Acceptance:
  - `tests/bt-att.test.js`: ATT MTU exchange, find information, read/write/notify/indicate,
    long reads/prepare writes, error codes, segmentation across L2CAP chunks.
  - `tests/bt-gatt.test.js`: fake GATT database fixtures, service/characteristic/descriptor
    discovery, CCCD write, HOGP report map handoff, battery read/notify, uhid calls observed via
    fake shim.
  - Hardware checklist: BLE keyboard/mouse/gamepad pair+connect; typing/pointing observed in
    dominux XI2 devices; battery percentage reported; reconnect after suspend; disconnect
    deletes uhid device; unavailable `/dev/uhid` disables HOGP but keeps classic HID.

### M5 — A2DP, AVRCP and sound-server integration

- AVDTP over L2CAP PSM 25 (SEP discovery, get capabilities, set configuration, open/start/
  suspend/close, streaming channel), SBC encode/decode (own codec or rung-e `dlopen("libsbc.so.1")`
  with graceful fallback), RTP framing, A2DP Source (`Audio/Sink` node) and Sink
  (`Audio/Source` node), sound-server PCM ring contract (`dxpw_*`/AUDIO-SERVER) with native media
  thread + snapshot/wake fd, volume/delay/transport D-Bus, AVCTP/AVRCP PSM 23 basics,
  Media1/MediaEndpoint1/MediaTransport1/MediaControl1, D-Bus fd passing in `src/dbus`.
- Acceptance:
  - `tests/bt-avdtp.test.js`: AVDTP signalling codec/state machine fixtures (SEP discovery,
    capabilities, set config, open/start/suspend/close, invalid transitions/timeouts), SBC
    payload/RTP header tests, bitpool/rate/channel negotiation.
  - `tests/bt-sbc.test.js`: known SBC frame vectors (or libsbc dlopen fallback tests with a fake
    `libsbc` symbol table), `NO_LIB` → A2DP disabled but HID works.
  - `tests/bt-avrcp.test.js`: AVCTP/AVRCP unit info, pass-through, notification, absolute volume
    codec fixtures; `MediaControl1`/`MediaTransport1` property/signal tests.
  - `tests/bt-audio.test.js`: fake sound-server contract: playback stream writes PCM ring,
    capture reads PCM ring, volume 0–127 ↔ milli scaling, media-thread snapshot/version/wake fd
    never invokes JS; missing sound server degrades cleanly.
  - Hardware checklist: headset as A2DP sink (laptop source) — play tone/music, codec/bitpool
    negotiation, suspend/resume, volume from D-Bus/tray, disconnect stops node; phone as source
    (laptop A2DP sink) — audio arrives at the sound server and renders; PipeWire/WirePlumber or
    builtin audio node visible; no xruns under a test tone; AVRCP play/pause/next works.

### M6 — GATT objects, HFP, OBEX, PAN and later

- Generic GATT client objects (`GattService1`/`GattCharacteristic1`/`GattDescriptor1`) and
  `GattManager1`; `ProfileManager1`; `LEAdvertisingManager1`; HFP/HSP (RFCOMM + SDP + AT + SCO +
  optional mSBC/PLC) through the same sound contract; OBEX session service; BNEP/PAN; LE
  Audio/ISO; legacy edge cases.
- Acceptance:
  - `tests/bt-gatt-dbus.test.js`: GATT object tree, read/write/notify methods, `GattManager1`
    registration, errors; `tests/bt-hfp.test.js`: AT parser/state machine, RFCOMM setup, SCO
    endpoint with mSBC vectors when enabled; `tests/bt-obex.test.js`: OBEX/OBEX-client fixtures;
    `tests/bt-pan.test.js`: BNEP socket/netdev contract (injected ops).
  - Hardware checklist per enabled profile; optional profiles never fail the service when
    disabled/absent.

### Cross-milestone gates

- `sh scripts/check.sh` passes at every milestone; `scripts/audit-native.sh` confirms
  `libdominux-bt.so.1` exports only `dxbt_*`, NEEDED only C runtime, and ≤ 512 KiB stripped;
  `scripts/license-check.sh` reports no BlueZ/libbluetooth/GPL files and any libsbc entry is
  system-dlopen with a relink/source note; `scripts/size-budget.sh` passes.
- `dominux service exec bluetooth` works under both the built-in supervisor and rendered
  `dominux-bluetooth.service`; `dominux subsystem status bluetooth` reports readiness/health;
  `tests/tray-bt.test.js` and all existing tray/session tests stay green.
- No default test or build touches `/dev/vhci`, `/dev/uhid`, mgmt or a real bus; hardware and
  vhci checks are explicit opt-in commands documented in the daily-driver checklist.

## 7. Risks and open questions

### Risks

1. **Mgmt ownership and host BlueZ conflict.** Kernel permits multiple trusted mgmt sockets and
   routes events to all of them; a host `bluetoothd` can race power, discovery, pairing and key
   events. Correctness depends on policy checks (host name owner, lock, explicit enable/takeover)
   and never starting beside `bluetoothd`.
2. **Privileges and capability set.** `CAP_NET_ADMIN`/`CAP_NET_RAW` are declared; well-known
   L2CAP PSM binds (SDP 1, AVRCP 23, AVDTP 25) also need `CAP_NET_BIND_SERVICE`. `user: root`
   covers this today, but a bounding set or a future non-root user would break listener profiles;
   `/dev/uhid` needs `input` group if not root.
3. **Kernel configuration/firmware.** `tinyconfig` has no modules; BT drivers/firmware must be
   built in and firmware staged in the initramfs/rootfs. Unknown target hardware drivers can make
   the stack look broken with a clean log; kernel-config and firmware checks belong in `doctor`.
4. **Bluetooth ABI headers/licensing.** BlueZ `lib/bluetooth` and kernel-internal headers are
   GPL/mixed; we must define our own `bt_abi.h` and verify all struct offsets/ioctl values with
   `make -C native layout`. Any accidental header copy is a license failure.
5. **Classic HID battery/LEDs.** Kernel HIDP owns the control/interrupt sockets and hides HID
   feature reports; battery for classic HID may be missing until a userspace HIDP + uhid path is
   added. Report-descriptor/SDP quirks vary by device.
6. **BLE HOGP/GATT complexity.** ATT/GATT/HOGP is a real userspace increment; encryption,
   reconnection, CCCD handling and report-map quirks need hardware testing.
7. **A2DP/AVDTP/SBC and sound integration.** Codec/interop/quality issues; SBC license mechanics;
   AAC/LDAC patent/license constraints; host PipeWire's bluez5 monitor may race or duplicate
   endpoints if Media1 is registered; fd passing in `src/dbus` is not implemented yet; sound
   server contract (`AUDIO-SERVER`) is not yet on disk and must be agreed before M5.
8. **Service model evolution.** `dbus-system`, `DBUS-SERVER`, `tools/service/*` and session
   supervisor are being built in parallel under ADR-0001/`SUBSYSTEMS.md`; Bluetooth must not
   invent a second spawn path or path formula, and worker tests need their seams.
9. **Minimal rig/udev absent.** `/dev/uhid`, `/dev/rfkill`, `/dev/vhci` permissions and sysfs
   availability differ between the minimal initramfs and hosts; degraded states must be explicit
   in logs/doctor.
10. **Test realism.** `/dev/vhci` cannot emulate a full link-layer/SMP peer; protocol correctness
    relies on byte fixtures and fake shims plus a hardware matrix. Avoid tests that only assert
    "does not throw".

### Open questions / proposed amendments

- **Proposed amendment (foundation `SUBSYSTEMS.md` §3.3/§11):** add `CAP_NET_BIND_SERVICE` to the
  canonical `bluetooth` catalog `capabilities` (or explicitly document that `user: root` retains
  it) because binding SDP PSM 1, AVRCP PSM 23 and AVDTP PSM 25 requires it (`l2cap_sock.c`); also
  consider adding `/dev/vhci` to `devices` for rig/test diagnostics and `groups: ["input"]` if a
  dedicated non-root user is ever chosen.
- `AUDIO-SERVER.md` is not yet in `docs/specs/`: M5 depends on its stream/ring endpoint contract
  and whether the builtin sound server or host PipeWire (`dxpw_*`) provides the node. Decide the
  exact contract before implementing M5; no direct PipeWire symbols in `libdominux-bt.so.1`.
- Should `bluetooth` enable an explicit `--takeover` style verb (stop/mask host `bluetooth.service`)
  or remain a documented manual operator step? The foundation has no takeover field; current
  plan is manual + clear conflict reporting.
- Should the canonical `bluetooth` service be enabled by default in a `dominux-system`/rig
  profile when no host BlueZ exists, or stay `enabledBy: []` per foundation? Current plan keeps it
  opt-in.
- How much of `Media1`/`MediaEndpoint1`/`MediaTransport1` (and fd-passing `Acquire()`) is required
  for PipeWire/PA interop versus own sound-server nodes? Decide after M5 prototype; add fd-passing
  to `src/dbus/socket.js` only when needed.
- Should classic HID use kernel HIDP (M3 plan, limited battery) or userspace HIDP + uhid for
  battery/LED parity with HOGP? Revisit after M3 hardware results.
- Ownership/bond migration from an existing host BlueZ `/var/lib/bluetooth` store: import once
  during takeover or start clean? Default plan offers optional one-time import.
- Whether `bluetooth-session` should be its own catalog entry (plan above) or a profile override
  of `bluetooth` with scope session; depends on `tools/service/resolve.js` implementation and
  cross-scope name uniqueness rules.
- Whether `/dev/rfkill` event subscription or sysfs polling is preferred in the minimal rig;
  plan starts with sysfs polling and adds `/dev/rfkill` when present.

## Milestone checklist

### M0 — Foundation: catalog, worker, ABI shell, store, D-Bus skeleton

- [ ] Add `tools/service/catalog/bluetooth.js` (canonical system definition) and `bluetooth-session.js` (dev/session entry)
- [ ] Register `bluetooth: run_bluetooth` in `src/subsystems/index.js` and create `src/subsystems/bluetooth/index.js`
- [ ] Implement `src/bt/backend.js` (single native adapter, `open_native`, `dxbt_abi`, event-ring drain, graceful errors)
- [ ] Add `native/bt/bt.h` + `libdominux-bt.so.1` build target (hidden visibility, `bt.map` exports only `dxbt_*`, SONAME, NEEDED C runtime only)
- [ ] Add `native/bt/{bt,mgmt,sock,hidp,uhid,audio}.c` skeletons and `dxbt_start/stop/abi/error/fd/dispatch/subscribe` stubs
- [ ] Add `native/bt/bt_abi.h` and `native/layout.c` offset checks for `dxbt_event`/snapshot structs
- [ ] Add `native/libs.manifest` entry and `native/budget.json` cap (≤ 512 KiB stripped) for `libdominux-bt.so.1`
- [ ] Add `src/bt/store.js` (atomic 0600 bond/device store, 0700 dirs, temp+rename) and `src/bt/dbus` object manager/properties skeleton
- [ ] Add worker standalone mode (`DOMINUX_STANDALONE=1`, ready file `${DOMINUX_RUNTIME_DIR}/bluetooth/ready.json`) and `tools/cli/bt.js` diagnostics registration
- [ ] Add `scripts/standalone.js` imports for `src/service/worker.js` and `tools/cli/bt.js`; update `tools/dominux.js`/`help.js`
- [ ] Add `kernel/dominux.config` BT/HIDP/UHID/VHCI/RFKILL/FW_LOADER/INPUT_MISC fragment additions
- [ ] Add doctor rows for service/caps/devices/state dirs and fake-shim tests (`bt-native`, `bt-store`, `bt-dbus`, `bt-service`)

### M1 — Controller and discovery

- [ ] Implement mgmt client (READ_VERSION/COMMANDS/INDEX_LIST/INFO, settings, key load, request/reply timeout) in `src/bt/mgmt/*`
- [ ] Implement `Adapter1` properties/methods and `Device1` upsert from `DEVICE_FOUND`, `INDEX_*`, `NEW_SETTINGS`, `DISCOVERING`
- [ ] Implement EIR/AD parser and per-client discovery sessions/filters (`StartDiscovery`, `StopDiscovery`, `SetDiscoveryFilter`, `GetDiscoveryFilters`)
- [ ] Implement rfkill sysfs watcher and `PowerState`/blocked power errors
- [ ] Implement `RemoveDevice`, `Device1` path/address mapping and batched `InterfacesAdded`/`PropertiesChanged` flush
- [ ] Pass `tests/bt-mgmt`, `tests/bt-eir`, `tests/bt-adapter`, `tests/bt-dbus-adapter` byte/fake-bus tests and keep `tests/tray-bt.test.js` green
- [ ] Add opt-in `/dev/vhci` smoke fixture (controller init, power, discovery, injected `DEVICE_FOUND`)
- [ ] Record hardware checklist results (adapter power, scan, device list, rfkill)

### M2 — Pairing, agents and bonds

- [ ] Implement `Device1.Pair`/`CancelPairing`/`Unpair` + mgmt prompt event translation (SSP confirm/passkey, legacy PIN, LE legacy/SC via kernel SMP)
- [ ] Implement AgentManager1/Agent1 bridge (KeyboardDisplay, per-sender/default agents, timeouts, cancel, BlueZ error names)
- [ ] Route prompts to existing tray agent (`src/tray/bt/agent.js`) and verify `tests/tray-bt.test.js` agent tests still pass
- [ ] Persist `NEW_LINK_KEY`/`NEW_LONG_TERM_KEY`/`NEW_IRK`/`NEW_CSRK` with `store_hint`; load keys before `SET_POWERED true`; handle unpair/remove
- [ ] Add optional one-time BlueZ `/var/lib/bluetooth` import path (disabled by default)
- [ ] Pass `tests/bt-pairing`, `tests/bt-agent`, `tests/bt-bond-store`; record hardware pairing/reconnect/unpair checklist

### M3 — Classic HID host

- [ ] Implement SDP client (PSM 1) and HID/A2DP/AVRCP/HFP record parsers in `src/bt/profiles/sdp/*`
- [ ] Implement classic HID orchestration (L2CAP PSM 17/19, `BT_SECURITY`, `dxbt_hidp_add`/`del`, report descriptor)
- [ ] Emit device Icon/Class/UUIDs and best-effort `Battery1`; handle LEDs/disconnect/reconnect cleanup
- [ ] Verify kernel HIDP input devices appear via existing evdev rescan/XI2 slave path without server changes
- [ ] Pass `tests/bt-sdp`, `tests/bt-hid`; record hardware keyboard/mouse/LED/reconnect checklist

### M4 — BLE HOGP and GATT foundation

- [ ] Implement ATT PDU codec + GATT client over LE L2CAP CID 4 (`BT_SECURITY`, MTU, read/write/notify)
- [ ] Implement HOGP service 0x1812 (Report Map/Input/Output/Feature, CCCD, Protocol Mode) and Battery service 0x180F/0x2A19
- [ ] Implement `/dev/uhid` bridge (`dxbt_uhid_*`) and reconnect/bonding flow; `Battery1`
- [ ] Degrade cleanly when `/dev/uhid` is missing (classic HID still works)
- [ ] Pass `tests/bt-att`, `tests/bt-gatt`; record hardware BLE keyboard/mouse/gamepad/battery checklist

### M5 — A2DP, AVRCP and sound-server integration

- [ ] Implement AVDTP signalling/state machine over L2CAP PSM 25 (SEP discovery, capabilities, configure, open/start/suspend/close)
- [ ] Implement SBC codec path (preferred own codec or rung-e `dlopen("libsbc.so.1")` with checked symbols, LGPL notice/relink note, graceful fallback)
- [ ] Implement RTP/SBC framing + A2DP Source/Sink roles and media thread with snapshot/version/wake fd
- [ ] Agree and implement sound-server endpoint contract (`dxpw_*` host PipeWire path / future `dxa_*` builtin audio), volume 0–127 mapping, no PipeWire symbols in `libdominux-bt.so.1`
- [ ] Implement `Media1`/`MediaEndpoint1`/`MediaTransport1`/`MediaControl1` D-Bus objects and `MediaTransport1.Acquire()` fd passing in `src/dbus`
- [ ] Implement AVCTP/AVRCP PSM 23 basics (unit info, pass-through, playback status, absolute volume)
- [ ] Pass `tests/bt-avdtp`, `tests/bt-sbc`, `tests/bt-avrcp`, `tests/bt-audio`; record hardware headset/phone A2DP/AVRCP/volume checklist

### M6 — GATT objects, HFP, OBEX, PAN and later

- [ ] Implement generic GATT object model (`GattService1`/`GattCharacteristic1`/`GattDescriptor1`) and `GattManager1`
- [ ] Implement `ProfileManager1` and `LEAdvertisingManager1`
- [ ] Implement HFP/HSP (RFCOMM + SDP + AT + SCO + optional mSBC/PLC) through the sound-server contract
- [ ] Implement OBEX session-bus service (`org.bluez.obex`) and BNEP/PAN (`Network1`/`NetworkServer1`) behind opt-in flags
- [ ] Evaluate LE Audio/ISO (`BTPROTO_ISO` + LC3) and legacy edge cases after core profiles are stable
- [ ] Pass per-profile fixture tests and record hardware checklists for each enabled profile
