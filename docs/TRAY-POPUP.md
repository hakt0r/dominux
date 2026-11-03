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
`cairo_paint` silently draws nothing, while solid fills work), so every frame is
pushed with `XPutImage` from the drawing area's `draw` handler. A presentation
surface the exact size of the window is cached and referenced zero-copy from the
ARGB snapshot; a snapshot of any other size is never scaled or shown.

## Native ABI (`libdominux.so`)

All calls are non-blocking and return `-1` on error. The first
`dx_popup_open` or `dx_popup_prefetch` starts one detached pthread that calls `gtk_init_check` and
runs a `GMainLoop`; every other thread talks to GTK through a mutex-protected
job queue drained by `g_idle_add`.

```c
int dx_popup_open(const char *html, int x, int y, int width, int height);
int dx_popup_update(const char *html);
int dx_popup_prefetch(const char *html, int width, int height);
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
oldest is dropped on overflow. `dx_popup_close` only hides the window, releasing
the seat grab, and is safe to call twice.

## Resident popup

The window, the offscreen `WebKitWebView` and the last snapshot are built once
and survive `dx_popup_close`. Close is `gtk_widget_hide`, not destroy; only
`dx_destroy_all` (process exit, or a deliberate rebuild) frees them.

The host remembers the HTML string it rendered and the `(width, height)` it was
rendered at. `dx_popup_open` with the same document at the same size is a pure
map — `gtk_widget_show_all` plus placement — and skips
`webkit_web_view_load_html` and the snapshot request. A different document
reloads; a different size resizes the view and re-snapshots. Both windows are sized from the `width`/`height`
arguments before `gtk_widget_show_all`, so the first painted frame is already
the final size.

`dx_popup_prefetch(html, width, height)` queues a render on the GTK thread with
the window hidden: it creates the window if needed, loads the document, requests
a snapshot and stays hidden. A later open of that exact document and size is a
map. Prefetching while a popup is visible is ignored so it cannot swap the
open menu's content. The bar can prefetch the moment a tray model changes, so
the right-click is a map rather than a GTK + WebKit construction.

## One window, one height

The popup window is opened once at the **maximum menu height** (75% of the
screen) and is never resized afterwards. The page paints a content-sized card
and leaves the rest of the viewport transparent, so switching menus only swaps
the document: the window stays mapped, keeps its geometry, and the old menu
stays visible until the new snapshot lands. A click below the card misses every
`[data-action]` row and is sent as `dismiss`, which is the same path a click
outside the window takes.

The page still reports its own size; the host re-sends the unchanged geometry in
response. That keeps the native document/sequence bookkeeping intact without a
`ConfigureWindow`, and it is why a stretched menu and a short one share one
window.

Input: `button-press-event` and `motion-notify-event` on the drawing area
evaluate `window.__dominux_hit(x, y, "click" | "move")` in the offscreen view.
Those are physical coordinates; the page divides by `devicePixelRatio` because
`elementFromPoint` works in CSS pixels. Scroll events (and wheel buttons 4/5)
call `window.__dominux_scroll(delta)`, which scrolls the menu's `<main>`; the
page draws its own themed scrollbar there, never on `<body>`. Escape arrives
from the page and from a `key-press-event` handler on the popup window;
`focus-out-event` also closes.

## Alpha and rounded corners

The popup asks GTK for a depth-32 visual when dominux advertises one
(`XMatchVisualInfo(…, 32, TrueColor)`), and the blit uses the window's own
visual/depth instead of the default, so the frame keeps its alpha byte. The
server blends depth-32 drawables with `over`; depth 24 still forces alpha to
`0xff`. GTK only enables RGBA when `_NET_WM_CM_S0` has an owner, so the dominux
server owns that selection itself. If no ARGB visual exists the shim falls back
to an opaque frame (`DOMINUX_POPUP_ALPHA=0` forces that path).

`make -C projects/dominux/native` links with `pkg-config gtk+-3.0
webkit2gtk-4.1`. When that fails the shim builds with `-DDX_NO_WEBKIT` and the
seven symbols are stubs returning `-1`, so the workspace still builds on hosts
without GTK.

## `src/tray/popup.js`

```js
parse_message(text)                       // object or null, never throws
create_popup({ native = shim_native })     // one popup at a time
  .open({ document, x, y, width, height }) // handle or null
  .prefetch(document, width, height)       // Promise<boolean>
