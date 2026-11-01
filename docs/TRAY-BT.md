# TRAY-BT — the Bluetooth element

`src/tray/bt/` is the Bluetooth tray provider. It reads BlueZ only through
non-interactive `bluetoothctl` invocations (argv arrays, never a shell) and
degrades to a dim element when the tool or the adapter is absent.

| File | Job |
| --- | --- |
| `parse.js` | `bluetoothctl` text → `{ controller, devices, info }` records |
| `commands.js` | exact argv builders, `system_runner` (via `rt:process`) and `safe_run` |
| `state.js` | `read_state`, `action_argv`, `apply` |
| `index.js` | `create_bt` and the element/menu rendering |

## API

```js
import { create_bt } from './bt/index.js'
const bt = create_bt({ runner = system_runner, interval = 8000 })
```

`runner(argv)` returns `{ code, stdout, stderr }`; a spawn failure is
`code: 127`. Tests inject a fake runner, so no real `bluetoothctl` runs.

## Bar element

| State | Text | Tone |
| --- | --- | --- |
| device connected | `bt <count>` | `good` |
| powered, idle | `bt on` | `warn` |
| powered off | `bt off` | `dim` |
| missing tool / adapter | `bt --` | `dim` |

## Menu

Header carries the adapter alias and address. A toggle maps to
`power:on` / `power:off`; `Connected` rows disconnect and show class, battery
and a battery meter (warn below 20%); `Paired` rows connect; `Scan for devices`
runs `bluetoothctl --timeout 10 scan on` and the following state read shows the
new devices. A failed action leaves a `kind: 'label'` row with tone `bad`.

## Actions

| Id | Command |
| --- | --- |
| `power:on` / `power:off` | `bluetoothctl power on\|off` |
| `device:<addr>:connect` | `bluetoothctl connect <addr>` |
| `device:<addr>:disconnect` | `bluetoothctl disconnect <addr>` |
| `device:<addr>:pair` | `bluetoothctl pair <addr>` |
| `scan:start` | `bluetoothctl --timeout 10 scan on` |

Every action re-reads state afterwards. Unknown ids are ignored.
