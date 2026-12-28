# TRAY-POPUP — the WebKit menu popup

Menus, toasts and the notification centre render one HTML document through an
offscreen WebKitGTK popup in `libdominux-popup.so.1`:

```
kit.menu_document(model, theme)          one self-contained HTML document
        │  window.webkit.messageHandlers.dominux.postMessage(JSON)
        ▼
libdominux-popup.so.1 (native/popup/)    offscreen WebKit render → snapshot/frame
        │  dx_popup_poll / dx_popup_frame
        ▼
src/tray/popup.js → src/tray/frames.js   message parsing, one-popup rule, frame pipe
        │  src/x11p/frames.js
        ▼
bar GPU presenter → popup surface         snapshot presented on the bar's output
```

`libdominux-popup.so.1` is loaded lazily by `src/backend/popup.js`
(`dx_popup_*`); it is not linked into `libdominux.so.1`. A host without GTK 3 /
WebKitGTK 4.1 reports `-1` from every call, so menus and notifications still
work without a visible popup.

## Why snapshot-and-blit

WebKit's on-screen compositor needs EGL/GLX. dominux provides no GL for GTK, so
a mapped WebKitWebView stays blank. `webkit_web_view_get_snapshot()` is
renderer-agnostic and renders the page on the same display; the popup captures
the snapshot, announces a frame and the bar presents it on its `x11p`
presenter (DRI3/Present when available, banded PutImage otherwise).

## Native ABI (`libdominux-popup.so.1`)

Every call is non-blocking and returns `-1` on error; the GTK thread is created
by the first `dx_popup_open`/`dx_popup_prefetch`.

```c
int dx_popup_open(const char *html, int x, int y, int width, int height);
int dx_popup_update(const char *html);
int dx_popup_prefetch(const char *html, int width, int height);
int dx_popup_move(int x, int y, int width, int height);
int dx_popup_eval(const char *script);
int dx_popup_grab(int enable);
int dx_popup_show(void);
int dx_popup_close(void);
int dx_popup_poll(char *buffer, int capacity);
int dx_popup_frame(char *buffer, int capacity, char *meta);
int dx_popup_alive(void);
int dx_popup_abi(void);
```

The mapped window is an override-redirect `GTK_WINDOW_POPUP` using a depth-32
ARGB visual when the X server advertises one; the `WebKitWebView` lives in a
`GtkOffscreenWindow` sized to the menu, realized but never mapped. Snapshots
are sequence-numbered so the newest layout wins, and a blank or stale snapshot
is retried instead of shown. `dx_popup_poll` copies one page message (8 KiB
slots, oldest dropped) and `dx_popup_close` hides the window; a resident popup
reuses its window and document across opens.

## JS adapter (`src/tray/popup.js`)

```js
create_popup({ native = shim_native, device, frames })
  .open({ document, x, y, width, height })
  .update(document)
  .move({ x, y, width, height })
  .poll()
  .close()
```

`open` owns the one-popup rule, places the popup against the clicked panel's
output rect, and presents each accepted `frame` message through the frame pipe
(`src/tray/frames.js`): 28-byte metadata (`window`, geometry, stride, depth,
seq, top) plus pixels, uploaded only once per sequence and rejected when the
geometry differs from the requested rect. `prefetch` warms a document while
hidden. The popup closes on Escape, focus loss or an outside click; the page
reports `action` with `fields`, `dismiss`, `scroll` and `key` messages.

## Tests

`tests/tray-popup.test.js` drives the document/native seam with a fake native
and frame presenter; no X server, GTK or WebKit runs in `jsrex test`.
