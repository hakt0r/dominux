# TRAY-BT — the Bluetooth element

`src/tray/bt/` is the Bluetooth tray provider. It talks to the BlueZ-compatible
D-Bus service (`org.bluez`) over the system bus (`src/dbus`), registers a
pairing agent, and degrades to a dim element when the bus or adapter is absent.
It never shells out to `bluetoothctl`.

| File | Job |
| --- | --- |
| `agent.js` | serves `org.bluez.Agent1` at `/org/dominux/bt/agent` (confirm/passkey/PIN prompts) |
| `backend.js` | `GetManagedObjects` seed, ObjectManager/PropertiesChanged updates, adapter/device calls |
| `bluez.js` | interface/path constants and call helpers |
| `device.js` | adapter/device normalization, type labels and battery tone |
| `pairing.js` | one pairing job per address: power, pair, trust, connect, retry/deadline |
| `menu.js` | element and menu model rendering |
| `index.js` | `create_bt`: bus connection, reconnect backoff, actions and dialog state |

## API

```js
import { create_bt } from './bt/index.js'

const bt = create_bt({ connect, bus, now, interval = 1000 })
```

Injection seams are the bus connection (`connect`/`bus`), clock and tick
interval. A missing bus or a `GetManagedObjects` failure leaves the provider
quiet and retries every 5 s.

## Bar element

| State | Glyph | Tone |
| --- | --- | --- |
| BlueZ unavailable | `󰂲` | `dim` |
| powered off / no adapter | `󰂲` | `dim` |
| powered, no connected devices | `󰂯` | `warn` |
| connected devices | `󰂱` | `good` (badge = count) |

## Menu

Header shows the adapter alias and state. Adapter rows: power toggle, scan/stop
(30 s discovery), and discoverable toggle when discoverable. Device rows show
active/connected devices, up to six discovered devices while scanning, and
idle paired devices folded behind a `Known devices (N)` row. A device context
view offers connect/disconnect, trusted toggle, rename and remove. Pairing
prompts render as input/secret rows with `Pair`/`Confirm` and cancel actions.

Actions: `power:on|off`, `scan:start|stop`, `discoverable:on|off`,
`device:<addr>:connect|disconnect|pair|trust|remove|rename`, `bt:known`,
`bt:more:<addr>`, `bt:back`, `bt:pair-submit`, `bt:dialog-close`, `nav:back`.
Unknown ids are ignored; a failed action renders an error label row.

## Tests

`tests/tray-bt.test.js` drives the provider over a fake system bus with the
exact BlueZ object/interface shapes and a fake pairing agent. No real daemon or
radio is used in `jsrex test`.
