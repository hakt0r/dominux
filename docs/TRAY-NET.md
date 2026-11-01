# TRAY-NET — the network element

`src/tray/net/` is the network provider for the tray. It owns the `net` element
and its menu; it never touches X11 or the webview.

```js
import { create_net } from './net/index.js'

const net = create_net({ runner, interval: 6000 })
```

`runner(argv)` takes an argv array and resolves to `{ code, stdout, stderr }`.
The default is `system_runner` (`commands.js`), which runs `nmcli` through
`rt:process`'s `Command` and turns a spawn failure into `{ code: null }`.
Pass a fake runner in tests.

## Files

| File | Responsibility |
| --- | --- |
| `parse.js` | terse `nmcli -t` records (`devices`, `wifi`, `IP4.ADDRESS`) |
| `status.js` | the normalized status record, bar element and tones |
| `commands.js` | argv builders and the real `system_runner` |
| `index.js` | `create_net`, reads, actions and menu construction |

## Backend

NetworkManager via `nmcli -t`. One device read per refresh; the Wi-Fi list is
read only when a Wi-Fi device exists, and the IPv4 address only when a device is
connected. A read in flight is never joined by a second one — the provider
returns the pending promise instead of polling again.

Terse output separates fields with `:` and escapes a literal colon inside a
value as `\:`; `split_terse` unescapes while scanning, so an SSID such as
`Home:Net` survives intact.

If `nmcli` exits non-zero (or is absent) the provider still renders: the element
is a dim `net --` and the menu says NetworkManager is not running. An available
backend with no uplink is a warn `net --`.

## Element

ASCII only, because the bar uses a bitmap font.

| State | Text | Tone |
| --- | --- | --- |
| Wi-Fi connected | `wifi <signal>` | good |
| Wired connected | `eth` | good |
| No uplink | `net --` | warn |
| NM missing | `net --` | dim |

## Actions

| Action | Command |
| --- | --- |
| `radio:on` / `radio:off` | `nmcli radio wifi on\|off` |
| `wifi:<ssid>` | `nmcli device wifi connect <ssid>` |
| `rescan` | `nmcli device wifi rescan` |
| `device:<iface>:up` | `nmcli device connect <iface>` |
| `device:<iface>:down` | `nmcli device disconnect <iface>` |
| `disconnect` | `nmcli device disconnect <active iface>` |

A secured network never launches `nmcli` from `wifi:<ssid>`: without a key it
would block on an interactive prompt, so the menu reports `password required
for <ssid>` instead. Every action re-reads status and any command failure
becomes a `kind: 'label'`, `tone: 'bad'` row rather than a throw.

## Tests

`tests/tray-net.test.js` drives the provider through a fake runner: escaped
colons, wired, missing NM, no uplink, malformed lines, the element, the menu
shape, exact action argv and error rows. No real `nmcli` is executed.
