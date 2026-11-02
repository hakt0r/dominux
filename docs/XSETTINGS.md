# XSETTINGS — the server-owned settings manager

`src/server/xsettings.js` publishes a `_XSETTINGS_S0` selection so GTK 3/4, Qt 5/6
and Electron toolkits see a live UI scale and re-lay-out instead of only reading
`Xft.dpi` from the resource database at startup. The payload is written whenever
the scale changes; no client has to poll.

## API

```js
import { create_xsettings } from './server/xsettings.js'

const xsettings = create_xsettings({ state })       // state = the server state record
xsettings.apply({ milli: 1500, dpi: 144 })          // -> boolean
xsettings.bytes({ milli: 1500, dpi: 144 })          // -> Uint8Array
```

| Member | Contract |
| --- | --- |
| `apply(scale)` | Ensures the settings window, selection, properties and notifications, then returns `true` when `milli`/`dpi` differ from the previous call, `false` on a repeat or when `state` is unusable. The serial advances on **every** call, changed or not. |
| `bytes(scale)` | Builds the payload for the current serial. Takes no state and never touches the server; safe to call before the first `apply`. |
| `create_xsettings([{ state }])` | No module state. Two managers on one state find the same window because it is marked in `state.resources`. `apply` with a missing/garbage state is a no-op returning `false`. |

`milli` is the canonical scale unit (`1500` = 1.5x), matching `src/display.js`.
Missing or non-finite fields fall back to `1000`/`96`, so garbage input never
throws.

## Wire payload

Header, 12 bytes:

| Offset | Size | Field |
| --- | --- | --- |
| 0 | 1 | byte order (`0` = LSBFirst) |
| 1 | 1 | unused (`0`) |
| 2 | 2 | pad (`0`) |
| 4 | 4 | `serial`, u32 LE, one per `apply` |
| 8 | 4 | `n_settings` |

Each setting starts 4-byte aligned:

| Size | Field |
| --- | --- |
| 1 | type (`0` integer, `1` string) |
| 1 | pad |
| 2 | name length, u16 LE |
| `pad4(n)` | name bytes, NUL padded |
| 4 | setting serial, u32 LE (same as the payload serial) |
| 4 | integer value u32 LE, or string length u32 LE |
| `pad4(len)` | string bytes, NUL padded (strings only) |

The manager writes these in this exact order:

| Name | Type | Value |
| --- | --- | --- |
| `Gdk/WindowScalingFactor` | int | `round(milli / 1000)` |
| `Gdk/UnscaledDPI` | int | `96 * 1024` |
| `Xft/DPI` | int | `round(dpi * 1024)` |
| `Xft/Antialias` | int | `1` |
| `Xft/Hinting` | int | `1` |
| `Xft/HintStyle` | string | `hintslight` |
| `Xft/RGBA` | string | `rgb` |
| `Gtk/CursorThemeSize` | int | `round(24 * milli / 1000)` |

The payload is always little-endian; the byte-order field describes it, not the
requesting client's setup byte order.

## Server objects

On the first `apply` the manager adds one plain record to `state.resources`:

- `type: 'window'`, 1x1, `overrideRedirect: true`, `mapped: false`,
  `mapState: Unmapped`, `owner: 0`, parented to the root but **not** pushed into
  the root's `children`, so it never appears in the X window tree.
- id is the first free id from `0x101` upward. The record is marked
  `xsettings: true`, which is how later calls (and a second manager) reuse it.
- `_XSETTINGS_S0` is interned and written through `selections.set_owner`, with
  `state.time` as the ownership timestamp.
- `_XSETTINGS_SETTINGS` is interned and stored on that window with
  `change_property(state, window, atom, atom, 8, payload, 0)`.
- Every client whose `eventMasks` on the window includes
  `PropertyChangeMask` (`1 << 22`) gets one `PropertyNotify` for
  `_XSETTINGS_SETTINGS` per `apply`, through `notify_property` — the same path
  `core/properties.js` uses. Clients without the mask get nothing.

The root window's `RESOURCE_MANAGER` property is rewritten on every `apply` as
the 8-bit `STRING` `Xft.dpi:\t<dpi>\n`, so `xrdb -query` and Xlib clients agree
with XSETTINGS. A `PropertyNotify` is sent for it as well, for clients watching
the root.

## Wiring

Nothing else in the tree calls this yet. The one hook needed, in `src/main.js`
right after `install_extensions(state)`:

```js
import { display_path, read_display } from './display.js'
import { create_xsettings } from './server/xsettings.js'

const scale = await read_display(display_path())
state.scale = scale
state.xsettings = create_xsettings({ state })
state.xsettings.apply(scale)
```

Keeping the manager on `state.xsettings` lets whatever changes the scale later
call `state.xsettings.apply(new_scale)`. If the hook belongs in `serve` instead,
the same three lines go at the top of `src/server/loop.js`'s `serve`, before the
`try`.

## Deliberate limits

- The server takes the selection without sending a `SelectionClear` to a
  previous owner. It does this at startup, before clients connect; a second
  XSETTINGS daemon started later will simply take the selection back.
- One window and one serial per manager instance; a manager created after
  another manager finds the window but starts its serial at `0`.
- `apply` is not guarded against a state that is partly torn down mid-call; it
  only rejects a state missing `resources`, `selections`, `screen` or `atoms`.
