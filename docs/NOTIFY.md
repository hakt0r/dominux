# NOTIFY — the freedesktop notification service

`src/notify` owns `org.freedesktop.Notifications` on
`/org/freedesktop/Notifications`. It is a plain `src/dbus` client: the bus does
the wire, the model keeps the stack, and the toast is one WebKit document
rendered through the tray popup.

```
src/dbus/bus.js                 method_call ─┐        ┌─ method_return
                                            ▼        │
src/notify/service.js    ── queue ──▶  src/notify/model.js
        │                                       │
        └── toast_document ──▶ src/tray/popup.js (snapshot host)
```

## Service

```js
create_notifications({
  bus,                                  // a connected src/dbus bus
  open_popup = () => create_popup(),     // popup adapter factory
  theme = {},                            // bar/theme.js overrides
  now = Date.now,
  display = { width: 1920, height: 1080 },
}) -> Object.freeze({ start, pump, stop })
```

| Member | Contract |
| --- | --- |
| `start()` | `request_name('org.freedesktop.Notifications', 0)` then subscribes to method calls. Resolves `{ code }` (`1` owned, `4` already ours). Any other code — a taken name, a missing bus — resolves `{ code: 3 }` and leaves the service **inert**. |
| `pump(at = now())` | Expires due notifications, handles one popup message, and re-renders when the top notification (or its remaining seconds) changed. Returns the number of notifications expired. Never blocks and never throws. |
| `stop()` | Unsubscribes, releases the name when owned, closes the toast. |

Call `await service.start()` once at session start, `service.pump(now)` once per
bar tick (fire and forget is fine), and `service.stop()` at shutdown.

Degradation is part of the contract: a failed name keeps the service quiet, and
a missing or failing popup (`open()` → `null`) leaves the queue alive — `Notify`
still answers and later notifications still queue.

## D-Bus surface

| Member | Signature | Reply / signal |
| --- | --- | --- |
| `Notify` | `ussssasa{sv}i` | `u` — notification id |
| `CloseNotification` | `u` | empty; emits `NotificationClosed(id, 2)` |
| `GetCapabilities` | — | `as` |
| `GetServerInformation` | — | `(ssss)` |
| `NotificationClosed` | — | signal `uu` |
| `ActionInvoked` | — | signal `us` |

Capabilities: `body`, `body-markup`, `actions`, `icon-static`, `persistence`,
`replace`. Server information: `dominux`, `dominux`, `0.5`, `1.2`.

Inbound calls are matched with
`bus.on({ type: 'method_call', path, interface }, handler)`; replies go out with
`bus.send({ type: 'method_return', destination: sender, replySerial, signature, body })`
and errors with `type: 'error'` + `errorName`. This mirrors the bus contract in
[`DBUS.md`](./DBUS.md).

## Model (`model.js`)

Pure: no bus, no popup, no clock. Every mutator returns the signal records the
service must emit.

```js
create_model({ default_timeout = 5000, start_id = 1 })
  .add(raw, at)        // -> notification; replaces by raw.replaces_id, in place
  .close(id, reason)   // -> [NotificationClosed]
  .invoke(id, key)     // -> [ActionInvoked] or [NotificationClosed] on body click
  .expire(at)          // -> [NotificationClosed, reason 1] for every due record
  .get(id) / .list() / .top() / .size
```

* The stack is newest-first; `replaces_id` keeps the record's id and position.
* `expire_timeout`: `0` → the 5000 ms server default, `< 0` → never, `> 0` →
  milliseconds from arrival.
* `body` markup is sanitised on the way in. Only `<b> <i> <u> <a href>` survive;
  every other tag is dropped (inner text kept), all text is escaped, and
  `javascript:`/`data:`/`vbscript:` hrefs lose the href. Storing sanitised
  markup is why the kit can emit the body without escaping it again.
* `invoke(id, '')` — a body click — invokes the first `default` action, or
  closes with reason 2 when the notification has none.

## Presentation (`kit.js` + `pump`)

`toast_document(notification, theme)` renders one self-contained document in the
tray kit's language: `--panel` background, 1px `--border`, the mono font stack,
app name, escaped summary, sanitised body and one button per non-`default`
action. The page reports `{ type: 'action', action }` on a button, an empty
action on a body click, and `{ type: 'dismiss' }` on Escape.

`pump` opens the newest notification with `create_popup()` at the top-right of
`display`: `x = display.width - width - 12`, `y = 12` (plus the stack offset).
A newer notification closes the old toast and opens a new one; the same toast is
updated in place when its remaining time changes. `__dismiss` and `dismiss`
close with reason 2; expiry with reason 1.

The [`src/bar/theme.js`](../src/bar/theme.js) defaults are reused; pass a `theme`
override to restyle the toast without touching the tray menus.

## Tests

`tests/notify.test.js` drives a fake bus (records `request_name`, `on`, `emit`,
`send`) and a fake popup (captures documents, injects page messages). It covers
ids and replacement, timeout/default/never expiry, close and action signals,
capabilities, markup sanitising, hostile-summary escaping, top-right placement,
newer-notification replacement, the taken-name path and popup failures. No real
daemon and no WebKit are involved.
