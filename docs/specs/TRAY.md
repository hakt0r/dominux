# TRAY — complete system tray, SNI, dbusmenu, XEmbed and icons

- Status: proposed
- Date: 2026-12-27
- Consumes: [`../adr/ADR-0001-subsystem-isolation.md`](../adr/ADR-0001-subsystem-isolation.md),
  [`../adr/ADR-0002-vendoring-and-bundling.md`](../adr/ADR-0002-vendoring-and-bundling.md),
  [`../adr/ADR-0003-native-abi-layering.md`](../adr/ADR-0003-native-abi-layering.md),
  [`./SUBSYSTEMS.md`](./SUBSYSTEMS.md), [`./VENDORING.md`](./VENDORING.md)
- Binds: `src/tray/*`, `src/notify/*`, `src/bar/*`, `src/subsystems/{sni,notify}/*`,
  `tools/service/catalog/{sni,notify}.js`, `tools/session/*`, `native/{icon,popup}/`,
  `native/vendor/{stb_image,nanosvg}/`, `native/libs.manifest`, `native/budget.json`,
  `src/icon/*`, `src/backend/popup.js`, `jsrex:js/rt/x11/wire.js`,
  `jsrex:js/rt/x11/server/{state,core/windows}.js`, `scripts/standalone.js`
- Consumed by: `MULTISEAT-MESH` (tray/notify name ownership across seats)

This spec is the implementation plan for the system tray, the two tray D-Bus
services (`notify`, `sni`), the XEmbed dock that stays in the bar, and the icon
decoding pipeline. It follows `ADR-0001` (catalog services, one process per
service, XEmbed dock stays in the bar), `ADR-0002`/`VENDORING` (vendored
`stb_image` + `nanosvg`, JS icon-theme lookup, `libdominux-popup.so.1` split) and
`ADR-0003` (one feature `.so`, one JS adapter, flat `dx<feat>_*` ABI).

---

## 1. Current state and gap matrix

### 1.1 What exists

| Area | Files | Current contract |
| --- | --- | --- |
| Status strip | `src/bar/panel.js`, `src/bar/main.js`, `src/bar/index.js`, `src/bar/paint.js`, `src/bar/gpu.js`, `src/bar/shader.js` | One panel per RANDR output (`src/bar/supervise.js`). The `primary` panel hosts the XEmbed dock, `org.kde.StatusNotifierWatcher` and `org.freedesktop.Notifications` (`src/bar/panel.js:192-198`). Providers render as Nerd-font glyphs; SNI icons render in a GPU storage buffer; XEmbed icons are real X windows. |
| Providers | `src/tray/{audio,bt,net,energy,account}/*`, `src/tray/provider.js`, `src/tray/registry.js` | Pure in-process providers (`audio` via `src/tray/audio/backend.js` PipeWire `dxpw_*`; `bt`/`net`/`energy`/`account` via system D-Bus). Not SNI. |
| XEmbed dock | `src/tray/dock.js` | Selection `_NET_SYSTEM_TRAY_S<screen>`, `MANAGER` broadcast, opcode 0/1/2, reparent+configure+map, `_NET_SYSTEM_TRAY_ORIENTATION`, `_NET_SYSTEM_TRAY_VISUAL` (root 24-bit visual). No `_XEMBED` messages. |
| SNI watcher | `src/tray/sni/watcher.js` | Owns only `org.kde.StatusNotifierWatcher`; `RegisterStatusNotifierItem`, `RegisterStatusNotifierHost`, `RegisteredStatusNotifierItems`, `IsStatusNotifierHostRegistered`, `ProtocolVersion`; signals item add/remove; self-adds its unique name as host (`:158`). |
| SNI item | `src/tray/sni/item.js` | Reads `Id`, `Title`, `Status`, `IconName`, `IconPixmap`, `Menu`, `ToolTip`, `ItemIsMenu`; `Activate`/`SecondaryActivate`; dbusmenu open. |
| Icon decode | `src/tray/sni/icon.js` | `IconPixmap` network-order ARGB32 → straight RGBA, fixed target 22 px (`:6`), premultiplied box-filter downscale (`:44-92`). |
| dbusmenu | `src/tray/sni/menu.js` | `AboutToShow(0)` once, `GetLayout(0,-1,[])`, one-level submenu→section mapping, `Event(id,'clicked',…,u32)`. |
| Menu popup | `src/tray/kit.js`, `src/tray/host.js`, `src/tray/popup.js`, `src/tray/frames.js`, `native/dominux_shim.c` (`dx_popup_*`) | HTML document rendered offscreen by WebKitGTK in a GTK thread inside the base shim, snapshot blitted via X11. Native already emits `{type:'key',…}` (`native/dominux_shim.c:1883-1911`). Base shim links GTK/WebKit on this host (`native/Makefile:26-44`). |
| Notifications | `src/notify/{service,model,kit,centre,menu,provider}.js` | `org.freedesktop.Notifications` with toast/centre; capability list claims `icon-static` (`src/notify/service.js:16`) but no icon is rendered. |
| D-Bus | `src/dbus/*` | Session/system bus client; no built-in broker yet (`DBUS-SERVER`). Session starts external `dbus-daemon` today. |

### 1.2 Concrete defects to fix (found now, independent of features)

| # | Defect | Evidence |
| --- | --- | --- |
| 1 | SNI click coordinates: `x` is bar-local, only `y` gets the surface offset; `Activate`/`SecondaryActivate` expect root-screen coordinates. | `src/bar/panel.js:224-236` |
| 2 | Wheel buttons 4/5 on an SNI icon fall through to `watcher.activate()` instead of `Scroll(delta, orientation)`. | `src/bar/panel.js:234-235` |
| 3 | `ItemIsMenu` is parsed (`src/tray/sni/item.js:48`) but dropped from the item record (`:65-73`); left click always calls `Activate`. | `src/tray/sni/item.js:48,65-73`; `src/bar/panel.js:224-236` |
| 4 | SNI menu cache is deleted *before* dispatch and the host then re-renders from the deleted cache, so every SNI menu action closes the popup and toggles never refresh. | `src/bar/panel.js:92-99`; `src/tray/host.js:167-172` |
| 5 | Only `primary` panel owns roles (`primary = output.primary`); `--output`, `--width`, `--no-supervise` can select a non-primary output and leave the session with **no** dock/watcher/notifications. Non-primary panels also never render SNI icons. | `src/bar/main.js:62-80`; `src/bar/panel.js:192-198,311` |
| 6 | `host.js` hard-codes `POPUP_WIDTH = 340` ignoring `menu.width`; `clamp_x` always right-aligns to the output right edge and ignores the clicked anchor and the output's left origin (negative/multi-output coordinates). | `src/tray/host.js:12,45-73`; `src/tray/provider.js:77` |
| 7 | Native popup already sends `{type:'key', keyval, state, text}` but `host.dispatch` handles only `action|dismiss|size`; the offscreen page never receives keyboard events. | `native/dominux_shim.c:1883-1911`; `src/tray/host.js:189-200` |
| 8 | Watcher signal listeners rely on `bus.js` `sender_matches`, which returns true for any non-unique (well-known) sender; every item's handler fires on every matching signal and refreshes all items. | `jsrex:js/rt/dbus/bus.js:69-73`; `src/tray/sni/watcher.js:66-74` |
| 9 | Watcher watches only 4 of 7 item signals; no `NewAttentionIcon`, `NewOverlayIcon`, `NewMenu`; no host signals; only `org.kde.StatusNotifierWatcher` is owned (no legacy name). | `src/tray/sni/watcher.js:11,47-48,150-161` |
| 10 | `IconName`/`IconThemePath` are never resolved; no PNG/SVG/XPM/JPEG decoder exists in `src/` or `native/`; fixed 22 px target ignores bar height and HiDPI. | `src/tray/sni/icon.js:6,94-97`; `src/tray/sni/item.js:44-45`; `src/bar/paint.js:96` |
| 11 | dbusmenu converter is one level deep; `AboutToShow` is called once for root only; no `LayoutUpdated`/`ItemsPropertiesUpdated`, no `opened`/`closed` events, no menu icons/shortcuts/dispositions/mnemonics. | `src/tray/sni/menu.js:48-124` |
| 12 | XEmbed manager writes `_XEMBED_INFO` on the icon instead of reading it, sends no `_XEMBED` messages, advertises the 24-bit root visual (`_NET_SYSTEM_TRAY_VISUAL`), does not reconfigure survivors after undock, has no overflow, no `SelectionClear` handling, and treats every `UnmapNotify` as removal. | `src/tray/dock.js:55-58,123-128,189-194`; `src/bar/panel.js:134` |
| 13 | Notification `app_icon`, `image-data`/`image_data`, `image-path`/`image_path`, `desktop-entry` are ignored; `icon-static` is claimed without rendering. | `src/notify/model.js:106-135,163`; `src/notify/menu.js:55-58`; `src/notify/service.js:16` |
| 14 | Bar layout has no SNI icon overflow protection; `sni_x = max(pad, cursor - icon_width)` lets slots overlap providers/dock; hit-test checks SNI before providers. | `src/bar/paint.js:95-111`; `src/bar/index.js:106-123` |
| 15 | Icon GPU upload re-packs every frame when positions change (`same_icon` includes x/y), `ICON_CAPACITY=32`, `IMAGE_CAPACITY=262144` pixels; layout moves re-upload pixels. | `src/bar/gpu.js:26-28,254-271` |
| 16 | Popup is compiled into the base shim with GTK/WebKit link-time dependencies; a host without WebKitGTK cannot `dlopen` `libdominux.so.1`, breaking X11 startup. | `native/Makefile:26-44`; `native/dominux_shim.c:32-34` |
| 17 | XSETTINGS does not publish `Net/IconThemeName`, so the tray cannot follow the session icon theme. | `src/server/xsettings.js`; `docs/XSETTINGS.md` settable list |
| 18 | Setup parsing only keeps root visual/depth; the depth-32 visual the server advertises (`0x23`) is not discoverable by the bar, and `create_window` always passes visual 0. | `jsrex:js/rt/x11/wire.js:119-144`; `jsrex:js/rt/x11/server/state.js:48-52` |

