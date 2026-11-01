# TRAY-POPUP — the WebKit menu popup

Three pieces, from the page down:

```
kit.menu_document(model, theme)        one HTML document (src/tray/kit.js)
        │  window.webkit.messageHandlers.dominux.postMessage(JSON)
        ▼
libdominux.so (native/dominux_shim.c)  offscreen WebKit render → snapshot → blit
        │  dx_popup_poll
        ▼
src/tray/popup.js → src/tray/host.js   message parsing, registry dispatch
```

## Why snapshot-and-blit

WebKit's on-screen compositor needs EGL/GLX. dominux's own X server has no GL,
so a mapped WebKitWebView stays blank (CPU-forcing env vars do not help).
`webkit_web_view_get_snapshot()` is renderer-agnostic and renders the page
correctly on the same display, so the popup renders offscreen and blits the
snapshot.

The blit itself uses `XPutImage`, not cairo. dominux's server does not paint
pixmap sources through XRender `Composite` (`cairo_set_source_surface` +
`cairo_paint` silently draws nothing, while solid fills work), so each frame
is composited on the CPU over `#12121d` and pushed with `XPutImage` in a
low-priority idle after GTK's own frame.

## Native ABI (`libdominux.so`)

All calls are non-blocking and return `-1` on error. The first
`dx_popup_open` starts one detached pthread that calls `gtk_init_check` and
runs a `GMainLoop`; every other thread talks to GTK through a mutex-protected
job queue drained by `g_idle_add`.

```c
int dx_popup_open(const char *html, int x, int y, int width, int height);
int dx_popup_update(const char *html);
int dx_popup_move(int x, int y, int width, int height);
int dx_popup_close(void);
int dx_popup_poll(char *buffer, int capacity);
int dx_popup_alive(void);
```

The mapped popup is a `GTK_WINDOW_POPUP` (undecorated, keep-above, skip
taskbar/pager, `#12121d`) holding a `GtkDrawingArea`. The `WebKitWebView` lives
in a `GtkOffscreenWindow` sized to the menu, realized but never mapped.

On `load-changed == WEBKIT_LOAD_FINISHED`, after every `dx_popup_update` and
after every resize, the host requests a snapshot; each request carries a
sequence number and a snapshot that finishes after a newer request is
destroyed, so the newest frame wins. `dx_popup_move` resizes both windows and
re-snapshots.

`dx_popup_poll` copies one message into `buffer` and returns its length, `0`
when none is pending, `-1` on error. Messages are bounded at 16 × 8 KiB; the
oldest is dropped on overflow. `dx_popup_close` destroys both windows but keeps
the thread and GTK alive, and is safe to call twice.

Input: `button-press-event` and `motion-notify-event` on the drawing area
evaluate `window.__dominux_hit(x, y, "click" | "move")` in the offscreen view.
The page finds the row under the point and posts the usual `action`/`dismiss`
messages. Escape arrives from the page and from a `key-press-event` handler on
the popup window; `focus-out-event` also closes.

`make -C projects/dominux/native` links with `pkg-config gtk+-3.0
webkit2gtk-4.1`. When that fails the shim builds with `-DDX_NO_WEBKIT` and the
six symbols are stubs returning `-1`, so the workspace still builds on hosts
without GTK.

## `src/tray/popup.js`

```js
parse_message(text)                       // object or null, never throws
create_popup({ native = shim_native })     // one popup at a time
```

`open({ document, x, y, width, height })` resolves to a handle (or `null` when
the native call fails):

| Member | Meaning |
| --- | --- |
| `update(document)` | swap the page HTML in place |
| `move({ x, y, width, height })` | reposition and resize |
| `poll()` | one page message as an object, or `null` |
| `close()` | tear the window down; idempotent |

The default `native` adapter lazily loads the shim, allocates one reusable
8 KiB poll buffer and exposes `open/update/move/close/poll/alive`. Tests pass a
fake with the same shape.

## `src/tray/host.js`

```js
create_host({ registry, theme = {}, popup = create_popup(), anchor = { height: 24 } })
  .open(id, x, y)   // Promise<id|null>
  .poll()           // Promise<message|null>, never throws
  .close()          // Promise<void>
  .open_id          // string|null
```

`open` renders `registry.menu(id)` with `menu_document`, places it at
`(x, y)` (raised to at least `anchor.height`), widths the window from
`model.width` and seeds its height from `HEADER_HEIGHT` + rows. `x` is clamped
to `anchor.width` when that is given. Reopening the same provider updates and
moves the existing window instead of creating a new one; opening another id
closes the old popup first; a provider with no menu closes the popup.

`poll` drains at most one message per call: `action` runs `registry.act(id,
action)` and re-renders the menu in place (even when the provider returns
`false`), `action: "__dismiss"` and `dismiss` close, `size` resizes the window
(the page reports its real height right after render, which corrects the
initial estimate).

## Live caveat

GTK needs a display. `jsrex test` covers the JS with a fake native and never
loads the shim. The snapshot/blit path was verified live on the nested dominux
display (`:81`): a menu rendered with fonts, rows, toggles and the meter, and a
real click dispatched an action and re-rendered the popup.
