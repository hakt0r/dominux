# TRAY-SNI — modern tray items over D-Bus

Classic icons dock through XEmbed (`src/tray/dock.js`). Apps that link
`libappindicator`/`libayatana` never touch XEmbed: they publish an
`org.kde.StatusNotifierItem` object on the session bus and expect a
`org.kde.StatusNotifierWatcher` to find them. This module is that watcher, plus
the `com.canonical.dbusmenu` client that turns their menu into the tray kit's
model.

```
  app ──RegisterStatusNotifierItem──▶ watcher ──GetAll──▶ item properties
                                      │  ▲
                                      │  └──Activate / SecondaryActivate
                                      └────GetLayout / Event ──▶ menu client
```

Everything talks to the injected `bus` (`src/dbus`, contract in `DBUS.md`); no
socket, no clock, no service lookup lives here.

## Files

| File | Responsibility |
| --- | --- |
| `src/tray/sni/icon.js` | `IconPixmap` (`a(iiay)`, network-order ARGB32) → straight RGBA, at most 22 px |
| `src/tray/sni/menu.js` | `com.canonical.dbusmenu` layout → kit model, `Event` on selection |
| `src/tray/sni/item.js` | one item's properties and click/menu methods |
| `src/tray/sni/watcher.js` | owns the watcher name, registry of items, signals |
| `src/tray/sni/index.js` | re-exports |

## Watcher

```js
import { create_watcher } from '../tray/sni/index.js'

const watcher = create_watcher({ bus })
await watcher.start()           // requests org.kde.StatusNotifierWatcher
await watcher.pump()            // once per bar tick (delegates to bus.pump)
watcher.items()                 // plain records, see below
await watcher.menu_for(key)     // kit model or Error
await watcher.activate(key, x, y)
await watcher.secondary(key, x, y)
await watcher.select(key, action)
await watcher.stop()            // unsubscribes and releases the name
```

Served on `/StatusNotifierWatcher`:

| Member | Reply |
| --- | --- |
| `RegisterStatusNotifierItem(s)` | — (key announced) |
| `RegisterStatusNotifierHost(s)` | — |
| `RegisteredStatusNotifierItems` | `as` of `service:path` keys |
| `IsStatusNotifierHostRegistered` | `b` |
| `ProtocolVersion` | `i` = 0 |

`RegisterStatusNotifierItem` takes either a bus name (path
`/StatusNotifierItem`) or an object path, which is resolved against the
caller's unique name. A successful registration fetches
`org.freedesktop.DBus.Properties.GetAll` from `org.kde.StatusNotifierItem`,
falling back to `org.freedesktop.StatusNotifierItem`, then emits
`StatusNotifierItemRegistered(s)` with the key. `NewIcon`, `NewTitle`,
`NewStatus` and `NewToolTip` from that sender re-read the properties;
`NameOwnerChanged` with an empty new owner removes every item of the service
and emits `StatusNotifierItemUnregistered`.

The watcher assumes the bus API in `DBUS.md` plus inbound method calls:

```js
bus.on({ type: 'method_call', path, interface }, handler)   // handler: { sender, serial, member, body }
bus.send({ type: 'method_return', destination, replySerial, signature, body })
bus.send({ type: 'error', destination, replySerial, errorName, signature: 's', body: [reason] })
```

Item signals are subscribed per service (rule `{ sender }`) so the daemon
resolves well-known names; the tests drive the same rules directly.

## Item record

```js
{ id, key, title, status, icon, glyph }
```

| Field | Meaning |
| --- | --- |
| `key` | `service:path`, the unique handle used by every watcher method |
| `id` | the item's `Id` property, falling back to `key` |
| `title` | `Title`, falling back to `Id`, then the service |
| `status` | `Active` \| `Passive` \| `NeedsAttention` (unknown → `Passive`) |
| `icon` | `{ width, height, rgba }` straight RGBA or `null` |
| `glyph` | `󰐃` when there is no pixmap, otherwise `''` |

`status` is raw; tone mapping (`Active` → good, `NeedsAttention` → warn, …) is
the bar's decision. `IconName` is kept on the item but is never resolved: the
bar paints the decoded pixmap or the glyph.

## Icons

`IconPixmap` is an array of `[width, height, bytes]`, each pixel a
network-order ARGB32 word. `decode_pixmap` swaps to RGBA; `decode_icon` picks
the pixmap whose long side is closest to 22 px, then, when every candidate is
larger, box-filters the chosen one down to 22 px (premultiplied averaging, so
transparent pixels do not drag colours towards black). No valid pixmap → `null`.

## Menus

`menu_for(key)` returns the kit model from `provider.js`:

* root children keep their order; a `children-display: 'submenu'` child
  becomes a `section` titled with that node's label and its children become
  rows (one level deep — deeper submenus stay plain rows);
* `type: 'separator'` becomes a `label` row with an empty label;
* `toggle-type: 'radio'` → `radio`, any other `toggle-type` → `toggle`, with
  `toggle-state: 1` as `checked`;
* `enabled: false` → `disabled`; `visible: false` → dropped;
* `icon-name` → the row's `icon` glyph: a per-kind Nerd Font fallback
  (action `󰅂`, toggle `󰄬`, radio `󰄯`) because icon themes are not resolved;
* every clickable row's action is `menu:<itemId>`; `menu_for` may be used for
  both left and right click.

Opening a menu calls `AboutToShow(0)` once (it is skipped after the first
refusal), then `GetLayout(0, -1, [])`. Selection sends

```js
Event(itemId, 'clicked', { signature: 'i', value: 0 }, (now() >>> 0))
```

on the item's `Menu` path and resolves `true` or the bus `Error`. Unknown
actions and items are returned as `Error` values, never thrown.

## Wiring in the bar

1. `const watcher = create_watcher({ bus })`, `await watcher.start()` once,
   `await watcher.pump()` inside the tick (the same pump that services calls
   and signals).
2. Paint `watcher.items()` after the provider strip: `icon.rgba` when present,
   else `glyph` in the bar font, tinted by `status`.
3. Left click → `watcher.activate(key, x, y)` **or** `menu_for(key)` when the
   item sets `ItemIsMenu`; right click → `watcher.menu_for(key)` through the
   popup host; page actions come back as `menu:<id>` and go to
   `watcher.select(key, action)`.
4. The watcher is optional: with no bus, the bar keeps its providers and the
   XEmbed dock exactly as they are.
