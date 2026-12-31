# DBUS — the built-in bus, a JS client, notifications and tray items

Dominux resolves the session bus from the service catalog. The default full
session runs the built-in `dbus` worker (`dominux service exec dbus`) on a
supervisor-owned socket at `<runtime>/bus` (with the private session runtime at
`$XDG_RUNTIME_DIR/dominux/sessions/<session-id>`) and exports
`DBUS_SESSION_BUS_ADDRESS=unix:path=<runtime>/bus`; every dominux child inherits
it. The session keeps `XDG_RUNTIME_DIR=/run/user/<uid>`, so the host systemd
user manager remains reachable through `systemctl --user` even while the
built-in bus isolates session clients. Nested sessions with a live host address
or socket inherit the host bus.
`--dbus=external` (or profile `"services": {"dbus": "external"}`) skips the
built-in worker and resolves `system` then `bundle` (`dbus-daemon`). A profile
choice `"off"` (or `services.json`) disables the bus; dependents degrade instead
of failing the session.

The bus is non-fatal (`fatal: false`): the supervisor binds the socket, passes
fd 3, waits for `READY=1` on the per-service `$NOTIFY_SOCKET` datagram, and
restarts the worker on failure without stopping the X server or the session.
`dbus-system` is opt-in and root-only; a live foreign
`/run/dbus/system_bus_socket` always resolves to `inherit` and is never
replaced.

This is the JS side of that bus.

```
                 src/dbus (core)                     consumers
  socket ─▶ auth ─▶ message ─▶ connection ─▶ bus ─┬─▶ notify service   org.freedesktop.Notifications
                                                  ├─▶ sni service      org.kde.StatusNotifierWatcher
                                                  ├─▶ audio/bluetooth  org.bluez, Media1, sound bridge
                                                  ├─▶ seat/logind      login1 TakeDevice/ResumeDevice fds
                                                  └─▶ mesh/tray        peer/system bus clients
```

## Layering

| File | Responsibility |
| --- | --- |
| `src/dbus/address.js` | `DBUS_SESSION_BUS_ADDRESS` → `{ transport: 'unix', path }` (percent-decoding) |
| `src/dbus/codec.js` | signature parse, align, marshal/unmarshal one value or a whole body |
| `src/dbus/message.js` | header fields, framing (`message_length`), build/parse, sender replacement |
| `src/dbus/auth.js` | SASL `EXTERNAL` + `BEGIN` over the socket |
| `src/dbus/socket.js` | the `rt:ffi` transport: `connect_unix`, `send`/`recv`, `poll`, `SCM_RIGHTS` fd passing |
| `src/dbus/bus.js` | serials, pending calls, signal matches, name ownership, `pump`, reconnect/backoff, fd pool |
| `src/dbus/match.js` · `validate.js` · `wire.js` | match rules, path/name/signature validation, wire helpers |
| `src/dbus/reconnect.js` | client reconnect policy and exponential backoff |
| `src/dbus/index.js` | re-exports |

Nothing above `bus.js` touches a socket. Everything is plain ESM, no native
code beyond the existing shim.

## Value mapping

| D-Bus | JS |
| --- | --- |
| `y n q i u` | `number` (integers) |
| `x t` | `number`, or `bigint` when outside `Number.MAX_SAFE_INTEGER` (encode accepts both) |
| `b` | `boolean` |
| `d` | `number` |
| `s o g` | `string` (`g` is validated as a signature) |
| `h` | `number` (fd index; use `connect({ unix_fd: true })` and `call_with_fds`/`send_with_fds` for `SCM_RIGHTS`) |
| `a` | `array`; `ay` is a `Uint8Array` |
| `a{..}` | `Map` (insertion order preserved) |
| `(...)` | `array` |
| `v` | `{ signature: string, value: any }` |

Alignment follows the spec: 1 for `y g`, 2 for `n q`, 4 for `b i u s o a h`,
8 for `x t d ( { v`. Bodies start on an 8-byte boundary.

## Message fields

```js
build_message({
  type: 'method_call' | 'method_return' | 'error' | 'signal',
  serial, destination, path, interface, member, errorName, replySerial,
  signature = '', body = [], littleEndian = true, flags = 0,
}) -> Uint8Array

parse_message(bytes) -> { type, flags, serial, fields, signature, body }
message_length(bytes) -> number | null          // null while incomplete
```