```

`prefetch` is handle-independent: it asks the native side to render a document
while hidden and resolves `true` on success, `false` when the call fails or
throws. `open` resolves to a handle (or `null` when the native call fails):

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
create_host({ registry, theme = {}, popup = create_popup(), anchor = { height: 24 },
              milli = 1000, screen = null })
  .open(id, x, y)   // Promise<id|null>
  .poll()           // Promise<message|null>, never throws
  .close()          // Promise<void>
  .open_id          // string|null
```

Two coordinate spaces meet here. The document is always in **logical CSS
pixels** (`menu_document` does not multiply by the display scale) because WebKit
renders at the session scale by itself; multiplying twice is what made every
menu twice the size at 2x. The popup window, `menu_height` and every `x`/`y`
here are **physical pixels**, so `model.width` is scaled by `milli`.

`open` renders `registry.menu(id)` with `menu_document` and places it against
the **right screen edge** (`screen.width - width`), dropping from the bar
(`y` is raised to at least `anchor.height`). Height is the content estimate,
clamped to 75% of `screen.height`; past that the page scrolls its own `<main>`.
A `size` message from the page is also clamped, so a 40-SSID network menu can
never run off the bottom. Reopening the same provider updates and moves the
existing window; the bar toggles it closed when the active tab is clicked again.

`poll` drains at most one message per call: `action` runs `registry.act(id,
action)` and re-renders the menu in place (even when the provider returns
`false`), `action: "__dismiss"` and `dismiss` close, `size` re-sends the
geometry the window was opened at (the popup never changes shape while it is
mapped).

## Live caveat

GTK needs a display. `jsrex test` covers the JS with a fake native and never
loads the shim. The snapshot/blit path was verified live on the nested dominux
display (`:81`): a menu rendered with fonts, rows, toggles and the meter, and a
real click dispatched an action and re-rendered the popup.

## Presentation, input and focus (0.7.6)

The popup is an override-redirect `_NET_WM_WINDOW_TYPE_POPUP_MENU`; i3 does not
manage it and there is no modal state to negotiate. The shim gives it the X
input focus explicitly and remembers the previously focused window.

- **Mapping is atomic.** A new document is loaded while the window stays hidden.
  The host sends the size the page reported (`{"type":"size"}`), the popup is
  resized, and only a snapshot whose pixel size matches the window is mapped.
  The window is already painted when `gtk_widget_show_all` runs, so there is no
  blank or intermediate frame, no unmap/remap, and no size jump.
- **The hidden WebView does not reflow on resize.** When a size change arrives
  the offscreen window and `WebKitWebView` are rebuilt at the new size and the
  same HTML is reloaded; the popup window and its snapshot survive, so the menu
  is never remapped. This is what makes switching between two menus of different
  heights render the new menu whole instead of a scaled old frame.
- **Focus is the dismissal mechanism.** The popup takes focus on map; a core
  `FocusOut` schedules a 60 ms check that closes the menu only if the new focus
  owner is outside the popup. Closing restores the previous focus. Escape and
  the page's `dismiss` message close directly, and a click on the bar outside a
  tab closes through the host.
- **Input bypasses GDK's XI2 path.** GDK receives button events over XI2 but
  never surfaces button 4/5 to the widget, and core `ButtonPress` is not
  selected on the popup. A second X connection therefore passive-grabs buttons
  1-5 on the popup window: button 1 runs the page hit test
  (`window.__dominux_hit`), buttons 4/5 scroll the menu's `<main>` through
  `window.__dominux_scroll`. Nothing else is grabbed, so clicks outside the
  popup still reach the bar and the application underneath.

The bar's `create_host` passes the session `milli` and the screen rectangle.
Documents stay in logical CSS pixels; the window, its right-aligned position and
its height are physical pixels, clamped to 75% of the screen.
