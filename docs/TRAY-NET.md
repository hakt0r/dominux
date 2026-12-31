# TRAY-NET — the network element

`src/tray/net/` is the NetworkManager tray provider. It talks directly to
`org.freedesktop.NetworkManager` over the system D-Bus (`src/dbus`); it never
shells out to `nmcli` and never touches X11 or the webview.

```js
import { create_net } from './net/index.js'

const net = create_net({ bus, connect_bus, interval = 30_000, debounce_ms = 150 })
```

`bus`/`connect_bus`, clock, pump and timeouts are injection seams; tests drive
a fake bus.

## Files

| File | Responsibility |
| --- | --- |
| `backend.js` | NetworkManager D-Bus constants and method calls (`ActivateConnection`, `AddAndActivateConnection2`, `Update`, `Delete`, `RequestScan`, property sets) |
| `read.js` | `GetAll` snapshot of manager, devices, access points, active connections, IP configs and settings |
| `signals.js` | `PropertiesChanged`/device/AP/active/connection subscriptions mapped to targeted state updates |
| `security.js` · `types.js` · `address.js` | SSID bytes, WPA/WEP/WPA3/Enterprise/OWE labels, type/state/band maps, IP formatting |
| `status.js` · `model.js` | normalized status records, visible AP dedupe, signal glyph/tone, menu primitives |
| `menu.js` · `dialogs.js` | main menu, network/saved/wired/context views, connect/edit/details dialogs |
| `settings.js` | `a{sa{sv}}` profile builders/patchers and UUID generation |
| `actions.js` | action routing into the backend (connect, save, forget, autoconnect, rescan, airplane/Wi-Fi) |
| `index.js` | `create_net`: bus connect/reconnect, snapshot load, debounced refresh, activation timeout, menu/element/act |

## Behavior

- A snapshot reads the manager, device, wireless, AP, active-connection,
  settings and IP-config objects; updates arrive through D-Bus signals and are
  debounced into a status refresh. Access points are deduped by SSID (active
  then strongest) and sorted active/known/first.
- Connecting to a secured AP opens an inline secret dialog; saving uses
  `AddAndActivateConnection2` with `volatile` persist (or `disk` when saved)
  and falls back to `AddAndActivateConnection` on older NetworkManager.
  Activation is tracked and times out after 30 s, deactivating the stuck
  connection.
- Airplane mode is offered only when a usable WWAN modem exists, and only
  reports engaged when every present radio is off; toggling it updates
  `WirelessEnabled`/`WwanEnabled`. Wi-Fi controls and network lists appear only
  when a Wi-Fi device exists, so wired-only desktops stay clean.
- Wi-Fi, Wi-Fi profiles, wired connections and VPNs appear in separate
  sections; VPN profiles connect and disconnect through NetworkManager. Each
  network has a context menu (connect/disconnect/forget, autoconnect, edit,
  details).
- Signals update the element/menu live (including `NameOwnerChanged` for a
  NetworkManager restart) without waiting for the 30 s reconciliation timer;
  the bus client serializes concurrent reads so desktop-sized device/profile
  bursts cannot wedge replies.

## Bar element

ASCII/glyph element states: Wi-Fi connected (signal glyph, good/warn/bad by
strength), wired (`󰈀`), VPN (`󰦝`), no uplink (`󰖪`, warn), NetworkManager missing
(`󰖪`, dim). The tooltip names the active link, SSID/interface and IP.

## Actions

`net:airplane:on|off`, `wifi:on|off`, `wifi:rescan`,
`wifi:connect:<ssid>`, `wifi:activate:<uuid>`, `wifi:disconnect`,
`wifi:profile:<uuid>`, `wifi:forget:<uuid>`,
`wifi:autoconnect:<uuid>:on|off`, `wifi:edit:<uuid>`,
`wifi:save:<uuid>`/`:new` with dialog fields, `vpn:connect:<uuid>`,
`vpn:disconnect:<uuid>`, `net:expand:networks|saved`,
`net:context:<ssid>`, `nav:back`. Failures render a bad label row; unknown ids
are ignored.

## Tests

`tests/tray-net*.test.js` drives the provider over a fake NetworkManager bus:
snapshot reads, SSID/security/band decoding, signal updates, device/wired/VPN
states, dialogs and exact method calls. No daemon or command runs in
`jsrex test`.
