# TRAY-BT — the Bluetooth element

`src/tray/bt/` is the Bluetooth tray provider for the builtin dominux Bluetooth
stack. The stack's real control surface is its `org.bluez`-compatible D-Bus
object model on the system bus (`src/subsystems/bluetooth/`, `src/bt/service.js`),
which the provider drives directly through `src/dbus`; it never shells out to
BlueZ tools such as `bluetoothctl`. The tray registers a pairing agent and
degrades to a dim element when the builtin service or adapter is absent or
inactive, suggesting `dominux subsystem start bluetooth`.

| File | Job |
| --- | --- |
| `agent.js` | serves the Agent1 interface at `/org/dominux/bt/agent` (confirm/passkey/PIN prompts) |
| `backend.js` | `GetManagedObjects` seed, ObjectManager/PropertiesChanged updates, adapter/device calls |
| `bluez.js` | wire protocol interface/path constants and call helpers for the builtin stack |
| `device.js` | adapter/device normalization, type labels and battery tone |
| `error.js` | user-facing labels for D-Bus error names |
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
| service unavailable | `󰂲` | `dim` |
| powered off / no adapter | `󰂲` | `dim` |
| powered, no connected devices | `󰂯` | `warn` |
| connected devices | `󰂱` | `good` (badge = count) |

## Menu

Header shows the adapter alias and state (`scanning`, `off`, or `service
unavailable`). Adapter rows: power toggle, scan/stop (30 s discovery, disabled
while off), and a discoverable toggle whenever powered. Device rows show
active/connected devices, up to six discovered devices while scanning, and
idle paired devices folded behind a `Known devices (N)` row. A device context
view offers Pair/Connect/Disconnect as appropriate, trusted toggle, rename and
remove. Pairing prompts render as input/secret rows with `Pair`/`Confirm` and
cancel actions. The builtin stack is opt-in in the default session profile
(host BlueZ may own `org.bluez` until `dominux subsystem start bluetooth`).

Actions: `power:on|off`, `scan:start|stop`, `discoverable:on|off`,
`device:<addr>:connect|disconnect|pair|trust|remove|rename`, `bt:known`,
`bt:more:<addr>`, `bt:back`, `bt:pair-submit`, `bt:dialog-close`, `nav:back`.
Unknown ids are ignored; a failed action renders an error label row.

## Tests

`tests/tray-bt.test.js` and `tests/bt-tray-bridge.test.js` drive the provider
over a fake bus with the exact builtin stack object/interface shapes and a fake
pairing agent. No real daemon or radio is used in `jsrex test`.
