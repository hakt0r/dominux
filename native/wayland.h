/*
 * wayland.h — the ABI between the C Wayland host and the dominux server's JS.
 *
 * The host owns the wl_display. It reports requests by calling a JS-provided
 * function pointer (`lib.callback` in rt:ffi) with one `dxwl_event` per
 * transition. Deliveries are queued by rt:ffi and run when the JS side drains
 * them, so a handler may call back into the runtime freely. Commands travel the
 * other way as plain functions.
 */
#ifndef DOMINUX_WAYLAND_H
#define DOMINUX_WAYLAND_H

#include <stdint.h>

#define DXWL_TEXT 256

/* Return codes. A command aimed at an object the client destroyed is -1. */
#define DXWL_OK 0
#define DXWL_ERR (-1)
#define DXWL_NO_LIB (-2)
#define DXWL_EMPTY 0

enum dxwl_event_type {
    DXWL_EV_CLIENT_ADD = 1,
    DXWL_EV_CLIENT_DEL = 2,
    DXWL_EV_SEAT = 3,
    DXWL_EV_SURFACE_NEW = 4,
    DXWL_EV_SURFACE_DEL = 5,
    DXWL_EV_TOPLEVEL = 6,
    DXWL_EV_TITLE = 7,
    DXWL_EV_BUFFER = 8,
    DXWL_EV_COMMIT = 9,
    DXWL_EV_FRAME = 10,
    DXWL_EV_BUFFER_GONE = 11,
    DXWL_EV_POINTER = 12,
    DXWL_EV_KEYBOARD = 13,
    DXWL_EV_PING = 14,
    DXWL_EV_ERROR = 15,
    /* a = child surface, b = parent surface */
    DXWL_EV_SUBSURFACE = 16,
    /* a = surface, c = x, d = y (parent coordinates) */
    DXWL_EV_SUBSURFACE_PLACE = 17,
    /* a = popup surface, b = parent surface, c = x, d = y */
    DXWL_EV_POPUP = 18,
    /* a = popup surface: the client dismissed it */
    DXWL_EV_POPUP_DONE = 19,
    /* a = offer id, b = seat; text = mime types, one per line */
    DXWL_EV_DATA_OFFER = 20,
    /* a = offer id: the list above is complete */
    DXWL_EV_DATA_OFFER_DONE = 21,
    /* a = offer id the client put on the selection */
    DXWL_EV_SELECTION = 22,
    /* a = source id, b = token; text = mime type — answer with dxwl_data_supply */
    DXWL_EV_DATA_SEND = 23,
    /* a = source id: the client no longer wants it */
    DXWL_EV_DATA_CANCELLED = 24,
    /* a = surface id, b = wp_presentation_feedback id */
    DXWL_EV_PRESENTATION = 25
};

typedef struct {
    int32_t type;
    int32_t a;
    int32_t b;
    int32_t c;
    int32_t d;
    uint32_t width;
    uint32_t height;
    uint32_t stride;
    uint32_t format;
    int32_t fd; /* -1, or owned by the receiver once the event is returned */
    char text[DXWL_TEXT];
} dxwl_event;

/* The event sink: one call per transition, `user` is opaque to the host. */
typedef void (*dxwl_event_cb)(void *user, const dxwl_event *event);

/* --- lifecycle ------------------------------------------------------------ */

/* Create the display, every global, and bind `<runtime>/<name>`. 0 on success,
 * DXWL_NO_LIB when libwayland-server is unavailable, DXWL_ERR on any error. */
int dxwl_start(const char *name);

/* Install the event sink. One sink per process; a second call replaces it. */
int dxwl_subscribe(dxwl_event_cb cb, void *user);

/* The bound socket path (absolute) or "" before dxwl_start. */
const char *dxwl_socket(void);

/* The wl_event_loop fd to poll for POLLIN; -1 before start. */
int dxwl_fd(void);

/* wl_event_loop_dispatch(timeout_ms) + wl_display_flush_clients. Events raised
 * while this runs are delivered through the sink before it returns. */
int dxwl_dispatch(int32_t timeout_ms);

/* Push queued server events to the clients. Commands sent from the present
 * hook (frame_done, presentation feedback) run after dxwl_dispatch. */
