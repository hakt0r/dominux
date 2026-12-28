# TODO — remaining work

Decision records live in [`adr/README.md`](./adr/README.md); implementation
contracts live in [`specs/README.md`](./specs/README.md).

## Open cross-spec decisions

- Per-user vs per-session scope for `dbus`/`audio` (`SUBSYSTEMS.md` §15.1,
  `MULTISEAT-MESH.md` §7.5): session scope is kept for now; per-seat sessions
  rely on it.
- Builtin sound-server default and portal/secrets activation: the session
  defaults to the built-in `dbus` worker, but `audio` still prefers host
  `pipewire`/`pulseaudio` (`SYSTEM_UNTIL_BUILTIN_LANDS` in
  `tools/session/services.js`). Decide when to flip the audio default and how
  `portal`/`secrets` activation resolves through the built-in bus.
- Wayland policy (`WAYLANDX.md` §6): default `WAYLAND_DISPLAY` export vs
  opt-in, DM/root socket ownership and stale-socket cleanup, idle/DPMS
  integration.
- Bluetooth policy (`BLUETOOTH.md` §7): explicit host-BlueZ takeover verb
  vs documented manual masking, one-time host bond-store import, host
  `Media1` vs builtin sound-server BT nodes, rfkill events vs polling.

## Deferred and hardware verification

- Deferred Bluetooth codecs/profiles: HFP mSBC/PLC (`HFP_DEFERRED.msbc/plc`)
  and LE Audio/ISO (`BTPROTO_ISO` + LC3), recorded in `docs/BLUETOOTH.md`.
- Deferred audio hardware paths: real ALSA card/mixer/UCM profile and port
  matrix, timerfd/htimestamp latency sampling, and the kernel PCM `/dev/snd`
  fallback for hosts without `libasound` (`native/audio/README.md`).
- Automatic DM parking invocation (the DM leaves `--park` to the operator) and
  live two-user fast-switch acceptance on hardware.
- Hardware validation matrices and real-client checks: ALSA/UCM cards, BT
  M1–M6 profiles, tray real apps and multi-output, Wayland real clients /
  capture / layer-shell / portal tools, multiseat/seatd/logind seats, and live
  `host2` acceptance.
- Optional D-Bus activation mapping / opt-in `.service` files for
  notify/sni on an external `dbus-daemon`.
