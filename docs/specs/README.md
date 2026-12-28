# Next-round feature specifications

Specs are implementation plans bound by the ADRs in [`../adr/`](../adr/README.md).
Each spec states its current-state findings, contracts, module layout,
milestones and acceptance tests. Milestone checklists live in
[`../TODO.md`](../TODO.md).

| Spec | Subsystem | Consumes ADRs |
| --- | --- | --- |
| [`SUBSYSTEMS.md`](./SUBSYSTEMS.md) | Service model, supervision, sockets, systemd | 0001 |
| [`VENDORING.md`](./VENDORING.md) | Native deps, licensing, bundling, size budget | 0002, 0003 |
| [`DBUS-SERVER.md`](./DBUS-SERVER.md) | Builtin D-Bus message bus | 0001, 0002, 0003 |
| [`AUDIO-SERVER.md`](./AUDIO-SERVER.md) | Builtin sound server (PulseAudio/PipeWire compatible) | 0001, 0002, 0003 |
| [`BLUETOOTH.md`](./BLUETOOTH.md) | Kernel-API Bluetooth stack, BlueZ-compatible D-Bus | 0001, 0002, 0003 |
| [`TRAY.md`](./TRAY.md) | Complete system tray, SNI, dbusmenu, XEmbed, icons | 0001, 0002, 0003 |
| [`WAYLANDX.md`](./WAYLANDX.md) | Wayland compatibility for real-world clients | 0001, 0002, 0003 |
| [`MULTISEAT-MESH.md`](./MULTISEAT-MESH.md) | Multicursor, multiseat, multiuser, mesh | 0001, 0002, 0003 |