int dxwl_flush(void);

void dxwl_stop(void);

/* --- server -> client ----------------------------------------------------- */

/* xdg_toplevel.configure at the X window size; the client answers with a
 * commit. `maximized`/`fullscreen` are 0/1. */
int dxwl_configure(int32_t surface, int32_t width, int32_t height, int32_t maximized, int32_t fullscreen);

/* Complete a frame callback (the token came with DXWL_EV_FRAME). */
int dxwl_frame_done(int32_t surface, int32_t callback, uint32_t ms);

/* Answer a DXWL_EV_PRESENTATION feedback with wp_presentation_feedback.presented.
 * Times are nanoseconds on CLOCK_MONOTONIC; the feedback object is consumed. */
int dxwl_presentation_done(int32_t feedback, uint32_t tv_sec_hi, uint32_t tv_sec_lo, uint32_t tv_nsec,
                           uint32_t refresh, uint32_t seq_hi, uint32_t seq_lo, uint32_t flags);

/* The server consumed the buffer contents. */
int dxwl_release_buffer(int32_t buffer);

/* The X window is gone: send xdg_toplevel.close and drop the surface. */
int dxwl_close_surface(int32_t surface);

/* Describe the single wl_output. Call once after dxwl_start. */
int dxwl_output(int32_t width, int32_t height, int32_t scale, const char *name, const char *make, const char *model);

/* --- input: X -> wayland -------------------------------------------------- */

int dxwl_keyboard_enter(int32_t seat, int32_t surface);
int dxwl_keyboard_leave(int32_t seat, int32_t surface);
int dxwl_keyboard_key(int32_t seat, uint32_t time, uint32_t key, uint32_t pressed);
int dxwl_keyboard_modifiers(int32_t seat, uint32_t depressed, uint32_t latched, uint32_t locked, uint32_t group);

int dxwl_pointer_enter(int32_t seat, int32_t surface, int32_t x, int32_t y);
int dxwl_pointer_leave(int32_t seat, int32_t surface);
int dxwl_pointer_motion(int32_t seat, uint32_t time, int32_t x, int32_t y);
int dxwl_pointer_button(int32_t seat, uint32_t time, uint32_t button, uint32_t pressed);
int dxwl_pointer_axis(int32_t seat, uint32_t time, uint32_t axis, int32_t value);

/* The popup's own window was destroyed server-side. */
int dxwl_popup_done(int32_t surface);

/* 1 = server-side decorations (the WM draws the frame), 2 = client-side. */
int dxwl_decoration(int32_t surface, int32_t mode);

/* Preferred fractional scale in 120ths: 120 = 1.0, 144 = 1.2, 180 = 1.5. */
int dxwl_surface_scale(int32_t surface, int32_t scale);

/* --- data (clipboard and drag) -------------------------------------------- */

/* Read the offer as `mime` into a pipe; returns the read end, or -1. The
 * caller owns the fd. */
int dxwl_data_read(int32_t offer, const char *mime);

/* Announce what this side can supply, so Wayland clients can paste from X. */
int dxwl_data_source(int32_t seat, const char *mimes);

/* Answer DXWL_EV_DATA_SEND for `token`; the host writes it into the client's
 * fd and frees the token. */
int dxwl_data_supply(int32_t token, const char *data, int32_t len);

/* Drop a source (and its offers). */
int dxwl_data_source_destroy(int32_t source);

/* Take the selection from a Wayland offer so X clients can paste it. */
int dxwl_selection_offer(int32_t seat, int32_t offer);

/* --- buffers -------------------------------------------------------------- */

/* Copy a wl_shm buffer into `dst` (ARGB8888 rows, `dst_stride` bytes each).
 * Returns 0 when copied, 1 when the buffer is not shm (use dxwl_buffer_fd),
 * -1 when the buffer is gone. */
int dxwl_buffer_copy(int32_t buffer, uint8_t *dst, int32_t dst_stride);

/* A dmabuf buffer's first plane; ownership of `fd` stays with the host. */
int dxwl_buffer_fd(int32_t buffer, int32_t *width, int32_t *height, int32_t *stride, uint32_t *format, int32_t *fd);

#endif
