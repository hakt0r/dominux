# BLUETOOTH — hardware checklists (M1–M5) and M6 scope decisions

Manual field checklists for the completed Bluetooth milestones, plus the M6
enabled-profile checklist and the LE Audio/ISO scope evaluation. Fixture and
fake-bus tests live under `tests/bt-*.test.js`; these lists cover real radios,
firmware and hardware that tests cannot emulate.

## Overview

The built-in `bluetooth` catalog worker (`dominux subsystem start bluetooth`,
system scope) runs `libdominux-bt.so.1` for kernel mgmt/HCI/L2CAP/RFCOMM/SCO,
HIDP and `/dev/uhid` glue, with the JS stack under `src/bt/` implementing
adapters, discovery, pairing/agents, GATT/HOGP, A2DP/AVRCP/SBC, optional
HFP/OBEX/PAN, and the BlueZ-compatible `org.bluez` D-Bus object model. Bond and
key state lives in `/var/lib/dominux/bluetooth` (0700 dirs, 0600 files). The
tray provider (`src/tray/bt/`) reads the same `org.bluez` D-Bus. `dominux
doctor` reports `bluetooth-m6` (catalog/scope, mgmt native lib, adapters,
bluez bus, vhci) and `bluetooth-audio` (A2DP endpoints/routing and bus
presence); optional profiles stay off unless `DOMINUX_BT_HFP`,
`DOMINUX_BT_OBEX` or `DOMINUX_BT_PAN` is enabled.

## How to exercise the stack

1. Stop and mask host `bluetooth.service` before using the builtin stack.
2. Enable the `bluetooth` catalog service (system scope) or run the session
   worker with `DOMINUX_SCOPE=session` on a rig without host BlueZ.
3. Use the tray Bluetooth menu or `dominux subsystem status bluetooth`; the
   worker must own `org.bluez` with `PowerState=on`.
4. Capture `journalctl -u dominux-bluetooth` / worker logs while testing.

## M1 — adapter power, scan, rfkill

- [ ] `Adapter1` appears at `/org/bluez/hciN` with the controller address,
      name, class and `PowerState=on`.
- [ ] `Powered=false` clears discoverable/connectable state; `Powered=true`
      restores persisted settings without losing the bond list.
- [ ] `StartDiscovery` from the tray shows nearby classic and LE devices;
      each `Device1` has address, RSSI and name/alias where advertised.
- [ ] `SetDiscoveryFilter` Transport (`auto`/`bredr`/`le`) changes what
      appears; two clients scanning keep discovery alive until both stop or
      disconnect.
- [ ] `rfkill soft-block` (or hard block) moves `PowerState` to
      `off-blocked`/`on-blocked`; `Powered=true` fails with a BlueZ error and
      recovers after `rfkill unblock bluetooth`.
- [ ] Unplug/replug USB adapter or reload HCI driver: old adapter objects
      disappear, new adapter appears, tray recovers without restarting the
      session.
- [ ] No adapter (no `/sys/class/bluetooth` entries): worker still owns
      `org.bluez` and publishes zero adapters.

## M2 — pairing, reconnect, unpair

- [ ] Pair a phone with numeric comparison (`RequestConfirmation`): accept
      succeeds, reject returns `org.bluez.Error.Rejected` and leaves the device
      unpaired.
- [ ] Pair a headset/phone with passkey entry (`RequestPasskey` /
      `DisplayPasskey`); verify the entered value and cancel/timeout paths.
- [ ] Pair a legacy device with PIN (`RequestPinCode`/`DisplayPinCode`).
- [ ] Disconnect the agent client mid-pair: pairing is canceled cleanly and
      no stale prompt remains.
- [ ] Pair, restart the worker, and reconnect without re-pairing; verify
      `keys.json` is 0600 and settings/devices directories are 0700.
- [ ] Unpair/RemoveDevice: device disappears from ObjectManager, bond/key
      files no longer contain the address, and the remote cannot reconnect
      without pairing again.
- [ ] `Trusted=true` device reconnects on boot/radio power-on.

## M3 — classic HID keyboard, mouse, LED, reconnect

- [ ] Pair and connect a classic Bluetooth keyboard: `/dev/input/eventN`
      appears after the evdev rescan and typing reaches an X/Wayland client.
- [ ] Pair and connect a classic mouse: motion, buttons, wheel.
- [ ] Caps Lock/Num Lock LED state follows the host keyboard state; unplugging
      or disconnecting suppresses stuck keys.
- [ ] Disconnect removes the input device cleanly; reconnect restores input
      without re-pairing.
- [ ] `Device1.Icon`/`Class`/`UUIDs` identify input devices correctly.
- [ ] If the device exposes battery in sysfs, `Battery1.Percentage` shows.

## M4 — BLE HOGP keyboard/mouse/gamepad/battery

- [ ] Pair and connect a BLE keyboard: typing works through `/dev/uhid` and
      the dominux input path; boot-protocol fallback works if supported.
- [ ] Pair and connect a BLE mouse: pointing, buttons and wheel.
- [ ] Pair and connect a BLE gamepad: axes/buttons map as expected; report
      IDs are preserved when the report map uses multiple reports.
- [ ] `Battery1.Percentage` and charging state update from Battery Service
      notifications and reads.
- [ ] Suspend/resume or radio power-cycle: device reconnects and notifications
      resume (CCCD resubscription) without re-pairing.
- [ ] Disconnect destroys the UHID device; no stale `/dev/input/eventN` or
      leaked `/dev/uhid` node remains.
- [ ] With `/dev/uhid` absent, classic HID still works and HOGP fails cleanly
      with a logged reason (no service crash).

## M5 — A2DP, AVRCP and volume