### 1.3 Gap matrix by real-world app class

| App class / examples | Transport | What works | Exact gap after this spec's fixes |
| --- | --- | --- | --- |
| GTK2/GTK3 `GtkStatusIcon` (old nm-applet, blueman, redshift, caffeine, gtk2 apps) | XEmbed | Docks and maps. | M3: `_XEMBED` handshake (`EMBEDDED_NOTIFY`, `WINDOW_ACTIVATE`, `FOCUS_IN/OUT`, `REQUEST_FOCUS`), read/monitor `_XEMBED_INFO`, depth-32 tray visual, reflow, SelectionClear, tolerance for reparent/unmap quirks. |
| GTK4 apps via libappindicator/libayatana-appindicator | SNI + dbusmenu | Item registers; fallback glyph; flat menu. | M1: `IconName` + `IconThemePath` theme resolution and decoders; attention/overlay; M2: complete dbusmenu; M4: sni worker owns watcher/state. |
| Qt5/Qt6 `QSystemTrayIcon` (KeePassXC, Nextcloud, syncthingtray, Steam?) | SNI + dbusmenu (XEmbed fallback) | `IconPixmap`, `Activate`, `SecondaryActivate`, flat menu. | M1: target size/HiDPI, Qt pixmap endianness/alpha fixture; M2: recursive submenus, menu icons, `AboutToShow` per node, dynamic revisions, toggle refresh, `ItemIsMenu`; M3: XEmbed fallback handshake. |
| Electron/Chromium (Discord, Telegram, Slack, VSCode) | SNI + dbusmenu, `IconPixmap` | Raster icons; flat menu. | M1: attention/overlay + `New*` signals; M2: recursion, shortcuts, dispositions, live update, wheel → `Scroll`; M4: state over IPC to every bar; menu anchored to icon/output. |
| KDE StatusNotifierItem / `KStatusNotifierItem` | Full SNI + dbusmenu | Subset properties. | M1: full property set (`Category`, `WindowId`, `IconThemePath`, overlay/attention/movie, full `ToolTip` + in-bar hover), `ContextMenu`, `Scroll`; M2: full `DBusMenuExporter` surface + revision/signals; M4: multi-bar state. |
| Wine systray | XEmbed | Docks. | M3: EMBEDDED_NOTIFY + focus/window-activate; ignore reparent-induced unmap; early dock and repeated dock/undock. |
| Java/Swing `XTrayIconPeer` | XEmbed | May dock. | M3: EMBEDDED_NOTIFY, `_XEMBED_INFO` version/flags honored on read, `REQUEST_FOCUS`/focus modelines, `WINDOW_ACTIVATE`. |
| Dynamic menu apps (Nextcloud, Dropbox, Steam, Syncthing) | SNI/dbusmenu or XEmbed | One-level static menus. | M2: recursive submenus, `AboutToShow` per node/group, `LayoutUpdated`/`ItemsPropertiesUpdated`, `clicked/opened/closed`, revisions, toggle refresh, menu icons; M3 for XEmbed half. |
| Status-area providers (audio/bt/net/energy/account) | In-process providers | Glyph strip/menus. | Remain in the bar this round; their backends come from `AUDIO-SERVER`/`BLUETOOTH`/host system bus (see §3.7); notification bell moves to the `notify` service summary (M4). |

---

## 2. Spec completeness requirements

### 2.1 StatusNotifierWatcher / StatusNotifierItem / StatusNotifierHost

#### Watcher

The `sni` service owns both watcher names on `/StatusNotifierWatcher`:
`org.kde.StatusNotifierWatcher` **and** legacy `org.freedesktop.StatusNotifierWatcher`.
Interface `org.kde.StatusNotifierWatcher`:

| Member | Contract |
| --- | --- |
| `RegisterStatusNotifierItem(s)` | `s` is a bus name (`/StatusNotifierItem` path assumed) or an object path; for a path the service is the caller's unique name. Duplicate registration refreshes and emits no second registered signal. Empty address or missing sender → `org.freedesktop.DBus.Error.InvalidArgs`. |
| `RegisterStatusNotifierHost(s)` | Add host (well-known or unique service). Resolve its unique owner with `GetNameOwner`; emit `StatusNotifierHostRegistered()` and `PropertiesChanged`. |
| `RegisteredStatusNotifierItems` | `as`: `<service>` for items at `/StatusNotifierItem`, `<service><path>` otherwise (match reference watchers; internal key stays `service:path`). |
| `IsStatusNotifierHostRegistered` | `b`: true while the service itself hosts state (see below) or an external host is registered with a live owner. |
| `ProtocolVersion` | `i` = 0. |
| Signals | `StatusNotifierItemRegistered(s)`, `StatusNotifierItemUnregistered(s)`, `StatusNotifierHostRegistered()`, `StatusNotifierHostUnregistered()`; `PropertiesChanged` for the three properties. |

Host policy: the `sni` service registers **itself** (its session-bus unique name)
as the StatusNotifierHost before readiness, because it owns the item state even when
no bar is connected (items register before the bar starts; bar restarts must
not lose them). External hosts that call `RegisterStatusNotifierHost` are
tracked as well. `NameOwnerChanged` removes foreign hosts and all items of a
vanished service (by well-known or unique owner); item signal subscriptions must
be filtered by the real unique owner (`GetNameOwner`/`NameOwnerChanged` cache), not
by the broad local match in `src/dbus/bus.js:69-73`. Item properties are fetched
with `org.freedesktop.DBus.Properties.GetAll` trying
`org.kde.StatusNotifierItem` then `org.freedesktop.StatusNotifierItem`; a failed
refresh keeps the last state (errors are values).

#### Item properties

All of the following are parsed and carried into the service state record:

| Property | Type | Use |
| --- | --- | --- |
| `Category` | `s` | Ordering/grouping (`ApplicationStatus`, `Communications`, `SystemServices`, `Hardware`). |
| `Id` | `s` | Stable identity/fallback title. |
| `Title` | `s` | Accessible name/tooltip fallback. |
| `Status` | `s` | `Active`/`Passive`/`NeedsAttention` (unknown → `Passive`); tone mapping. |
| `WindowId` | `i` | Correlation/diagnostics; optional raise on activation. |
| `IconName` | `s` | Absolute path or theme name, including `-symbolic`. |
| `IconThemePath` | `s` | Extra search directory (possibly colon-separated), checked before XDG dirs. |
| `IconPixmap` | `a(iiay)` | Network-order ARGB32; multiple sizes; decode at requested target. |
| `OverlayIconName`/`OverlayIconPixmap` | `s` / `a(iiay)` | Badge overlay (composited over base icon). |
| `AttentionIconName`/`AttentionIconPixmap` | `s` / `a(iiay)` | Shown on `NeedsAttention`. |
| `AttentionMovieName` | `s` | Optional; degrade to attention icon or base icon when unsupported. |
| `ToolTip` | `(sa(iiay)ss)` | Icon name, icon pixmaps, title, description; parsed completely and shown on bar hover. |
| `ItemIsMenu` | `b` | Included in bar record; left click opens the menu when true (else `Activate`). |
| `Menu` | `o` | dbusmenu path; empty/`/` means no menu. |
| `XAyatanaLabel`, `XAyatanaOrderingIndex` | `s`, `u` | Optional legacy extensions; label text and ordering hint. |

#### Methods and signals

- Methods: `Activate(i x, i y)`, `SecondaryActivate(i x, i y)`,
  `ContextMenu(i x, i y)`, `Scroll(i delta, s orientation)` where orientation is
  `horizontal`/`vertical`. Coordinates are root-screen coordinates supplied by
  the bar. `ContextMenu` is called when there is no `Menu` path or on right/left
  click per `ItemIsMenu`; `Scroll` is called for wheel buttons.
- Signals: `NewTitle`, `NewIcon`, `NewAttentionIcon`, `NewOverlayIcon`,
  `NewToolTip`, `NewStatus`, `NewMenu` (and `NewIconThemePath` if emitted).
  Each refreshes the relevant properties; `NewIcon`/`NewAttentionIcon`/
  `NewOverlayIcon` invalidate only the affected icon, not the whole record.
- Record merge: refresh `GetAll` results merge into state; an omitted/empty
  `IconPixmap` must not erase an icon currently resolved from `IconName`, and a
  failed refresh keeps the previous record.

#### IconPixmap format and size selection

`a(iiay)` = width, height, network-byte-order ARGB32 (`A,R,G,B` bytes); decoder
is shared with dbusmenu `icon-data`. Validate `width>0 && height>0 && len >=
w*h*4`; enforce caps (max source side 512, max 1M pixels). Choose the candidate
whose long side is closest to the target physical icon size, downscale with the
premultiplied box filter (`src/tray/sni/icon.js` logic moving to
`src/icon/scale.js`), never upscale in JS. Verify real Qt/Chromium fixtures for
native-endian or premultiplied data; if a toolkit deviates, add a documented
heuristic rather than changing the spec decoder.

#### Icon theme resolution (JS, rung b)

`src/icon/theme.js` (injectable FS for tests):

