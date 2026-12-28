# TRAY — status elements, menus, SNI/notify services and icon docking

The bar's right side is the tray. Providers are drawings in the bar process;
StatusNotifierItem/notification state is owned by two session services when
service mode is active. One panel per RANDR output is supervised by the bar
process; the primary panel owns the XEmbed dock and popup host.

```
  … title …   [ net ][ bt ][ 87% ]   [ SNI icons ]   [ docked icons ]   HH:MM
              └─ providers (bar) ─┘   └─ sni/notify ─┘ └─ XEmbed primary ─┘
                                             │
                              $XDG_RUNTIME_DIR/dominux/{sni,notify}/control
```

## Providers and registry

* **Providers** (`src/tray/provider.js`) own one piece of system state and
  expose a bar element plus a menu model. Pure JS, no X11, no webview.
* **Registry** (`src/tray/registry.js`) orders them, refreshes them and
  dispatches menu actions.
* Built-in providers live under `src/tray/{audio,bt,net,energy,account}/`;
  the notification bell is `src/notify/provider.js`.

The provider contract is unchanged:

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

`element().tone` is one of `accent text dim violet good warn bad`. A provider
whose service is missing still renders a dim element and explains what is
missing. Degrade, never throw.

## Menu model and kit

`src/tray/kit.js` renders a menu model to one self-contained HTML document:
sections, action/radio/toggle/meter/label rows, `input`/`secret`/`select`
fields, nested submenus, shortcuts, icons/data URIs and a `__dismiss` action.
The page posts JSON messages (`action` with `fields`, `dismiss`, `scroll`,
`key`) back to the native host. All fields are HTML-escaped.

## Session services (`sni` and `notify`)

`src/subsystems/sni/` and `src/subsystems/notify/` are normal catalog workers
(`exec: { builtin: 'sni' | 'notify' }`, session scope, eager control sockets,
`dbus-name` readiness; their systemd units are `Type=simple` and the workers
also send `READY=1`/`STATUS` on `$NOTIFY_SOCKET`). They are listed in
`dominux subsystem list/status`:

* **`sni`** owns both `org.kde.StatusNotifierWatcher` and the legacy
  `org.freedesktop.StatusNotifierWatcher` on `/StatusNotifierWatcher`
  (`RegisterStatusNotifierItem`, `RegisterStatusNotifierHost`,
  `RegisteredStatusNotifierItems`, `IsStatusNotifierHostRegistered`,
  `ProtocolVersion`), resolves item owners through `GetNameOwner`,
  subscribes to all item signals, resolves icons through `src/icon/`
  (theme/Pixmap/overlay/attention/tooltip), and serves dbusmenu trees
  (recursive submenus, `AboutToShow`/`AboutToShowGroup`, `LayoutUpdated`,
  `ItemsPropertiesUpdated`, `Event` clicked/opened/closed).
* **`notify`** owns `org.freedesktop.Notifications` on
  `/org/freedesktop/Notifications`, the notification stack, toast/centre
  state, icon resolution (`app_icon`, `desktop-entry`, `image-data`,
  `image-path`), prompts and actions. It renders toasts/centre through the
  popup host.

Each service listens on a framed private control socket
(`$XDG_RUNTIME_DIR/dominux/sni/control` and `.../notify/control`, mode `0600`;
env overrides `DOMINUX_SNI_CONTROL` / `DOMINUX_NOTIFY_CONTROL`). The bar's
`service` backend (`src/tray/service-client.js`) connects to both, reconnects
with exponential backoff, bumps a generation on reconnect and drops stale
items/menus. The framed protocol (`src/tray/ipc/protocol.js`) is a 4-byte
length + JSON (`J`) or JSON-header + binary payload (`I`), max frame 1 MiB.
Icons travel as binary frames; menus/state/notify summaries as JSON.
Bus failure degrades a service cleanly and it retries.

Service mode is selected when a control path/runtime is configured
(`DOMINUX_RUNTIME_DIR`, `DOMINUX_TRAY_MODE=service`, `DOMINUX_TRAY_EMBEDDED=0`
or `bar.json{"tray_mode":"service"}`). Embedded compatibility
(`DOMINUX_TRAY_EMBEDDED=1` or `tray_mode: "embedded"`) keeps the watcher and
notifications inside the primary bar process. The bar's session services are
the default in a session; a standalone `dominux bar` with no runtime uses the
embedded path.

