#ifndef DOMINUX_POPUP_H
#define DOMINUX_POPUP_H
#include "../dominux_export.h"

#ifdef __cplusplus
extern "C" {
#endif
/* WebKitGTK popup (GTK3 + WebKit2GTK 4.1), built as the optional
   libdominux-popup.so.1. Every call is non-blocking and returns -1 on error;
   the GTK work happens on a dedicated thread created by the first dx_popup_open. `html` is a full document.
   dx_popup_poll copies one JSON message from the page into `buffer` and
   returns its length, 0 when no message is pending, -1 on error. Messages are
   bounded (8 KiB each, oldest dropped); the ring is drained one per call.
   dx_popup_alive returns 1 while a popup is open. dx_popup_close may be called
   twice. dx_popup_event_fd returns the library-owned eventfd that becomes
   readable whenever a page message is queued; the caller must never close it.
   dx_popup_abi returns the ABI version (1). */
DX_EXPORT int dx_popup_open(const char *html, int x, int y, int width, int height);
DX_EXPORT int dx_popup_update(const char *html);
DX_EXPORT int dx_popup_prefetch(const char *html, int width, int height);
DX_EXPORT int dx_popup_move(int x, int y, int width, int height);
DX_EXPORT int dx_popup_eval(const char *script);
DX_EXPORT int dx_popup_grab(int enable);
DX_EXPORT int dx_popup_show(void);
DX_EXPORT int dx_popup_close(void);
DX_EXPORT int dx_popup_poll(char *buffer, int capacity);
DX_EXPORT int dx_popup_frame(char *buffer, int capacity, char *meta);
DX_EXPORT int dx_popup_alive(void);
DX_EXPORT int dx_popup_event_fd(void);
DX_EXPORT int dx_popup_fd(void);
DX_EXPORT int dx_popup_abi(void);
#ifdef __cplusplus
}
#endif
#endif
