# TRAY — status elements, menus and icon docking

The bar's right side is the tray. It has three layers:

```
  … title …            [ net ][ bt ][ 87% ]   [ docked icons ]   HH:MM
                       └─ providers ─────────┘  └─ XEmbed ─┘
```

* **Providers** (`src/tray/provider.js`) own one piece of system state and
  expose a bar element plus a menu model. Pure JS, no X11, no webview.
* **Registry** (`src/tray/registry.js`) orders them, refreshes them and
  dispatches menu actions.
* **Kit** (`src/tray/kit.js`) renders a menu model to one self-contained HTML
  document. The **popup host** (`src/tray/popup.js`) loads that document in a
  WebKitGTK popup pinned to the clicked element.
* **Dock** (`src/tray/dock.js`) owns the X11 system-tray selection so classic
  XEmbed icons can reparent into the bar.

## Provider contract

```js
import { create_provider, item, section, menu } from '../tray/provider.js'

export const create_energy = ({ read = platform_read } = {}) => {
  let state = { text: 'bat', tone: 'text', title: 'Energy' }

  return create_provider({
    id: 'energy',
    title: 'Energy',
    icon: '󰁹',
    interval: 5000,
    async update() { state = summarize(await read()) },
    element: () => state,
    menu: () => menu({ title: 'Energy', subtitle: state.title, sections: [...] }),
    async act(action) { await apply(action) },
  })
}
```

| Member | Meaning |
| --- | --- |
| `id` | `^[a-z][a-z0-9-]*$`, unique, used in actions and config |
| `title` | human name for diagnostics |
| `icon` | Nerd Font glyph for the menu header (never drawn in the bar) |
| `interval` | minimum ms between refreshes; the bar calls `refresh()` every tick |
| `update({ now })` | re-read system state; must never throw for absent services |
| `element()` | `{ text, tone, title }`; `text` is ASCII-ish for the bar font |
| `menu()` | a frozen menu model (below) |
| `act(action)` | apply one action id; reject unknown ids with `false` |

`element().tone` is one of `accent text dim violet good warn bad`.

A provider whose service is missing must **still render**: show a dim
"offline" element and a menu that explains what is missing. Degrade, never
throw.

## Menu model

```js
menu({
  title: 'Network',
  subtitle: 'Wi-Fi · Home',
  icon: '󰖩',
  footer: 'nmcli',
  width: 320,
  sections: [
    section('Wi-Fi', [
      item({ kind: 'radio', action: 'wifi:home', label: 'Home', detail: 'WPA3 · 5 GHz', trailing: '72%', checked: true }),
      item({ kind: 'toggle', action: 'wifi:off', label: 'Wi-Fi', checked: true }),
      item({ kind: 'meter', label: 'Signal', value: 0.72, tone: 'good' }),
    ]),
  ],
})
```

Item fields: `kind` (`action|radio|toggle|meter|label`), `action`, `label`,
`detail`, `icon`, `trailing`, `tone`, `checked`, `value`, `disabled`.
Actions are opaque strings owned by the provider; the reserved id
`__dismiss` closes the menu and is sent by the host itself.

## Popup host

`popup.js` exports:

```js
export const open_popup = async ({ document, x, y, width, height, on_message }) => handle
```

`handle` owns WebKit lifetimes: `set_document(html)` for live updates,
`close()`. Page messages arrive as JSON strings: `{type:'action',action}`,
`{type:'dismiss'}`, `{type:'size',width,height}`; `on_message` receives the
parsed object. The popup is override-redirect, above everything, and closes on
Escape, focus loss and outside clicks.

The native side is `libdominux.so` (`native/dominux_shim.c`), reached through
`rt:ffi` like every other backend call.

## Docking

`dock.js` exports `create_dock({ channel, width, height, y })` and owns:

* the `_NET_SYSTEM_TRAY_S<screen>` selection (announced with a `MANAGER`
  ClientMessage to the root window),
* `_NET_SYSTEM_TRAY_OPCODE` docking (0), `BEGIN_MESSAGE` (1) and
  `CANCEL_MESSAGE` (2),
* reparenting each icon into the dock window, keeping the icon list ordered and
  publishing it as `{ x, width }` slots for hit-testing,
* `_NET_SYSTEM_TRAY_ORIENTATION`, `_XEMBED_INFO` and `_NET_SYSTEM_TRAY_VISUAL`.

Icons are real X windows: the server composites them over the bar's
`PutImage` frame, so the bar must never paint into the dock rectangle.

## Rules

* No provider reads `/proc` synchronously in `element()`.
* No menu model contains HTML; the kit escapes every field.
* Actions must be idempotent enough to survive a double click.
* Every provider has tests that drive it through a fake backend: no nmcli,
  bluetoothctl or upower in `jsrex test`.
