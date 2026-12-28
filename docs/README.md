# dominux documentation

Reference pages and the hardware verification record.

## Reference

| File | What it answers |
| --- | --- |
| [`PROTOCOL.md`](./PROTOCOL.md) | Implemented core requests and extensions, with wire opcodes and per-extension gaps. |
| [`CONSTANTS.md`](./CONSTANTS.md) | Exported names and numeric values from `js/rt/x11/server/protocol/*.js`, including the extension registry. |
| [`ARCHITECTURE.md`](./ARCHITECTURE.md) | How a tick flows through connection, dispatch, state and the backend, and which file owns what. |
| [`BACKEND.md`](./BACKEND.md) | The native shim and feature-library ABI, struct offsets, ioctl numbers, DRM/KMS flow and Vulkan entry points. |
| [`XKB.md`](./XKB.md) | Keyboard layout compilation with libxkbcommon, configuration precedence, dead keys and state. |
| [`VT.md`](./VT.md) | Console VT ownership, the `VT_PROCESS` handshake, sysfs active-VT watcher and DRM master handover. |
| [`RELEASE.md`](./RELEASE.md) | Reproducible release build, output manifest and homepage publication. |
| [`BUNDLES.md`](./BUNDLES.md) | Session profiles, the inherit → builtin → system → bundle policy, and the systemd display manager. |
| [`CLI.md`](./CLI.md) | The user-facing `dominux` CLI, config, systemd units, launcher keys and troubleshooting. |
| [`AUDIO.md`](./AUDIO.md) | Built-in sound server config, formats/resampling, ALSA device handling, latency diagnostics and Bluetooth A2DP. |
| [`BLUETOOTH.md`](./BLUETOOTH.md) | Manual hardware checklists for the Bluetooth stack (M1–M6), fixture test map and deferred LE Audio/ISO scope. |
| [`BAR.md`](./BAR.md) | The status strip: compute-shader field, overlays, transport and layout. |
| [`TRAY.md`](./TRAY.md), [`TRAY-*`](./TRAY.md) | Tray providers, menus, popups, networking, bluetooth and energy elements. |
| [`NOTIFY.md`](./NOTIFY.md) | The `org.freedesktop.Notifications` provider, toasts, centre and prompt forms. |
| [`LAUNCHER.md`](./LAUNCHER.md) | The Quicksilver launcher: model, keys, rendering and execution. |
| [`DBUS.md`](./DBUS.md), [`XSETTINGS.md`](./XSETTINGS.md) | The bundled D-Bus client and XSETTINGS manager. |
| [`WAYLAND.md`](./WAYLAND.md), [`MIGRATION.md`](./MIGRATION.md) | Native Wayland client protocol and live session migration. |
| [`NETWORK.md`](./NETWORK.md), [`NOISE.md`](./NOISE.md), [`RANDR.md`](./RANDR.md) | TCP/xhost access, the baseline warning-noise inventory and output configuration. |

## Next round

| File | What it answers |
| --- | --- |
| [`adr/README.md`](./adr/README.md) | Architecture decisions: subsystem isolation (0001), vendoring/bundling (0002), native ABI layering (0003). |
| [`specs/README.md`](./specs/README.md) | Feature specs: service model, vendoring, D-Bus server, audio server, Bluetooth, tray, waylandX, multiseat/mesh. |
| [`TODO.md`](./TODO.md) | Remaining open work: hardware matrices, deferred feature items and cross-spec decisions. |

## Verification

| File | What it answers |
| --- | --- |
| [`DAILY-DRIVER.md`](./DAILY-DRIVER.md) | The eight-scenario harness: video, gaming, browsing, vsync, fencing/updates, artifacts, input and fd stability. Build/deploy, KMS vs nested, procedures, failure signatures and the test → code-path map. |
| [`DAILY-RUN.md`](./DAILY-RUN.md) | Hardware evidence on `host2` (RTX 3060, HDMI-A-1): the initial audit and Fix passes 1–4, with commands, numbers and evidence paths. |

## Related top-level pages

| File | What it answers |
| --- | --- |
| [`../README.md`](../README.md) | Project overview, status and layout. |
| [`../ROADMAP.md`](../ROADMAP.md) | Current milestones and remaining open work. |
| [`../AGENTS.md`](../AGENTS.md) | Local coding rules for protocol, server, extension and backend code. |
| [`../src/ext/README.md`](../../../js/rt/x11/server/ext/README.md) | The extension handler contract (jsrex engine). |
| [`../src/server/core/README.md`](../../../js/rt/x11/server/core/README.md) | The core handler map and per-family files (jsrex engine). |
| [`../native/README.md`](../native/README.md) | The native shim, feature libraries and their build. |
| [`../site/README.md`](../site/README.md) | The homepage and release installer. |