- [ ] Headset as A2DP sink (laptop source): pair/connect, play a tone/music,
      verify negotiated SBC rate/channel mode/bitpool, suspend/resume and
      disconnect stop the sound endpoint node.
- [ ] `MediaTransport1` appears with state `idle`/`pending`/`active`, codec
      and configuration; `Acquire`/`TryAcquire`/`Release` pass a valid fd.
- [ ] Volume from D-Bus and tray maps 0–127 to sound-server milli and reaches
      the headset; delay property stays sane.
- [ ] Phone as A2DP source (laptop sink): audio arrives at the sound server
      capture node and renders through the chosen sink.
- [ ] AVRCP play/pause/stop/next/previous work from `MediaControl1`, and
      `MediaPlayer1` status/track/position update.
- [ ] With no sound server available, control profiles (HID/discovery/pairing)
      still work and A2DP reports a clean unsupported/no-sound error.

## M6 — enabled profiles checklist

Enable optional features explicitly with `DOMINUX_BT_HFP=1`,
`DOMINUX_BT_OBEX=1`, and `DOMINUX_BT_PAN=1` (all default off). Disabled or
absent optional profiles must never fail the daemon.

- [ ] Generic GATT objects: register a local application through
      `GattManager1.RegisterApplication`, verify
      `GattService1`/`GattCharacteristic1`/`GattDescriptor1` appear under the
      application path, `ReadValue`/`WriteValue` honor offset/MTU, and
      `StartNotify`/`StopNotify` toggle `Notifying` and emit property changes.
- [ ] `ProfileManager1` accepts `RegisterProfile` with UUID, options and
      RFCOMM channel; `UnregisterProfile` removes it and client disconnect
      cleans up owned profiles.
- [ ] `LEAdvertisingManager1` registers/unregisters advertisements, updates
      `ActiveInstances`, exposes `Supported*` properties and calls `Release`
      on the advertisement object.
- [ ] HFP/HSP (`DOMINUX_BT_HFP=1`): pair/connect a headset, verify SDP HFP/HSP
      record (RFCOMM channel/features), the AT handshake
      (`AT+BRSF`, `AT+CIND=?`, `AT+CIND?`, `AT+CMER`), `AT+VGS/VGM` volume,
      `AT+CHUP` hangup, and SCO audio endpoints at 8 kHz mono. mSBC and PLC are
      explicitly deferred (`HFP_DEFERRED.msbc/plc`, `create_msbc_codec()`
      returns a `Deferred` error); CVSD only.
- [ ] OBEX (`DOMINUX_BT_OBEX=1`): session-bus `org.bluez.obex` service responds
      on `Client1`/`Session1`/`Transfer1` and `AgentManager1`; create a session,
      connect, `SetFolder`/`CreateFolder`/`PutFile`/`GetFile` and verify the
      transfer object reports `complete` with matching size/transferred.
- [ ] BNEP/PAN (`DOMINUX_BT_PAN=1`): `NetworkServer1.Register`/`Unregister`
      accept PAN UUIDs; `Network1.Connect` performs the BNEP setup handshake
      with the PAN peer, creates/removes the netdev through injected ops, and
      updates `Connected`/`Interface`/`UUID`; `Disconnect` tears it down.

## Fixture test map

| Area | Fixture tests |
| --- | --- |
| GATT object model + `GattManager1` | `tests/bt-gatt-dbus.test.js` |
| `ProfileManager1`, `LEAdvertisingManager1`, service wiring | `tests/bt-profile-advertising.test.js` |
| HFP/HSP AT codec, session, RFCOMM/SDP host, SCO sound contract | `tests/bt-hfp.test.js` |
| OBEX packet/client codec and `org.bluez.obex` D-Bus service | `tests/bt-obex.test.js` |
| BNEP codec, `Network1`/`NetworkServer1`, PAN host wiring | `tests/bt-pan.test.js` |

## LE Audio/ISO evaluation (deferred)

Decision: **LE Audio and ISO are out of scope for M6** and stay deferred until
the core profiles above have hardware soak time. Scope and gaps:

- **Kernel/ABI:** `BTPROTO_ISO` (8) is not in `native/bt/bt_abi.h` or
  `libdominux-bt.so.1`; `dxbt_sock_open` rejects it and `src/backend/bt.js`
  exposes no ISO constants or bind/connect wrappers. Adding it requires ABI
  additions (`bt.h`, `bt.map`, `bt_abi.h`, JS adapter symbols) plus ISO
  socket options and controller LE Audio capability checks.
- **Codec:** LC3 encode/decode is mandatory and absent. It would need a
  clean-room or Apache-2.0 vendored implementation with budget/license updates
  in `native/libs.manifest`, `native/budget.json`, and notices.
- **Profiles:** BAP/CAP/PACS/ASCS/BASS state machines, ASE/CIS/BIS
  configuration, codec-capability negotiation, and multi-stream synchronization
  are not implemented. Existing A2DP/SBC and HFP paths do not exercise the
  isochronous data plane.
- **Sound contract:** `src/bt/profiles/a2dp/sound.js` and the sound-server
  endpoint contract are PCM-ring based, single-direction and non-isochronous;
  LE Audio needs multi-stream, 16/24/32 kHz/48 kHz frames, presentation delay
  and synchronized endpoints.
- **Hardware:** target controllers must advertise LE Audio/ISO support and
  compatible firmware; the current minimal rig has no such radio, so fixture
  tests alone cannot validate timing.

Legacy edge cases already covered by M1–M5: legacy PIN pairing, pre-SSP
devices, classic HID boot protocol via HOGP, SDP continuation/legacy queries,
and rfkill-blocked power states. Remaining legacy hardware quirks (vendor
report descriptors, broken CCCD/write-without-response peers) belong to
per-device soak testing rather than new profiles.