- Search order: item `IconThemePath` entries → `$HOME/.icons` →
  `$XDG_DATA_HOME/icons` → each `$XDG_DATA_DIRS/icons` (default
  `/usr/local/share:/usr/share`) → `/usr/share/pixmaps`.
- Theme name from XSETTINGS `Net/IconThemeName` (add to `src/server/xsettings.js`;
  fallback value in the payload, e.g. `hicolor`), then `Inherits` chain, then
  `hicolor`; `icon_name` may be an absolute path (load directly).
- Parse `index.theme` INI (`[Icon Theme]`: `Name`, `Inherits`, `Directories`,
  `ScaledDirectories`, `Hidden`; per directory: `Size`, `Scale`, `Type`
  (`Fixed|Scalable|Threshold`), `MinSize`, `MaxSize`, `Threshold`). Score
  directories for target physical size and display scale; prefer `Scalable`
  SVG for scalable dirs; try `.svg`, `.png`, `.xpm` per candidate.
- Symbolic: if name ends in `-symbolic` or only a `-symbolic` file exists, load
  it and tint the alpha mask with the bar's text color (dark/light policy from
  bar theme; optional `Net/ThemeName` later). Non-symbolic icons are drawn as-is.
- Cache by `(name|path, target, scale, theme, themePath, mtime)` with bounded
  LRU; coalesce concurrent lookups; invalidate on theme change/mtime; never scan
  whole theme trees (candidate dirs from index, `stat` candidate files).
- Decoding delegates to the icon feature library (`§4.2`) for raster/SVG, XPM
  decoder in JS (`src/icon/xpm.js`, own code rung b); failure → glyph fallback.

### 2.2 `com.canonical.dbusmenu`

The client (`src/tray/sni/menu.js` + pure `src/tray/sni/menu-tree.js`) is
recursive and live:

| Area | Requirement |
| --- | --- |
| Discovery | Path from SNI `Menu`; interface `com.canonical.dbusmenu`; read properties (`Version`, `TextDirection`, `Status`, `IconThemePath`) via `Properties.GetAll`; fallback `ContextMenu(x,y)` when no menu. |
| Layout | `GetLayout(parentId=0, recursionDepth=-1, propertyNames=[]) → (revision u, (ia{sv}av))`; `propertyNames=[]` requests all properties. **GetLayout has no width argument**: menu width comes from the kit model (default 340, clamped 220–420, `src/tray/provider.js:77`); the bar/host must use it instead of the fixed `POPUP_WIDTH`. Returned `revision` keys the cache. |
| Node properties | `type` (`standard`/`separator`), `label`, `enabled`, `visible`, `icon-name`, `icon-data` (`a(iiay)`), `shortcut` (`as`), `toggle-type` (`''|checkmark|radio`), `toggle-state` (`-1|0|1`), `children-display` (`submenu`), `disposition` (`normal|informative|warning|alert` → tone), mnemonic underscore handling, `accessible-desc` (optional). Unknown `type`/properties degrade to standard/ignored. |
| Tree | Recursive children; submenus remain nested in the model (kit renders nested sections/drill-in); `visible:false` dropped; `enabled:false` disabled; separators preserved; root id 0. |
| Icons | `icon-name` resolved through `src/icon/theme.js`; `icon-data` decoded with the `a(iiay)` decoder; both become `data:` image URIs (BMP/PNG/SVG) in the menu document, fallback Nerd glyph. |
| Shortcuts | `shortcut` strings shown as trailing hint (non-functional display; accelerators optional). |
| `AboutToShow` / `AboutToShowGroup` | Called for root before first layout and for each submenu when opened/revealed; honour returned `needUpdate`; skip per-node after an `UnknownMethod` error; `AboutToShowGroup` used for batch refresh when supported. |
| `Event` | `Event(id, 'clicked'|'opened'|'closed', {'i':0}, u32 timestamp)`; send `opened` when a node/submenu opens, `closed` when the menu closes, `clicked` on activation; after `clicked` re-fetch/re-render according to revision rather than deleting the cache. `EventGroup` optional. |
| Signals | Subscribe per item/menu path to `LayoutUpdated(u revision, i parent)` and `ItemsPropertiesUpdated(a(ia{sv}) updated, a(ias) removed)`; invalidate cache and re-fetch; if this menu is open in the bar, re-render in place (preserve scroll). |
| Revision/cache | Cache tree keyed by `(path, revision)`; revision updated from `GetLayout` and `LayoutUpdated`; stale in-flight replies dropped by revision/sequence. |
| Errors | Every bus call returns `Error` values; malformed layouts become `Error`; unknown actions return `Error`; timeouts do not block the service loop (one pending call per item/menu with expiry). |

### 2.3 XEmbed (stays in the bar, owned by the primary panel)

`src/tray/xembed.js` is pure protocol/state (testable without X);
`src/tray/dock.js` is the X11 orchestrator. Per `SUBSYSTEMS.md` §2.8 the dock is
**not** a service.

| Piece | Requirement |
| --- | --- |
| Selection | Bar primary panel owns `_NET_SYSTEM_TRAY_S<screen>`; broadcast `MANAGER` ClientMessage to root with `StructureNotify` (timestamp, selection atom, owner window). Handle `SelectionClear`: stop accepting docks, release local icon state, allow the new owner to take over. Verify owner after `SetSelectionOwner` (`src/tray/dock.js:174-179`). |
| Properties | `_NET_SYSTEM_TRAY_ORIENTATION` horizontal (current orientation); `_NET_SYSTEM_TRAY_VISUAL` = a depth-32 TrueColor visual from the server setup (parse setup depths/visuals in `jsrex:js/rt/x11/wire.js`; the server publishes depth-32 visual `ROOT_VISUAL+2=0x23` in `jsrex:js/rt/x11/server/state.js:48-52`); extend the wire `create_window` helper (`wire.js:140-144`) with `visual` so the dock window is created with that visual. Server derives depth from visual (`jsrex:js/rt/x11/server/core/windows.js:76-78`); note this relaxation is dominux-specific (see risks). |
| Opcode 0 `REQUEST_DOCK` | Dock window; select `StructureNotify|PropertyChange` on icon; read `_XEMBED_INFO` via `get_property`/`parse_property` (never write it); respect version and `XEMBED_MAPPED` flag; reparent and configure to slot; map only if mapped flag; send `_XEMBED` `EMBEDDED_NOTIFY` (detail 0, data1 = embedder window, data2 = version 0) and activation/focus messages. |
| Opcode 1/2 `BEGIN_MESSAGE`/`CANCEL_MESSAGE` | Track per-window message-mode counts (existing model) and implement message-mode semantics and the manager→icon balloon message path (`_NET_SYSTEM_TRAY_OPCODE` BEGIN/CANCEL + message data) or explicitly report unsupported/degrade; never treat message-mode messages as normal dock events. |
| `_XEMBED` messages | Manager→icon and icon→manager `_XEMBED` ClientMessages (`data[0]=timestamp, [1]=opcode, [2]=detail, [3]=data1, [4]=data2`): `EMBEDDED_NOTIFY=0`, `WINDOW_ACTIVATE=1`, `WINDOW_DEACTIVATE=2`, `REQUEST_FOCUS=3`, `FOCUS_IN=4`, `FOCUS_OUT=5`, `FOCUS_NEXT=6`, `FOCUS_PREV=7`, `GRAB_KEY=8`, `UNGRAB_KEY=9`, `MODALITY_ON=10`, `MODALITY_OFF=11`, `REGISTER_ACCELERATOR=12`, `UNREGISTER_ACCELERATOR=13`, `ACTIVATE_ACCELERATOR=14`; focus-in details `CURRENT=0`, `FIRST=1`, `LAST=2`. Constants are verified against the XEmbed reference header during M3. |
| `_XEMBED_INFO` | Read version/flags (`XEMBED_MAPPED` bit 0); monitor `PropertyNotify` for changes; map/unmap icon accordingly; tolerate absent property (version 0, mapped). |
| Map/unmap/destroy quirks | Ignore `UnmapNotify` caused by manager reparent/configure (track it and `from_configure`); remove icon on `DestroyNotify`/unmap from the icon; tolerate icons that unmap/map dynamically, dock before map, or re-dock after undock. wine/Java/GtkPlug acceptance covered in M3. |
| Reflow/overflow | Slots recomputed for all icons after any dock/undock/scale/height change and all surviving icon windows reconfigured; overflow policy (icon count > dock width): shrink/compact, hidden overflow list with an overflow trigger in layout, or configurable limit — never dock an invisible 0-width slot. |
| Focus/keyboard | When bar is active send `WINDOW_ACTIVATE`; when icon calls `REQUEST_FOCUS` or user clicks icon, set X input focus to icon/embedder and send `FOCUS_IN` (`CURRENT`/`FIRST`/`LAST`); on focus loss send `FOCUS_OUT`/`WINDOW_DEACTIVATE`; handle `GRAB_KEY`/`UNGRAB_KEY` best-effort. |
| Geometry | Icon absolute geometry is derived from reparent + configure (applications query their own X window). Do not invent non-standard geometry atoms. |
| Multi-panel | Only the designated primary panel creates the dock window and reserves `dock_width`; if it exits, the supervisor restarts it and it reacquires the selection and broadcasts `MANAGER` (apps re-request dock). Other panels render no XEmbed icons. |

### 2.4 Notification icons and capability truthfulness

`src/notify/*` runs inside the `notify` worker (see §3):

- `app_icon`: absolute path → decode/load directly; icon name → icon theme
  lookup; empty → hint `desktop-entry` (name) → `.desktop` `Icon=` field (reuse
  desktop-entry parsing from `src/launcher/catalogs/desktop-entry.js`, or a small
  reader in `src/notify/icons.js`); fallback monogram/initial.
