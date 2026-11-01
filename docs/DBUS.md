# DBUS — a JS client, the notification service and tray items

The session starts `dbus-daemon --session --address unix:path=<runtime>/bus` and
exports `DBUS_SESSION_BUS_ADDRESS`; every dominux child inherits it. This is the
JS side of that bus.

```
                 src/dbus (core)                     consumers
  socket ─▶ auth ─▶ message ─▶ connection ─▶ bus ─┬─▶ src/notify   org.freedesktop.Notifications
                                                  ├─▶ src/tray/sni org.kde.StatusNotifierWatcher
                                                  └─▶ future: NM/BlueZ/UPower instead of nmcli
```

## Layering

| File | Responsibility |
| --- | --- |
| `src/dbus/address.js` | `DBUS_SESSION_BUS_ADDRESS` → `{ transport: 'unix', path }` |
| `src/dbus/codec.js` | signature parse, align, marshal/unmarshal one value or a whole body |
| `src/dbus/message.js` | header fields, framing (`message_length`), build/parse |
| `src/dbus/auth.js` | SASL `EXTERNAL` + `BEGIN` over the socket |
| `src/dbus/socket.js` | the `rt:ffi` transport: `connect_unix`, `send`, `recv`, `poll` |
| `src/dbus/bus.js` | serials, pending calls, signal matches, name ownership, `pump` |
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
| `h` | `number` (fd index; passing fds is out of scope) |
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
const bus = await connect({ address = env('DBUS_SESSION_BUS_ADDRESS'), transport })
// bus.unique_name, bus.connected
```

| Member | Contract |
| --- | --- |
| `call({ destination, path, interface, member, signature = '', body = [], timeout = 5000 })` | `Promise<body \| Error>`; the promise settles from the bus's own `pump`, so **calls pump while they wait**. An error reply becomes an `Error` with `name` = the D-Bus error name. |
| `send(fields)` | next serial, fire and forget |
| `emit({ path, interface, member, signature, body, destination = null })` | a `signal` message |
| `on(rule, handler)` | subscribe; `rule` = `{ type = 'signal', sender, interface, member, path, path_namespace }` or a raw match string. Returns an unsubscribe function. `handler` gets `{ sender, path, interface, member, signature, body, serial }`. |
| `pump({ timeout = 0 })` | deliver every message already readable (and one blocking `timeout` wait when non-zero); returns the count. The bar calls it once per tick. |
| `request_name(name, flags = 0)` / `release_name(name)` | `Promise<{ code }>` (1 primary owner, 2 in queue, 3 exists, 4 already owner) |
| `get_property({ destination, path, interface, name })` | `Promise<value \| Error>` via `org.freedesktop.DBus.Properties.Get` |
| `set_property(...)`, `get_all_properties(...)` | same shape |
| `close()` | release the socket; pending calls reject with an `Error`. |

Every method that can fail resolves with an `Error` value — nothing throws
across the module boundary except programmer errors (bad signature).

`connect()` is also the address parser: `unix:path=/x` is the only transport
(the session always uses it); an unsupported address is an `Error`.

## Notification service (`src/notify`)

Owns `org.freedesktop.Notifications` on `/org/freedesktop/Notifications` and
implements the freedesktop spec:

* `Notify(app_name, replaces_id, app_icon, summary, body, actions, hints,
  expire_timeout)` → `u32` id;
* `CloseNotification(u32)`, `GetCapabilities() → as`,
  `GetServerInformation() → (ssss)`;
* emits `NotificationClosed(id, reason)` and `ActionInvoked(id, key)`.

Queued as a stack (newest first), replaced by `replaces_id`, expired by
`expire_timeout` (0 = server default, negative = never). The presentation is a
WebKit toast document rendered by the snapshot host (`src/tray/popup.js`); with
no host the service still owns the name and keeps the queue.

## Tray items (`src/tray/sni`)

Owns `org.kde.StatusNotifierWatcher` on `/StatusNotifierWatcher`:
`RegisterStatusNotifierItem`, `RegisterStatusNotifierHost`,
`RegisteredStatusNotifierItems`, `IsStatusNotifierHostRegistered`,
`ProtocolVersion`, plus `StatusNotifierItemRegistered/Unregistered` signals.

Each registered item exposes `{ id, title, status, icon, menu }` where `icon`
is `{ width, height, rgba }` (`width*height*4` straight RGBA bytes decoded from
`IconPixmap`), or `null` with the `IconName` kept for the fallback glyph. Left
click → `Activate(x, y)`, middle → `SecondaryActivate`, right → the
`com.canonical.dbusmenu` layout mapped to the tray kit's menu model, with
`Event(id, 'clicked', …)` on selection.

## Rules

* One drain ⇒ one effect flush: `pump()` dispatches everything readable, and
  its handlers may enqueue UI work but never block.
* No `try`/`catch` as control flow; errors are values.
* No socket I/O outside `src/dbus/socket.js` and no D-Bus wire code outside
  `src/dbus/*`.
* Tests drive a fake transport and a fake bus; no real daemon in `jsrex test`.