## Bus

```js
const bus = await connect({
  address = env('DBUS_SESSION_BUS_ADDRESS'),
  transport,              // transport object, factory, or open() callback
  unix_fd,                // negotiate UNIX_FD and carry fds (default false)
  reconnect,              // true or { initialMs, factor, maxMs, maxAttempts }
  on_reconnect,
})
// bus.unique_name, bus.connected, bus.reconnecting, bus.reconnect_attempts
// bus.fds tells whether the connection negotiated fd passing
```

| Member | Contract |
| --- | --- |
| `call({ destination, path, interface, member, signature = '', body = [], timeout = 5000 })` | `Promise<body \| Error>`; the promise settles from the bus's own `pump`, so **calls pump while they wait**. An error reply becomes an `Error` with `name` = the D-Bus error name. |
| `send(fields)` | next serial, fire and forget |
| `call_with_fds({ ... })` / `send_with_fds(fields, fds)` | send `SCM_RIGHTS` descriptors; the reply is `{ body, fds }` with received fds in the bus fd pool |
| `emit({ path, interface, member, signature, body, destination = null })` | a `signal` message |
| `on(rule, handler)` | subscribe; `rule` = `{ type = 'signal', sender, interface, member, path, path_namespace }` or a raw match string. Returns an unsubscribe function. `handler` gets `{ sender, path, interface, member, signature, body, serial }`. |
| `pump({ timeout = 0 })` | deliver every message already readable (and one blocking `timeout` wait when non-zero); returns the count. The bar calls it once per tick. |
| `request_name(name, flags = 0)` / `release_name(name)` | `Promise<{ code }>` (1 primary owner, 2 in queue, 3 exists, 4 already owner) |
| `get_property({ destination, path, interface, name })` | `Promise<value \| Error>` via `org.freedesktop.DBus.Properties.Get` |
| `set_property(...)`, `get_all_properties(...)` | same shape |
| `reconnect(transport?)` | reconnect immediately (or with a replacement transport); re-Hello, re-`AddMatch` rules and re-`RequestName` owned names. Returns `true` or an `Error` value. |
| `close()` | release the socket; pending calls reject with an `Error`. |

Every method that can fail resolves with an `Error` value — nothing throws
across the module boundary except programmer errors (bad signature).

`connect()` is also the address parser: `unix:path=/x` is the only transport
(the session always uses it); an unsupported address is an `Error`.

Address-based connections enable reconnect by default (`reconnect: false` opts
out); a transport object without a factory can still reconnect manually with a
replacement transport. When `reconnect` is enabled, a dropped transport is
closed, pending calls settle with an `Error`, and the client retries with
exponential backoff (`initialMs`, `factor`, `maxMs`, optional `maxAttempts`). A
successful reconnect re-authenticates, repeats `Hello`, restores match rules and
re-requests owned names before new calls proceed. `pump()` also drives
reconnection, so a long lived bar/notify/SNI client recovers after a bus
kill/restart without a restart.

## Built-in server

The broker lives in `src/dbusd/*` and is exposed to the session through the
`dbus` catalog service and the `service exec dbus` worker. It implements the
standard `org.freedesktop.DBus` driver (names, match rules, monitoring,
activation, properties/introspection/peer), `UNIX_FD` passing, connection and
queue limits (`DOMINUX_DBUS_MAX_*`), and temporary `.service` activation.
Readiness is reported after an internal loopback `Hello`/`GetId`/`ListNames`
probe succeeds. Session integration tests cover real `dbus-send`, `gdbus`,
`busctl`, `dbus-monitor`, FD passing and temporary `.service` activation; they
skip cleanly when a tool is not installed on the host. The supervisor also
exposes `org.dominux.ServiceManager` (`src/service/manager/`) for unit
list/get/start/stop/restart/reload and state signals.

## systemd units

The catalog-derived user units are `systemd/dominux-dbus.service` and
`systemd/dominux-dbus.socket`; the opt-in system units are
`dominux-dbus-system.service` and `dominux-dbus-system.socket`. `dominux service
install` and `dominux subsystem install` render all catalog units (dbus, audio,
notify, portal, sni, bluetooth, mesh, session services) with the real install
prefix and scope. The supervisor keeps the listener across worker restarts, so clients
reconnect and re-register names/matches instead of restarting the session.