- Hints: `image-data` and `image_data` `(iiibiiay)` (width, height, rowstride,
  has_alpha, bits_per_sample=8, channels 3/4, bytes) → RGBA (respect rowstride;
  straight alpha; validate dimensions/caps); `image-path` / `image_path`
  string path or name; deprecated `icon_data`; `category`/`desktop-entry` for
  icon/context. Invalid hints are ignored.
- Presentation: toast and centre documents embed the icon as `<img>` with a
  `data:` URI (decoded RGBA → BMP/PNG data URI; SVG file → base64 SVG or decoded
  RGBA); centre menu cards use the resolved icon. Both live in the `notify`
  worker's own popup.
- Capabilities: `body`, `body-markup`, `actions`, `persistence`, `replace` stay;
  `icon-static` is returned only when the popup feature lib and icon decoder are
  available (otherwise omit it); add `image-data` handling only when actually
  implemented (no false advertising). `GetServerInformation` unchanged.
- Queue/actions remain as today (`model.js`), but `app_icon` plus image hint
  resolution is attached to the record and rendered.

### 2.5 Icon rendering pipeline

```
SNI IconPixmap / IconName / IconThemePath ─┐
dbusmenu icon-name / icon-data ────────────┤ sni service (src/icon/*)
notification app_icon / image-data ────────┤ notify service (src/icon/*)
provider glyphs (bar) ─────────────────────┘ bar (no decode unless embedded compat)
        │
        ▼
src/icon/backend.js → libdominux-icon.so.1 (dxicon_*; stb_image + nanosvg + own XPM in JS)
        │  straight RGBA {width,height,rgba}
        ▼
scale/theme/cache → state snapshot over IPC (icon bytes for bars) or data URI (menus/toasts)
        ▼
bar: paint.push_icon → gpu.pack_icons (content-keyed) → shader.js icon sample
```

- Decoders: vendored `stb_image` (PNG/JPEG/BMP/GIF/TGA/PNM; static first frame of
  GIF) and `nanosvg` (SVG) in `libdominux-icon.so.1`; XPM in JS
  (`src/icon/xpm.js`); no libpng/librsvg. `stb_image` carries its own inflate, so
  zlib/miniz is not vendored this round (document in `native/vendor/stb_image/README.md`;
  add miniz only if SVGZ/other compressed input is required later).
- Theme resolution is JS (`src/icon/theme.js`, §2.1); symbolic tinting with the
  bar's text color; dark/light follows bar theme this round.
- Scaling/HiDPI: one `status_metrics({height, scaleMilli})` derives icon box
  (`max(12, height-8)` as in `src/bar/paint.js:96`), dock slot size and gaps;
  target physical size drives theme directory choice and `IconPixmap` selection
  and SVG rasterization; premultiplied box downscale (`src/icon/scale.js`).
- Cache: bounded LRU in `sni`/`notify` (per source+target+scale+theme) and
  per-bar; icons sent over IPC once per content hash and re-used across layout
  changes; GPU upload keyed by content hash, separate from position array;
  raise `ICON_CAPACITY`/`IMAGE_CAPACITY` only as needed and enforce bounds.
- Menu/notification data URIs: `src/icon/uri.js` encodes RGBA to uncompressed BMP
  (32-bit) or PNG data URI (own code rung b); SVG can be sent as a base64 data
  URI when no raster decode is needed. Menu rows keep Nerd glyph fallback.
- Symbolic icons and overlays: overlay composited over base (either JS composite
  keyed by `(base, overlay, size)` or a second draw entry); attention replaces
  base when `Status=NeedsAttention` (or blinks by policy); timer/state lives in
  service state.

---

## 3. Consuming ADR-0001 / SUBSYSTEMS

### 3.1 Service split

`notify` and `sni` are two session catalog services (per `SUBSYSTEMS.md` §2.8 /
§3.3 / §12.1); the XEmbed dock and the strip stay in the bar process. `tray` is
not a process.

| Service | Owns | Does not own |
| --- | --- | --- |
| `notify` | `org.freedesktop.Notifications` on session bus; notification model/queue; toast + centre UI and its own WebKit popup; notification icon resolution; control socket for bar summary/actions. | Bar strip, SNI, XEmbed. |
| `sni` | `org.kde.StatusNotifierWatcher` and legacy `org.freedesktop.StatusNotifierWatcher`; item property cache/signals; host registration; dbusmenu clients, recursion, revisions, dynamic updates; icon theme resolution/decoding for SNI items and menu icons; control socket for bar state/commands/menu models. | X connection, WebKit popup, XEmbed selection/dock. |
| `bar` | Per-output strip rendering; providers (`audio`, `bt`, `net`, `energy`, `account`); **XEmbed dock** in the primary panel; menu popup (WebKit via popup feature lib) for SNI menus and provider menus; input, geometry, scale, theme. | D-Bus name ownership, SNI watcher, notification service, icon decoders (except embedded compat). |

Why separate: each D-Bus name owner is an isolated process with its own restart
and log; a notification popup crash cannot lose SNI items; SNI has no X/WebKit
dependency and works when the popup feature lib is absent (menus degrade to no
context menu while items still appear); the bar can crash/restart without
losing watcher host registration or notification state. **Popup contract
(chosen plainly):** `sni` owns no popup — it returns menu models/Icons to the
bar, which renders SNI and provider menus in the bar's resident popup;
`notify` owns its own resident popup in its own process for toasts and the
centre. No popup broker exists this round; two popups (bar menu and notify
toast) may coexist and are coordinated only by not opening a bar menu while the
notify centre is focused (bar state field) and by the native focus/catcher
policy. This matches `SUBSYSTEMS.md` §11 (`notify`: DISPLAY X connection + popup;
`sni`: no X files) and §12.1.

### 3.2 Catalog definitions (per SUBSYSTEMS schema)

Catalog tests (`tests/service-catalog.test.js`) validate `exec.builtin` keys
`notify` and `sni` in `src/subsystems/index.js`; both workers are statically
imported by `src/service/worker.js` (`scripts/standalone.js` reachability).

`tools/service/catalog/notify.js`:

```json
{
  "name": "notify",
  "description": "freedesktop notification service",
  "scope": "session",
  "kind": "daemon",
  "provides": ["notify"],
  "exec": { "builtin": "notify" },
  "inherit": "host",
  "prefer": "builtin",
  "wants": ["dbus"],
  "requires": ["server"],
  "after": ["dbus", "server"],
  "sockets": [{ "name": "control", "path": "notify/control", "mode": 384, "activation": "eager" }],
  "ready": "dbus-name",
  "readyName": "org.freedesktop.Notifications",
  "readyBus": "session",
  "restart": "on-failure",
  "runtimeDir": "notify",
  "stateDir": "notify",
  "health": { "kind": "dbus-name", "name": "org.freedesktop.Notifications", "bus": "session" },
  "enabledBy": ["dominux"]
}
```

`tools/service/catalog/sni.js`:

```json
{
  "name": "sni",
  "description": "StatusNotifierWatcher and item host state",
  "scope": "session",
  "kind": "daemon",
  "provides": ["sni"],
  "exec": { "builtin": "sni" },
  "inherit": "host",
  "prefer": "builtin",
  "wants": ["dbus"],
  "after": ["dbus"],
  "sockets": [{ "name": "control", "path": "sni/control", "mode": 384, "activation": "eager" }],
  "ready": "dbus-name",
  "readyName": "org.kde.StatusNotifierWatcher",
  "readyBus": "session",
  "restart": "on-failure",
  "runtimeDir": "sni",
  "stateDir": "sni",
  "health": { "kind": "dbus-name", "name": "org.kde.StatusNotifierWatcher", "bus": "session" },
  "enabledBy": ["dominux"]
}
```

- **Resolution** (`SUBSYSTEMS.md` §4): `notify` and `sni` resolve
  `inherit(host: name already owned on session bus) → builtin → disabled`
  (`enabledBy: ["dominux"]`; disabled in `bare` via profile). Explicit
  `dominux subsystem` / profile `services.notify = "builtin"|"off"|"inherit"`
  follows the general resolver. When inherited, bar clients are absent (the
  external host owns the names; the bar shows no SNI strip unless an external
  host provides one, and notification UI belongs to the host).
- **Sockets**: manager binds `notify/control` and `sni/control` under
  `DOMINUX_RUNTIME_DIR` (mode 0600, eager, `Accept=no`) and passes the listener
  at fd 3 (`DOMINUX_ACTIVATION=1`, `DOMINUX_LISTEN_NAMES=control`); workers use
  `ctx.listen('control')` and never bind when activated; standalone tests may
  self-bind (`SUBSYSTEMS.md` §5.5). Client env additions exported by the
  session for bars: `DOMINUX_SNI_CONTROL=$DOMINUX_RUNTIME_DIR/sni/control`,
  `DOMINUX_NOTIFY_CONTROL=$DOMINUX_RUNTIME_DIR/notify/control` (bars fall back
  to `DOMINUX_RUNTIME_DIR` + relative path).
- **Env**: workers receive `DOMINUX_SERVICE`, `DOMINUX_SCOPE`,
  `DOMINUX_RUNTIME_DIR`, `DOMINUX_SERVICE_STATE_DIR`, `NOTIFY_SOCKET` (when
  ready:notify/watchdog), `DBUS_SESSION_BUS_ADDRESS` (from dbus resolution),
  `DISPLAY` (notify popup), `DOMINUX_SHIM`/`LD_LIBRARY_PATH` for native feature
  libs, `XDG_RUNTIME_DIR`/`HOME`. `notify` additionally needs `DISPLAY` and the
  popup feature library (`libdominux-popup.so.1`, lazy rung e; absence degrades
  to owning the name and queueing without toast UI); `sni` needs no X connection
  and no GPU.
