# TRAY-SNI — modern tray items over D-Bus

Classic icons dock through XEmbed (`src/tray/dock.js`). Apps that link
`libappindicator`/`libayatana` publish an `org.kde.StatusNotifierItem` object
on the session bus and expect an `org.kde.StatusNotifierWatcher` to find them.
`src/tray/sni/` is that watcher, the item cache and the
`com.canonical.dbusmenu` client; the session worker is
`src/subsystems/sni/`.

```
  app ──RegisterStatusNotifierItem──▶ watcher ──GetAll──▶ item properties/icons
                                      │  ▲
                                      │  └──Activate / SecondaryActivate / Scroll
                                      └────GetLayout / Event ──▶ menu model
```

Everything talks to the injected `bus` (`src/dbus`, contract in `DBUS.md`); no
socket, clock or service lookup lives here. The worker owns the bus names and
the framed `$XDG_RUNTIME_DIR/dominux/sni/control` socket.

## Files

| File | Responsibility |
| --- | --- |
| `src/tray/sni/props.js` | property parsing, tooltip and signal merge |
| `src/tray/sni/icon.js` | `IconPixmap` (`a(iiay)`, network-order ARGB32) → straight RGBA, target-sized |
| `src/tray/sni/item.js` | one item: base/overlay/attention/tooltip icons, compose, menu and clicks |
| `src/tray/sni/menu.js` | dbusmenu client: recursive tree, icons, actions, revisions, layout updates |
| `src/tray/sni/menu-tree.js` | pure `(ia{sv}av)` tree → kit model conversion |
| `src/tray/sni/watcher.js` | watcher names, hosts, item registry, signals |
| `src/subsystems/sni/index.js` | `sni` catalog worker, control socket, bar state pushes |

## Watcher

`create_watcher({ bus, icon_resolver, icon_target, milli, icon_theme })` serves
both `org.kde.StatusNotifierWatcher` and the legacy
`org.freedesktop.StatusNotifierWatcher` on `/StatusNotifierWatcher`:

| Member | Reply |
| --- | --- |
| `RegisterStatusNotifierItem(s)` | — (item registered) |
| `RegisterStatusNotifierHost(s)` | — (host tracked; host signals emitted) |
| `RegisteredStatusNotifierItems` | `as` of `service:path` keys |
| `IsStatusNotifierHostRegistered` | `b` |
| `ProtocolVersion` | `i` = 0 |

`RegisterStatusNotifierItem` accepts a bus name (`/StatusNotifierItem`) or an
object path resolved against the caller's unique name. Registration fetches
`Properties.GetAll` from `org.kde.StatusNotifierItem`, falling back to
`org.freedesktop.StatusNotifierItem`, then emits
`StatusNotifierItemRegistered(s)`. Item signals (`NewIcon`, `NewTitle`,
`NewStatus`, `NewToolTip`, attention/overlay changes) re-read properties;
`NameOwnerChanged` cleanup removes vanished items and hosts and emits the
matching unregistered signals. Item ownership is resolved through
`GetNameOwner` and signal rules use the unique owner.

The worker adds item commands (`icon_activate`, `icon_secondary`, `menu_open`,
`menu_action`, `menu_about_to_show`, `summary`) and pushes state/icons over
the framed IPC (`src/tray/ipc/`); see [`TRAY.md`](./TRAY.md).

## Item record and icons

Item records carry `key` (`service:path`), `id`, `title`, `status`
(`Active`/`Passive`/`NeedsAttention`), base `icon`/`glyph`, `overlay`/`attention`
icons, tooltip (`title`, `description`, icon) and menu availability.

Icons resolve in order:

1. `IconPixmap` arrays (network-order ARGB32) → straight RGBA, scaled to the
   bar target (`target_size` from bar height and display `milli`);
2. `IconName`/`OverlayIconName`/`AttentionIconName`/tooltip names through the
   `src/icon/` theme resolver (`IconThemePath`, `IconThemePath` menu property,
   XDG theme inheritance, symbolic tinting, LRU cache);
3. base + attention + overlay composition (`src/icon/composite.js`);
4. a Nerd Font glyph fallback when no icon decodes.

## Menus

`menu_for(key)` returns the kit model. `menu-tree.js` converts the recursive
`(ia{sv}av)` layout: nested `children-display: submenu` nodes become kit
submenus, separators become empty label rows, radio/toggle states map to
`radio`/`toggle` with `checked`, disabled/dropped visibility are honoured,
`icon-data` and `icon-name` (theme-resolved to data URIs) feed row icons, and
shortcuts/mnemonics are preserved. Every clickable row encodes
`menu:<id>` / `menu:<id>:opened` / `menu:<id>:closed` actions.

Opening a menu calls `AboutToShow(0)` once (per-node `AboutToShow` and
`AboutToShowGroup` on demand), then `GetLayout`. It subscribes to
`LayoutUpdated` and `ItemsPropertiesUpdated`, caches up to eight revisions,
and sends `Event(id, 'clicked'|'opened'|'closed', ...)` back to the item's
`Menu` path. Unknown actions/items return `Error` values, never throw.

## Wiring in the bar

In a session the `sni` worker owns the watcher and bus names; the bar's service
backend consumes `sni/control` and paints items after the provider strip on
every panel (primary XEmbed dock only). Embedded fallback keeps the watcher in
the primary bar process. The watcher fails cleanly (`name-taken`) when another
owner already holds either watcher name, and an opt-in D-Bus activation file is
installed with `dominux subsystem install --activation`. See [`TRAY.md`](./TRAY.md)
for service mode, multi-output placement and tests.