For an external session `dbus-daemon`, `dominux subsystem install --activation`
opt-in writes `$XDG_DATA_HOME/dbus-1/services/org.freedesktop.Notifications.service`
and `.../org.kde.StatusNotifierWatcher.service` (`Exec=… service exec notify|sni`,
`SystemdService=dominux-notify|sni.service`, `X-Dominux-Service=notify|sni`).
Default graph start stays eager and installs no bus activation file. A live
control socket (`already-running`) or an already-owned bus name (`name-taken`)
makes a duplicate start fail cleanly without stealing the running worker's
socket; both workers signal ready only after acquiring their names. Canonical
user units live in `systemd/dominux-{notify,sni}.{service,socket}`.

## Icon pipeline (`src/icon/`)

- Format sniffing and decoding: PNG (`src/icon/png.js` + own inflate), XPM
  (`xpm.js`), and SVG/JPEG/GIF/BMP through `libdominux-icon.so.1`
  (`src/icon/backend.js`, vendored `stb_image` + `nanosvg`) with a JS fallback.
- Theme resolution (`theme.js`): XDG icon dirs, `index.theme` `Inherits` chain,
  `hicolor` fallback, `IconThemePath`/menu theme path, directory size/scale
  ordering, symbolic tinting, LRU cache and per-path mtime reuse.
- Sizing/compositing (`scale.js`, `composite.js`): target from bar height and
  display scale, premultiplied downscale, base/attention/overlay composition.
- Notification icons (`src/notify/icons.js`) and menu icons resolve to RGBA
  and/or data URIs; the bar uploads RGBA icons into the shared GPU atlas.

## Popup host

Menus, toasts and the notification centre render through the offscreen
WebKitGTK popup in **`libdominux-popup.so.1`** (`native/popup/popup.c`), loaded
lazily by `src/backend/popup.js` (`dx_popup_*`); it is not linked into
`libdominux.so.1`. A host without GTK 3/WebKitGTK 4.1 skips that library and
menus/notifications keep working without a visible popup. `src/tray/popup.js`
owns the one-popup rule, `dx_popup_poll` messages and frame metadata;
`src/tray/frames.js` reads the snapshot through the popup library adapter
(`src/backend/popup.js`) and presents it via
the bar's GPU presenter (`src/x11p/frames.js`). Accepted frames must match the
requested geometry. The popup is per-output (anchored to the clicked panel's
output rect), override-redirect and closes on Escape, focus loss or an outside
click.

## Docking (XEmbed)

`src/tray/dock.js` plus `xembed*.js` own `_NET_SYSTEM_TRAY_S<screen>`, the
`MANAGER` broadcast and `_NET_SYSTEM_TRAY_OPCODE` docking. It reads
`_XEMBED_INFO`, sends `EMBEDDED_NOTIFY`, activation and focus messages, handles
`REQUEST_FOCUS`/`FOCUS_IN`/`FOCUS_OUT`/`FOCUS_NEXT`/`FOCUS_PREV`, grabs
accelerators, accepts message/balloon data, reflows survivors, honours overflow
modes (`reject`/`hide`/`shrink`), and on `SelectionClear` returns icons to the
root window and destroys the dock. The visual comes from `DOMINUX_TRAY_VISUAL`
or the setup's depth-32 TrueColor visual when available. Only the primary panel
owns the dock; secondary panels use `--no-dock --secondary --applets`.

## Verification matrix

`src/tray/verification-matrix.js` is the real-app checklist: appindicator/Qt/
Electron icons at 1x/1.5x/2x, Nextcloud/Dropbox/Steam dynamic menus,
GtkStatusIcon/Wine/Java-Swing XEmbed, and multi-output/bar-restart with service
workers. Print it with `jsrex run src/tray/verify-matrix.js [--json]`; the
automated fixture checks live in `tests/tray-matrix.test.js` and
`tests/tray-activation.test.js`.

## Rules

* No provider reads `/proc` synchronously in `element()`.
* No menu model contains HTML; the kit escapes every field.
* Actions are idempotent enough to survive a double click.
* Every provider has tests that drive it through a fake backend: no `nmcli`,
  `bluetoothctl` or `upower` in `jsrex test`.