- **Readiness**: `sni` subscribes to `NameOwnerChanged` and item signals, accepts
  the control socket, then requests `org.freedesktop.StatusNotifierWatcher`
  followed by `org.kde.StatusNotifierWatcher` last; the `dbus-name` probe on the
  kde name therefore implies both names and subscriptions are installed.
  `notify` subscribes to method calls and accepts its control socket, initializes
  the optional popup, then requests `org.freedesktop.Notifications` last. Both
  send `STATUS=…` if useful, ignore `NOTIFY_SOCKET` absence in standalone mode,
  and handle `SIGTERM`/`SIGINT` by releasing names, closing clients, sending
  `STOPPING=1` (when applicable) and exiting `0`.
- **Logs/paths**: per-service log files and `services.json` are the supervisor's
  (SUBSYSTEMS §7); workers never compute paths, only read the env. Runtime
  socket paths resolve relative to `DOMINUX_RUNTIME_DIR`.
- **Optional D-Bus activation**: under the built-in `DBUS-SERVER`, activation
  uses the supervisor control socket and maps the bus name to the catalog unit
  by `readyName` (no `.service` file needed). For an external `dbus-daemon`, an
  opt-in `.service` file (`Name=org.freedesktop.Notifications` /
  `org.kde.StatusNotifierWatcher`, `Exec=<dominux> service exec notify|sni`,
  `SystemdService=dominux-notify|sni.service`, `X-Dominux-Service=notify|sni`)
  may be installed under `$XDG_DATA_HOME/dbus-1/services` by `dominux subsystem
  install --activation`; default graph start is eager and no activation file is
  installed because the supervisor must own the process. Do not install
  activation files without the DBUS-SERVER mapping convention; single name
  ownership + control socket conflict (a live control socket returns
  `already-running`, a bus name collision returns `name-taken`) make a
  duplicate start fail cleanly, and workers signal ready only after acquiring
  their names.

### 3.3 Bar `TrayBackend` interface and IPC/state contract

New `src/tray/backend.js` defines the single seam so the bar works identically
before and after the service split:

```js
create_tray_backend({ mode, env, output, panel, scaleMilli, theme, iconSize })
  -> { mode, status, state(), menus(), poll(), command(msg), set_context(ctx), close() }
```

- `state()` returns the immutable snapshot the bar renders: `{ seq, generation,
  items:[…], notify:{count,unread,seq,latest,centreOpen}, dock:{…}? }`.
  Item record: `{ key, id, title, status, tone, glyph, icon:{kind:'rgba',hash,width,height}|{kind:'glyph',glyph:|''}, tooltip:{title,description,icon?}, attention, overlay, itemIsMenu, menuAvailable, orderingIndex, category }`.
- `menus()` returns the current menu model for the open key (kit model extended
  with submenus/shortcut/image); `command({type,...})` sends
  `icon_activate|icon_secondary|icon_context|icon_scroll {key, button, rootX, rootY}`,
  `menu_open {key, menuSeq}`, `menu_action {key, action, fields, menuSeq}`,
  `menu_close {key}`, `menu_about_to_show {key, nodeId}`,
  `notify_click {rootX, rootY, output}`.
- `poll()` drains the socket once per bar tick (same pattern as `src/bar/i3.js`);
  no timers/callbacks across the interface. `set_context({ output, panel, scaleMilli, theme, iconSize, dockRect })`
  sends geometry/scale/theme updates when layout or output changes.
- `status` (`service|embedded|disconnected`) drives degradation: disconnected →
  no SNI/notify strip (providers still render), auto-reconnect with backoff on
  tick; on reconnection `generation` bumps and the bar clears stale item state.
- Implementations:
  - `mode: 'embedded'` (compat/migration, default for M0–M3, opt-in after M4
    via `DOMINUX_TRAY_EMBEDDED=1` / `dominux bar --tray=embedded`): wraps the
    existing in-process watcher + notify service; same interface. Kept one
    release after M4 then deleted.
  - `mode: 'service'` (default M4): `src/tray/service-client.js` connects to
    `sni/control` and `notify/control` (two connections or one backend with two
    sockets), reconnects independently; menu HTML rendering remains in the bar
    (`src/tray/host.js`, `kit.js`), menu icons arrive as data URIs.

**IPC framing** (`src/tray/ipc/protocol.js`, used by services and bar; own code
rung b): 4-byte little-endian length + 1-byte kind (`J` UTF-8 JSON control,
`I` binary payload with a JSON header in the same frame) + body; max frame 1 MiB;
JSON control messages are `{v:1, type, seq?, …}`; replies carry `ok`/`error`
(error as value). Service→client streams are snapshots/deltas:
`welcome {v, service, generation}`, `state {seq, generation, …}` (delta or full
when client requests `resync`), `menu {key, menuSeq, revision, model}`,
`menu_updated {key, menuSeq, revision}`, `notify_state {seq, summary, centreOpen}`,
`error {code, message}`. Client→service: `hello {v, role:'bar', output:{name,x,y,width,height,scaleMilli}, panel:{height,edge,theme}, iconSize}`,
`resync {sinceGeneration?}`, commands above. Icons are sent only when a hash is
new to that connection (binary frame `{kind:'I', hash, width, height}` + RGBA
payload; bar caches by hash). Menu models include node ids and action prefix
(`menu:`); menu icons are data URIs; submenu nodes carry nested `sections`.
Bars may be multiple clients; service broadcasts state to all; menu state is
per client connection (each bar has its own popup/open menu). The service never
blocks on a client: outbound queue per connection bounded; slow client dropped
and re-snapshotted on reconnect.