## Notification service (`src/notify`)

Owns `org.freedesktop.Notifications` on `/org/freedesktop/Notifications` and
implements the freedesktop spec:

* `Notify(app_name, replaces_id, app_icon, summary, body, actions, hints,
  expire_timeout)` → `u32` id;
* `CloseNotification(u32)`, `GetCapabilities() → as`,
  `GetServerInformation() → ssss` (four out args: name, vendor, version, spec);
* emits `NotificationClosed(id, reason)` and `ActionInvoked(id, key)`.

Queued as a stack (newest first), replaced by `replaces_id`, expired by
`expire_timeout` (0 = server default, negative = never). The `notify` catalog
worker owns the bus name, the stack, the toast/centre and the
`$XDG_RUNTIME_DIR/dominux/notify/control` socket. Icons (`app_icon`,
`desktop-entry`, `image-data`, `image-path`) are resolved through `src/icon/`;
`icon-static` is advertised only when an icon decoder/popup is available.
Toasts/centre render in the popup host (`libdominux-popup.so.1` via
`src/tray/popup.js`); with no popup library the service still owns the name,
keeps the queue and serves the centre state over the control socket.

## Desktop portal (`src/subsystems/portal`)

The built-in `portal` worker owns `org.freedesktop.portal.Desktop` on
`/org/freedesktop/portal/desktop` and is selected by default in the full
session. It implements `org.freedesktop.portal.Settings` (v2: `Read`, `ReadOne`,
`ReadAll` for `org.freedesktop.appearance`), `NetworkMonitor` (v3),
`Inhibit` (v3: `Inhibit`, `CreateMonitor`, `QueryEndResponse`),
`PowerProfileMonitor` (v1), `org.freedesktop.host.portal.Registry` (v1) and
`org.freedesktop.portal.Secret` (v1).

Request handles follow the portal path contract
`/org/freedesktop/portal/desktop/request/<sender>/<token>` and sessions use
`/org/freedesktop/portal/desktop/session/<sender>/<token>`; `handle_token` and
`session_handle_token` options are honoured. `Secret.RetrieveSecret` forwards
the client fd to `org.freedesktop.impl.portal.Secret.RetrieveSecret` on
`org.freedesktop.secrets`, keeping the existing gnome-keyring secret so
encrypted browser profiles stay readable. The worker connects with `UNIX_FD`
passing enabled and closes the duplicated request fd after the backend reply.

## Tray items (`src/tray/sni`)

The `sni` worker owns both `org.kde.StatusNotifierWatcher` and
`org.freedesktop.StatusNotifierWatcher` on `/StatusNotifierWatcher`:
`RegisterStatusNotifierItem`, `RegisterStatusNotifierHost`,
`RegisteredStatusNotifierItems`, `IsStatusNotifierHostRegistered`,
`ProtocolVersion`, plus `StatusNotifierItemRegistered/Unregistered` and host
signals. Items expose the full property set (`Category`, `Id`, `Title`,
`Status`, `WindowId`, `IconName`, `IconThemePath`, `IconPixmap`,
overlay/attention icons, `ToolTip`, `ItemIsMenu`, `Menu`, Ayatana extensions).
Icons are resolved through `src/icon/` (theme name or Pixmap) and composed;
`Activate`/`SecondaryActivate`/`ContextMenu`/`Scroll` calls are forwarded, and
`com.canonical.dbusmenu` trees (submenus, toggles, `AboutToShow`,
`LayoutUpdated`, `ItemsPropertiesUpdated`, click/open/close events) map to the
tray kit menu model. The worker serves the bar over the
`$XDG_RUNTIME_DIR/dominux/sni/control` socket.

## Rules

* One drain ⇒ one effect flush: `pump()` dispatches everything readable, and
  its handlers may enqueue UI work but never block.
* No `try`/`catch` as control flow; errors are values.
* Client socket I/O stays in `src/dbus/socket.js`; the built-in broker's
  listener lives in `src/dbusd/*`. No D-Bus wire code outside `src/dbus/*`
  and `src/dbusd/*`.
* Tests drive a fake transport and a fake bus; no real daemon in `jsrex test`.