**Coordinate/geometry contract**: the bar sends root-screen coordinates on
input (fixing defect #1) and its output rect; service `Activate`/`Secondary`/
`ContextMenu` use those; SNI menu anchor rect is sent in `menu_open`/`menu_action`
(`iconRect {x,y,width,height}` root coords, `output {x,y,width,height}`) so the
bar popup clamps to the right output (fixing defect #6) and uses `model.width`
scaled by `milli`. The bar's own popup host handles SNI menus; provider menus
stay local.

### 3.4 XEmbed dock in the bar (per SUBSYSTEMS)

- `src/bar/panel.js` still calls `create_dock` only when it is the role owner.
  Ownership: in multi-output supervisor mode the RandR primary output's panel is
  primary; in single-panel mode (`--width`, `--output`, `--no-supervise`, one
  output) the panel is always primary (fixes defect #5). A `DOMINUX_BAR_ROLES`
  env override (e.g. `dock,notify`) can pin roles for tests; default all roles
  on the primary panel.
- Non-primary panels draw providers and (from `sni` state) SNI icons; they
  reserve `dock_width = 0` and create no dock window/selection.
- Primary panel restart: supervisor respawns the panel (`src/bar/supervise.js`),
  `create_dock` reacquires `_NET_SYSTEM_TRAY_S<screen>` and broadcasts `MANAGER`;
  XEmbed apps re-request dock. Clean shutdown reparents icons to root, clears
  selection and destroys the dock window (existing `release`, extended to send
  XEmbed deactivation).
- Multi-output: XEmbed icons only on the primary panel's output (one selection,
  one set of icon windows); SNI items are rendered by every bar client that
  requests them (default all), with menus opening on the clicking bar's output;
  popup menu positions use that output's rect.

### 3.5 `notify` and `sni` worker layout

- `src/subsystems/index.js` exports `WORKERS = { …, notify: run_notify, sni: run_sni }`
  (plus existing/other specs' workers); `src/subsystems/notify/index.js` and
  `src/subsystems/sni/index.js` export `run_notify(ctx)` / `run_sni(ctx)`.
- `run_sni(ctx)` wires: session bus connection (from env, reconnect/backoff on
  bus drop; if no bus, keep control socket and report degraded state), extended
  watcher/items, icon resolver/decoder, menu clients, state store, control
  socket server/client registry, push on change, commands dispatch; registers
  self as host; names acquired last; cleanup on signal.
- `run_notify(ctx)` wires: bus connection, extended notification model/service,
  control socket, popup (`src/tray/popup.js` + `src/backend/popup.js`), icon
  resolver; name acquired last; no bar dependency; summary pushed to clients;
  bell/centre actions come from the bar command socket or the service's own
  popup; `src/notify/provider.js`/`menu.js` centre model lives here (or is
  adapted for the service popup), while the bar synthesizes its bell element
  from the notify state summary (`create_notify_backend_provider`).
- `src/subsystems/notify|sni` must not import `tools/*`; no `rt:ffi` outside the
  feature adapters (`src/icon/backend.js`, `src/backend/popup.js`, shim via
  `src/backend/*`).

### 3.6 Providers stay in the bar this round

The bar keeps `src/tray/{audio,bt,net,energy,account}` and
`src/tray/{provider,registry}.js` in-process (no third service):

- `audio`: keeps `src/tray/audio/backend.js` (`dxpw_*` native client, rung e) and
  reads the session's `PULSE_SERVER`/`PIPEWIRE_REMOTE`/`PIPEWIRE_RUNTIME_DIR`
  exported from the resolved `audio` service/socket (`AUDIO-SERVER` spec owns the
  server; bar does not spawn it).
- `bluetooth`: keeps using `org.bluez` on the system bus (host or the builtin
  `bluetooth` service from `BLUETOOTH` spec); no direct device access in bar.
- `net`/`energy`/`account`: unchanged system-bus clients (NetworkManager,
  UPower/logind/PowerProfiles, account) as today.
- The notification bell is no longer a provider with a centre menu in the bar
  when `notify` is a service: the bar builds its bell element from
  `notify_state` (`count`, `unread`, `tone`, `latest`); `on_element('notify')`
  sends `notify_click` or, in embedded mode, keeps the in-process centre menu.
  The notification centre UI and its actions live in the `notify` worker.
- Providers remain per-panel for now (each bar process reads its backends); a
  later multi-output pass may lift them into a service, not in this round.

---

## 4. Consuming ADR-0002 / ADR-0003 / VENDORING

### 4.1 Base shim and popup split

- `libdominux.so.1` becomes syscall-only (`native/dominux_shim.{c,h}`), no GTK,
  WebKit, PipeWire or popup code; `NEEDED ⊆ {libc, libm, libgcc_s, libpthread,
  libdl}`, stripped ≤ 128 KiB. Remove `POPUP_CFLAGS`/`POPUP_LIBS` and
  `-DDX_NO_WEBKIT` from the base target and delete popup statics/stubs from
  `dominux_shim.c`.
- New `libdominux-popup.so.1` (`native/popup/`): move `dx_popup_*` and the GTK/
  WebKit snapshot implementation verbatim; split into small files
  (`popup.h`, `popup.c` API/jobs, `popup_window.c` GTK/X window/focus/catcher,
  `popup_web.c` offscreen WebKit/snapshot/messages, `popup_frame.c` frame
  capture/announce), keep the existing ABI names (`dx_popup_open`,
  `update`, `prefetch`, `move`, `eval`, `grab`, `show`, `close`, `poll`,
  `frame`, `alive`) and add `dx_popup_abi()` (returns 1). Built only when
  `pkg-config gtk+-3.0 webkit2gtk-4.1` succeeds; rung (e), separate replaceable
  `.so` loaded lazily; a host without GTK/WebKit has no popup, bar/menu/notify
  degrade while X11/bar/tray state still work. `libs.manifest` entry (feature
  `popup`, optional, symbols `dx_popup_*`, `dx_popup_abi`), budget entry, notice
  note; audit treats popup as the single rung-e GTK/WebKit NEEDED exception.
- New JS adapter `src/backend/popup.js`: symbol table with exact signatures,
  shared native path resolver (`open_native('popup')`, `DOMINUX_POPUP_LIB`,
  installed `versions/<v>/lib`, dev candidates), `dx_popup_abi()` check, result
  conversion, `null`/`Error` on missing lib/symbol; `src/tray/popup.js` replaces
  its `load_shim()` calls with this adapter (`shim_native` becomes
  `popup_native`); no other file names popup symbols.

### 4.2 Icon feature library `libdominux-icon.so.1`

- Vendored rung (c) sources under `native/vendor/`:
  - `native/vendor/stb_image/` — `stb_image.h` (MIT or public domain, pinned
    version/SHA-256, upstream `LICENSE`/`SOURCE`/`README.md`), compiled with
    `STBI_ONLY_PNG|STBI_ONLY_JPEG|STBI_ONLY_BMP|STBI_ONLY_GIF|STBI_ONLY_TGA`
    (and PNM if kept) via a wrapper `native/icon/icon_stb.c` (`#define
    STB_IMAGE_IMPLEMENTATION`). Its built-in inflate removes the need for
    zlib/miniz; record that decision and add miniz (MIT) only if SVGZ/other
    compressed formats become required.
  - `native/vendor/nanosvg/` — `nanosvg.h`, `nanosvgrast.h` (Zlib, pinned,
    notices), implementation wrappers `native/icon/icon_svg.c` with
    `NANOSVG_IMPLEMENTATION`/`NANOSVGRAST_IMPLEMENTATION`. Known limits: no
    scripting/text/CSS/full filters; gradients/basic paths/shapes supported;
    document in README. `resvg` (MPL-2.0, Rust) is escalation only if the tray
    fixture set (M1) shows required icons that nanosvg cannot render, with a
    written MPL/Rust rationale per ADR-0002; `librsvg` is never embedded.
  - `native/vendor/manifest.json` + `native/vendor/{stb_image,nanosvg}/SOURCE`,
    `LICENSE`, `README.md`; `THIRD_PARTY_NOTICES.md` rows; `scripts/vendor.sh
    --verify` pins hashes; no network at build.
- `native/icon/`:

| File | Responsibility |
| --- | --- |
| `icon.h` | Complete flat ABI: `DXICON_*` codes, `dxicon_abi()`, `dxicon_error()`, `dxicon_probe()`, `dxicon_decode_rgba()`, `dxicon_meta` record, ownership/limits documented. No vendor headers included. |
| `icon.c` | Format sniffing, limits, error buffer, dispatch to raster/SVG, `dxicon_abi`; no global mutable state besides the error string (document valid until next call). |
| `icon_decode.c` | `stb_image` wrapper: two-call decode (`out==NULL` returns required bytes; else writes RGBA straight, row-major top-down), caps (input ≤ 2 MiB, source side ≤ 512 by default, pixels ≤ 1M, caller-passed caps), allocation/free via `stbi_load_from_memory`/`stbi_image_free`. |
| `icon_svg.c` | `nanosvg` parse/rasterize at `raster_side` (fit preserving aspect), caps on input bytes (≤ 512 KiB), output side ≤ 512, cleanup; errors `DXICON_ERR_SVG`/`DXICON_ERR_LIMIT`. |
| `icon.map` | `global: dxicon_*; local: *;` |
| `README.md` | Rung (c), licenses, upstream versions/SHA-256, excluded codecs, limits, why no zlib. |

`icon.h` ABI (v1):

```c
#define DXICON_ABI_VERSION 1
#define DXICON_OK 0
#define DXICON_ERR -1
#define DXICON_NO_LIB -2
#define DXICON_ERR_FORMAT -3
#define DXICON_ERR_LIMIT -4
#define DXICON_ERR_SVG -5
enum { DXICON_FORMAT_UNKNOWN=0, DXICON_FORMAT_PNG=1, DXICON_FORMAT_JPEG=2,
       DXICON_FORMAT_BMP=3, DXICON_FORMAT_GIF=4, DXICON_FORMAT_TGA=5,
       DXICON_FORMAT_SVG=6, DXICON_FORMAT_PNM=7 };
typedef struct { int32_t width, height; int32_t source_format; int32_t bytes;
                 uint32_t flags; } dxicon_meta;
int dxicon_abi(void);
const char *dxicon_error(void);
int dxicon_probe(const void *data, int32_t len);
int dxicon_decode_rgba(const void *data, int32_t len, int32_t max_side,
                       int32_t raster_side, void *out, int32_t capacity,
                       dxicon_meta *meta);
```

- No callbacks, no threads, no fds, no file I/O in C (JS reads files via
  `rt:io.readFile` and passes bytes); negative returns and `dxicon_error()`, never
  `exit`/`abort`; `out == NULL` returns required bytes; RGBA straight alpha.
- XPM is decoded in JS (`src/icon/xpm.js`, own code rung b) with the same caps;
  format sniffing in JS includes `/* XPM */` before calling C.
- Build: `native/icon/icon.map`, `-fPIC -fvisibility=hidden -ffunction-sections
  -fdata-sections -Wl,-soname,libdominux-icon.so.1 -Wl,--exclude-libs,ALL
  -Wl,--gc-sections -Wl,-z,defs -Wl,--version-script=native/icon/icon.map`,
  deterministic vendor `.a` (`ar rcsD`), optional `-Os`; stripped size ≤ 256 KiB
  (`native/budget.json`); `FEATURES ?= wayland popup dbus audio bt icon mesh`;
  base/feature skills as VENDORING §4.2.
- JS adapter `src/icon/backend.js`: shared `open_native('icon')` path resolution
  (`DOMINUX_ICON_LIB`, installed `versions/<v>/lib`, dev candidates),
  `dxicon_abi() === 1` check, symbol table, `shim.alloc`/`read_bytes`/`free` for
  the RGBA buffer (two-call sizing), returns `{ width, height, rgba, format }`
  or `null`/`Error`; no `rt:ffi` outside this adapter. `src/icon/index.js`
  composes `decode_bytes`, `decode_file`, `resolve_and_decode`, XPM, theme,
  cache, URI and scale.

### 4.3 Module / file layout (JS and tooling)

| Path | Responsibility |
| --- | --- |
| `src/icon/{index,format,limits,xpm,scale,uri,theme,index-theme,cache,backend}.js` | Snap/limits, XPM, scaling, BMP/PNG data URI, XDG theme lookup/INI/inheritance/scoring/symbolic, LRU cache, `dxicon_*` adapter. |
| `src/tray/sni/{watcher,item,props,icon,menu,menu-tree}.js` | Extended watcher/item/properties, icon target/theme hookup, recursive dbusmenu + events/signals/revisions. |
| `src/tray/xembed.js` | Pure XEmbed protocol/state: `_XEMBED`/opcode encode/decode, `_XEMBED_INFO`, dock slots/reflow/overflow, selection state. |
| `src/tray/dock.js` | X11 orchestrator: ARGB visual/dock window, selection/MANAGER/SelectionClear, XEMBED messages, icon events, focus, reflow. |
| `src/tray/backend.js`, `src/tray/service-client.js`, `src/tray/ipc/{protocol,client}.js`, `src/tray/embedded.js` | `TrayBackend` seam, framed IPC client, service-mode and embedded-mode backends. |
| `src/tray/{popup,host,kit,provider,registry,frames,timing}.js` | Popup uses `src/backend/popup.js`; host anchored placement/model width/key forwarding/live menus; kit submenu/image/shortcut/keyboard; provider item extensions; embedded fallback. |
| `src/subsystems/index.js`, `src/subsystems/{sni,notify}/index.js` (+ `sni/{main,host,clients}.js`, `notify/{main,popup,icons}.js`) | Static WORKERS map and the two workers; IPC server, state store, commands. |
| `src/notify/{service,model,kit,centre,menu,provider,icons}.js` | Existing service moved/wired into notify worker; icon resolution; centre/toast inside service popup; provider/adapter for bar summary. |
| `src/bar/{panel,main,index,model,paint,gpu,icons,config}.js` | `TrayBackend` wiring, primary role fix, dock geometry/metrics, icon overflow/layout, tooltips/hover, content-keyed GPU uploads, embedded/service mode flag. |
| `src/backend/popup.js`, `src/server/xsettings.js` | Popup adapter; `Net/IconThemeName` XSETTINGS setting. |
| `jsrex:js/rt/x11/wire.js` | Parse setup depth/visual lists; `create_window` accepts `visual`; reuse `get_property`/`parse_property` for `_XEMBED_INFO`. |
| `tools/service/catalog/{notify,sni}.js`, `tools/session/{components,plan,env}.js`, `tools/cli/{session,subsystem,tray}.js` | Catalog records with control sockets; bar env exports `DOMINUX_*_CONTROL`; optional `dominux tray items|menu` diagnostic reading the control socket (not required for runtime). |
| `native/popup/*`, `native/icon/*`, `native/vendor/{stb_image,nanosvg}/*`, `native/{Makefile,libs.manifest,budget.json,layout.c}`, `scripts/{build-release,audit-native,license-check,size-budget,repro-native,vendor}.sh`, `tools/cli/{layout,install,doctor,update}.js`, `scripts/standalone.js` | Feature builds, staging, manifest, budgets, notices, doctor/verify, worker reachability. |

`native/libs.manifest` adds `libdominux-icon.so.1` (feature `icon`, optional,
prefix `dxicon_*`, static vendor linkage, MIT/zlib notices) and
`libdominux-popup.so.1` (feature `popup`, optional, prefix `dx_popup_*`, rung e
GTK/WebKit, LGPL/WebKit notices). `scripts/build-release.sh` feature selection
default includes `icon` and `popup` (popup skipped cleanly when GTK/WebKit dev
packages are absent); `dominux doctor` reports icon/popup library presence,
ABI, hashes, NEEDED allowlist (popup exception), notices and degraded optional
features; `tools/cli/layout.js` materializes both via the shared resolver;
`tools/cli/install.js` copies them; `verify` hashes them.

---

## 5. Milestones, acceptance tests, risks

All unit tests run with `jsrex test 'projects/dominux/tests/**/*.test.js'` and
`sh scripts/check.sh`; no test requires X, WebKit, a real bus daemon or systemd
(transports, buses, clocks and filesystems are injected; real-client checks are
manual/optional and skip explicitly when tools are absent). Tests/fixtures:
`tests/fixtures/icons/{*.png,*.svg,*.xpm,*.jpg,*.bmp}`, synthetic SNI/dbusmenu
buses following `tests/tray-sni.test.js`, and `tests/service-*` fixtures.

### M0 — Foundations, fixes and library split

- Fix defects #1–#8, #10 (target metrics/seam), #14–#16 (overflow stub,
  popup split), #17 (xsettings key), #18 (setup visuals/create_window visual).
- Add `TrayBackend` seam with embedded backend wrapping existing watcher/notify;
  extract `src/tray/xembed.js` pure model (current behaviour only); fix primary
  role selection; fix popup host width/anchor/key-event forwarding; fix watcher
  sender filtering (unique-owner map or corrected bus match).
- Split popup into `libdominux-popup.so.1`; base shim becomes syscall-only;
  add `src/backend/popup.js`; `src/tray/popup.js` lazy-loads it; missing lib →
  no popup, no crash.
- Add `libdominux-icon.so.1` + vendored `stb_image`/`nanosvg` + `dxicon_*` ABI +
  `src/icon/backend.js` + XPM/scale/URI + JS theme/index resolver/cache; add
  `native/libs.manifest`, `budget.json`, release/staging/doctor/notices/audit
  entries; add `Net/IconThemeName` to XSETTINGS.
- Acceptance: existing tests updated green; `tests/icon-native.test.js`
  (fixture decode for PNG/JPEG/SVG/XPM/BMP/GIF, limits, error values, ABI
  version, missing lib fallback); `tests/icon-theme.test.js` (injected fs,
  inheritance, scale/size scoring, IconThemePath, symbolic, cache);
  `tests/tray-xembed.test.js` pure protocol tests; `tests/tray-sni.test.js`
  sender-filter/correction tests; popup split fallback tests; export/NEEDED/
  size/license/reproducibility gates from `VENDORING.md` §7.2.

### M1 — Real icons for common apps (MVP)

- Extend SNI item properties/methods/signals (§2.1): full property set,
  `Attention*/Overlay*`, `ToolTip` tuple, `ItemIsMenu`, `Category`,
  `WindowId`, `IconThemePath`, `ContextMenu`, `Scroll`, all seven signals;
  watcher dual names + host registration/signals + correct owner filtering and
  `NameOwnerChanged` cleanup.
- Resolve `IconName`/`IconThemePath` through `src/icon/theme.js`, decode via
  `libdominux-icon.so.1` at target size (bar height/scale), attention/overlay
  compositing, symbolic tint, cache; bar hover tooltip for SNI icons; correct
  click/wheel/`ItemIsMenu` routing and root coordinates.
- Acceptance: `tests/tray-sni.test.js` expanded property/method/signal tests;
  fake-bus fixture item with PNG/IconThemePath/icons; real-app manual check:
  appindicator/Qt/Electron apps (Nextcloud, KeePassXC, Telegram, Discord) show
  their real icon at 1x/1.5x/2x and update on `NewIcon`/`NewStatus`; no icon
  decoder → glyph fallback, never a crash.

### M2 — Complete dbusmenu

- Recursive tree model + kit nested submenu rendering; all node properties,
  separators, toggles/radios, visible/enabled, icons (`icon-name`/`icon-data` →
  data URI), shortcuts, disposition tones, mnemonics; `AboutToShow` per
  node/`AboutToShowGroup`; `Event` clicked/opened/closed; `LayoutUpdated` /
  `ItemsPropertiesUpdated` live refresh with revision caching; toggle state
  refreshed after actions instead of closing; anchored popup placement per
  output, model width; keyboard navigation (Up/Down/Enter/Escape/Left-Right/Tab)
  via forwarded `key` messages and `window.__dominux_key`; keep `GetLayout`
  without width argument (host uses model width).
- Acceptance: `tests/tray-dbusmenu.test.js` (3-level recursion, icons, events,
  dynamic `LayoutUpdated`, revision/error paths, `AboutToShow` per node);
  `tests/tray-host.test.js`/`tests/tray-hit.test.js` (anchor clamping including
  multi-output origins, width from model, key dispatch, live refresh, submenu
  keyboard); manual: Nextcloud/Dropbox/Steam dynamic nested menus update and
  toggle in place, keyboard-only operation works.

### M3 — XEmbed edge cases

- Implement full XEmbed in `src/tray/xembed.js`/`dock.js`: ARGB depth-32 visual
  from setup + dock window visual; read/monitor `_XEMBED_INFO` and map according
  to flags; `_XEMBED` handshake/activation/focus/messages (`EMBEDDED_NOTIFY`,
  `WINDOW_ACTIVATE/DEACTIVATE`, `FOCUS_IN/OUT`, `REQUEST_FOCUS`, key grabs,
  modality, accelerators); `SelectionClear`; begin/cancel message mode and
  balloon path/degrade; reflow after dock/undock/scale/height changes; overflow
  policy; distinguish reparent-induced unmap; tolerate absent `_XEMBED_INFO`,
  early dock, re-dock; primary-panel-only ownership/reacquire.
- Acceptance: `tests/tray-xembed.test.js` (pure encode/decode, flags, reflow,
  overflow, selection loss, message mode) + `tests/tray-dock.test.js` extended;
  manual/optional: GTK StatusIcon apps (blueman/redshift/caffeine/old nm-applet),
  Wine systray, Java tray icon dock, show over ARGB, survive icon exit/dock
  cycles, and re-dock after panel restart; depth-32 visual is advertised and
  icons composite with alpha.

### M4 — Isolated `notify` + `sni` services, multi-output, notification icons

- Add `tools/service/catalog/{notify,sni}.js` with control sockets, `enabledBy`,
  health, resolution; `src/subsystems/index.js` WORKERS entries and
  `scripts/standalone.js` reachability; `src/subsystems/sni/*` worker (watcher,
  items, dbusmenu, icons, state/commands server) and `src/subsystems/notify/*`
  worker (service, popup, centre, toast, icons, summary server); control socket
  protocol/client (`TrayBackend` service mode); bar primary-role fix, SNI strip
  from service state on multiple bars, XEmbed dock primary-only, notify bell
  from service summary, menu/popup split per §3.1; optional D-Bus activation
  mapping (DBUS-SERVER) and opt-in `.service` files; embedded compatibility
  flag/default flip; systemd unit rendering via SUBSYSTEMS; docs (`TRAY.md`,
  `TRAY-SNI.md`, `TRAY-POPUP.md`, `NOTIFY.md`, `DBUS.md`, `BAR.md`, `CLI.md`,
  `BUNDLES.md`, `ARCHITECTURE.md`, `systemd/README.md`).
- Notification icons: `app_icon` path/name, `desktop-entry`, `image-data`/
  `image-path` hints, toast/centre data-URI icons, capability truthfulness
  (`icon-static` only when callable/popup available), centre UI in notify worker.
- Providers stay in bar per §3.6 (audio via session env/`dxpw_*`, bt via
  `org.bluez` system bus, net/energy/account unchanged).
- Acceptance: `tests/tray-ipc.test.js` (framing, multi-client, reconnect,
  binary icons, error values); `tests/subsystems-sni.test.js` /
  `tests/subsystems-notify.test.js` (fake bus + fake popup + standalone
  self-bind, name ordering/readiness, state/menu/command round-trips);
  `tests/tray-service.test.js` (bar client two-service contract, multi-bar,
  generation reset, embedded/production parity); `tests/notify.test.js`
  extended (icons, hints, capability truthfulness); `tests/service-catalog.test.js`
  and reachability tests; real-app check on two outputs: bar restart keeps
  names/dock re-registration, non-primary panel works, notification toast and
  menu popups don't break focus; run `sh scripts/check.sh` and release gate.

### Risks and open questions

- **Icon decode completeness/security**: `nanosvg` is a subset parser; icons with
  unsupported SVG features need the fixture matrix before deciding whether
  `resvg` (MPL-2.0, Rust) is justified. Cap input size/dimensions/shape cost;
  stb_image CVE tracking/update procedure; Qt/Chromium `IconPixmap` native-endian
  or premultiplied data must be verified with real fixtures; GIF only static
  frame.
- **Icon theme environment**: themes may be absent/minimal (fallback glyph);
  `IconThemePath` can point to sandbox/absolute paths not readable by the
  service; `Net/IconThemeName` must match what GTK/Qt read; symbolic dark/light
  policy is bar-theme-based until a session color-scheme setting exists.
- **Popup feature lib (rung e)**: NEEDED on GTK/WebKit is the documented single
  exception; missing libraries must degrade (no popup, notifications still own
  name and queue, SNI items/menus still work without context menu). Two popups
  (bar menu and notify toast) can overlap/steal focus; there is no broker.
- **IPC/service design**: two control sockets add catalog/profile surface and
  client env keys; reconnects and generation resets must clear stale icons and
  open menus; bounded frames/queues prevent slow-client backpressure; service
  workers need `DOMINUX_RUNTIME_DIR`/bus env and correct name acquisition order;
  optional external `dbus-daemon` activation `.service` files need the
  DBUS-SERVER mapping convention and duplicate-start safety.
- **XEmbed depth/visual and event fidelity**: dominux's server derives window
  depth from visual and does not enforce parent-depth matching
  (`jsrex:js/rt/x11/server/core/windows.js:76-78`), unlike Xorg; a depth-32 dock
  window under a 24-bit bar parent works here but is non-portable—decide whether
  the dock is a root child/override-redirect or the bar becomes ARGB. The server
  currently emits no `UnmapNotify`/`MapNotify` on `ReparentWindow` and sets
  `event` differently from Xorg in structure notifications; the dock must be
  tolerant and tests should pin the intended semantics.
- **Font/preset constants**: XEmbed `_XEMBED` opcode/detail numeric values must
  be checked against the reference `xembed.h` before M3 (the table above is the
  expected values).
- **Providers/other specs**: bar providers depend on `AUDIO-SERVER`/`BLUETOOTH`
  env and system-bus names; `audio` provider's `dxpw_*` client remains a
  PipeWire fallback while builtin sound server lands; no provider service
  isolation this round.
- **Multi-output/multi-seat**: one X screen with RandR outputs; only one XEmbed
  container exists (primary panel); SNI items on all bars; per-seat sessions
  each have their own session bus and therefore own `sni`/`notify` services
  (catalog scope session); per-user shared names would need a policy (see
  SUBSYSTEMS §15.1) — out of scope here.
- **Resource limits**: many items/menus/large pixmaps must be bounded (icon
  caches, IMAGE_CAPACITY, queue sizes, menu depth); malformed `IconPixmap`,
  DBus `a(iiay)`, SVG and PNG bombs are errors-as-values, never crashes.
- **Migration**: embedded mode must remain functional until M4 lands and stay
  feature-equivalent; flipping the bar to service mode requires `bar` graph
  ordering/wants for `sni`/`notify` (SUBSYSTEMS §12 already orders them before
  bar) and a rollback flag; tests must cover both modes.

**Foundation alignment (incorporated):** `SUBSYSTEMS.md` §11 and §12.1 now list the
`notify` row as `libdominux-popup.so.1` loaded lazily (rung e; absent → name/queue
still work, no toast UI), the `notify`/`sni` catalog records declare their `control`
sockets (`notify/control`, `sni/control`) and `DOMINUX_NOTIFY_CONTROL`/
`DOMINUX_SNI_CONTROL`, and `ADR-0002`/`VENDORING.md` §7.2 record
`libdominux-popup.so.1` as the single rung-e GTK/WebKit NEEDED exception.

---

## Milestone checklist

### M0 — Foundations, fixes and library split

- [ ] Fix SNI click root coordinates, wheel→`Scroll`, `ItemIsMenu`, menu cache/close/refresh, primary-panel role selection, host width/anchor, key-message forwarding, watcher sender filtering, icon target metrics, and XSETTINGS `Net/IconThemeName`.
- [ ] Introduce `src/tray/backend.js` `TrayBackend` seam with an embedded backend wrapping the current watcher/notify; extract `src/tray/xembed.js` pure protocol model (current behaviour).
- [ ] Split popup into `libdominux-popup.so.1` with `dx_popup_*` + `dx_popup_abi()`, make `libdominux.so.1` syscall-only per ADR-0002, add `src/backend/popup.js` and lazy loading in `src/tray/popup.js`.
- [ ] Add `libdominux-icon.so.1` with vendored `stb_image` + `nanosvg`, `dxicon_*` flat ABI/errors/limits/`dxicon_abi()`, `src/icon/backend.js`, JS XPM/scale/URI, and `src/icon/theme.js` + cache.
- [ ] Add setup visual/depth parsing and `create_window` visual support in `jsrex:js/rt/x11/wire.js`; add `libs.manifest`/`budget.json`/staging/doctor/notices/audit/reproducibility wiring.
- [ ] Add icon-decoder, theme-resolver, popup-fallback, XEmbed-model and defect-regression tests; pass `VENDORING.md` §7.2 gates and `scripts/check.sh`.

### M1 — Real icons for common apps (MVP)

- [ ] Complete SNI properties (`Category`, `WindowId`, `IconThemePath`, overlay/attention/movie, full `ToolTip`), methods (`ContextMenu`, `Scroll`), all seven signals, and record merge/refresh semantics.
- [ ] Own both watcher names, implement host registration/signals and correct unique-owner signal filtering/`NameOwnerChanged` item cleanup.
- [ ] Implement icon-theme resolution (`IconName`/`IconThemePath`) through `libdominux-icon.so.1`, HiDPI target selection, attention/overlay compositing, symbolic tint and cache; render hover tooltips in the bar.
- [ ] Add synthetic-bus property/signal tests and fixture-icon decode tests; verify real appindicator/Qt/Electron app icons at 1x/1.5x/2x.

### M2 — Complete dbusmenu

- [ ] Build recursive menu-tree parsing and nested kit rendering; support all node properties, icons, shortcuts, dispositions and mnemonics.
- [ ] Implement per-node `AboutToShow`/`AboutToShowGroup`, `Event` clicked/opened/closed, `LayoutUpdated`/`ItemsPropertiesUpdated` live refresh and revision caching; fix toggle refresh and menu-close behavior.
- [ ] Anchor popups to the clicked icon within the output rect, use model width, and implement keyboard navigation via forwarded key messages.
- [ ] Add recursive/full-property/dynamic/revision tests and keyboard/anchoring host tests; verify dynamic menus (Nextcloud/Dropbox/Steam classes).

### M3 — XEmbed edge cases

- [ ] Create the dock with the depth-32 ARGB visual from setup and advertise `_NET_SYSTEM_TRAY_VISUAL`; read/monitor `_XEMBED_INFO` instead of writing it.
- [ ] Implement the full `_XEMBED` message set (embedded notify, activate/deactivate, focus, request focus, grabs, modality, accelerators) and `SelectionClear`.
- [ ] Implement message-mode opcodes, reflow after dock/undock/resize, overflow policy, reparent/unmap tolerance and primary-panel-only ownership/reacquire.
- [ ] Add pure XEmbed encode/decode/state tests and dock-model tests; verify GtkStatusIcon, Wine and Java/Swing tray apps.

### M4 — Isolated `notify` + `sni` services, multi-output, notification icons

- [ ] Add catalog records `notify`/`sni` with `control` sockets, readiness, health, `enabledBy`, resolution; add `WORKERS` entries and `scripts/standalone.js` reachability.
- [ ] Implement `src/subsystems/sni` (watcher/host, items, dbusmenu, icons, state/commands IPC) and `src/subsystems/notify` (service, popup, centre, toast, icons, summary IPC) workers with name-ordering readiness and standalone self-bind.
- [ ] Implement framed IPC protocol and bar service-mode `TrayBackend` clients (two services, multi-bar, reconnect/generation reset, binary icon hashes); keep embedded compatibility flag and flip default.
- [ ] Implement notification icons (`app_icon`, `desktop-entry`, `image-data`, `image-path`), toast/centre data-URI icons and truthful capabilities; render notify bell from service state and move centre UI to the notify worker.
- [ ] Implement multi-output behavior (SNI on all requesting bars, XEmbed dock primary-only, per-output popup anchoring), optional D-Bus activation mapping/opt-in `.service` files, systemd rendering, docs updates and doctor/verify rows.
- [ ] Add IPC/service/notify-icon/catalog/reachability tests; verify bar restart keeps names/state, multi-output session and full `sh scripts/check.sh` + release gates.
