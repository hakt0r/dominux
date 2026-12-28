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

#include <stddef.h>
#include <stdint.h>
#include "dominux_export.h"

#define DXWL_TEXT 256

/* ABI version reported by dxwl_abi(); bumped on shared-layout changes. */
#define DXWL_ABI_VERSION 2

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
    DXWL_EV_PRESENTATION = 25,
    /* a = cursor surface id, b = client id, c = hotspot x, d = hotspot y */
    DXWL_EV_CURSOR = 26,
    /* a = surface, b = min width, c = min height */
    DXWL_EV_MIN_SIZE = 27,
    /* a = surface, b = max width, c = max height */
    DXWL_EV_MAX_SIZE = 28,
    /* a = surface, b = parent surface id or -1 */
    DXWL_EV_SET_PARENT = 29,
    /* a = surface, b = dxwl_window_action, c/d = action args */
    DXWL_EV_WINDOW_ACTION = 30,
    /* a = popup surface, b = seat id */
    DXWL_EV_POPUP_GRAB = 31,
    /* a = surface, b/c = x/y, width/height = w/h */
    DXWL_EV_WINDOW_GEOMETRY = 32,
    /* a = surface, b = buffer scale */
    DXWL_EV_BUFFER_SCALE = 33,
    /* a = surface, b = wl_output_transform value */
    DXWL_EV_BUFFER_TRANSFORM = 34,
    /* a = surface, b/c = offset x/y */
    DXWL_EV_SURFACE_OFFSET = 35,
    /* a = surface, b/c = x/y (wl_fixed), width/height = w/h (wl_fixed) */
    DXWL_EV_VIEWPORT_SOURCE = 36,
    /* a = surface, b/c = destination width/height, -1 when unset */
    DXWL_EV_VIEWPORT_DEST = 37,
    /* a = surface, b/c = x/y, width/height = w/h (surface-local) */
    DXWL_EV_DAMAGE = 38,
    /* a = surface, b/c = x/y, width/height = w/h (buffer pixels) */
    DXWL_EV_DAMAGE_BUFFER = 39,
    /* a = surface, b = region kind (0 input, 1 opaque) */
    DXWL_EV_REGION_RESET = 40,
    /* a = surface, b = region kind, c/d = x/y, width/height = w/h */
    DXWL_EV_REGION_RECT = 41,
    /* a = popup surface, b = reposition token, c/d = new x/y */
    DXWL_EV_POPUP_REPOSITION = 42,
    /* a = surface, b = acknowledged configure serial */
    DXWL_EV_ACK_CONFIGURE = 43,
    /* a = zwp_text_input_v3 id, b = surface id */
    DXWL_EV_TEXT_INPUT_ENTER = 44,
    /* a = text input id, b = surface id */
    DXWL_EV_TEXT_INPUT_LEAVE = 45,
    /* a = text input id, b = enabled, c = content hint, d = content purpose */
    DXWL_EV_TEXT_INPUT_STATE = 46,
    /* a = text input id, b/c = cursor/anchor, d = change cause; text = surrounding */
    DXWL_EV_TEXT_INPUT_SURROUND = 47,
    /* a = text input id, b/c = x/y, width/height = w/h (surface-local) */
    DXWL_EV_TEXT_INPUT_CURSOR = 48,
    /* a = text input id */
    DXWL_EV_TEXT_INPUT_DESTROY = 49,
    /* a = input method id, b = 1 available / 0 gone, c = client id */
    DXWL_EV_INPUT_METHOD = 50,
    /* a = input method id; text = commit string */
    DXWL_EV_IME_COMMIT = 51,
    /* a = input method id, b/c = cursor begin/end; text = preedit */
    DXWL_EV_IME_PREEDIT = 52,
    /* a = input method id, b/c = before/after lengths */
    DXWL_EV_IME_DELETE = 53,
    /* a = input method id, b = done count */
    DXWL_EV_IME_COMMIT_APPLIED = 54,
    /* a = grab id, b = input method id */
    DXWL_EV_IME_GRAB = 55,
    /* a = popup id, b = surface id, c = input method id */
    DXWL_EV_INPUT_POPUP = 56,
    /* a = popup id, b/c = x/y, width/height = w/h */
    DXWL_EV_INPUT_POPUP_RECT = 57,
    /* a = token object id, b = serial, c = surface id, d = seat id; text = app_id */
    DXWL_EV_ACTIVATION_TOKEN = 58,
    /* a = surface id, b = client id; text = activation token */
    DXWL_EV_ACTIVATE = 59,
    /* a = surface id, b = buffer id (or -1 for none), c = scale, d = icon id */
    DXWL_EV_TOPLEVEL_ICON = 60,
    /* a = surface id; text = icon name */
    DXWL_EV_TOPLEVEL_ICON_NAME = 61,
    /* a = inhibitor id, b = surface id (-1 when destroyed) */
    DXWL_EV_IDLE_INHIBIT = 62,
    /* a = notification id, b = timeout ms, c = kind (0 normal, 1 input) */
    DXWL_EV_IDLE_NOTIFICATION = 63,
    /* a = notification id */
    DXWL_EV_IDLE_NOTIFICATION_DEL = 64,
    /* a = panel id, b = surface id, c = kind (0 create, 1 toplevel, 2 overlay), d = output id */
    DXWL_EV_INPUT_PANEL = 65,
    /* a = virtual keyboard id, b = 1 created / 0 destroyed */
    DXWL_EV_VIRTUAL_KEYBOARD = 66,
    /* a = vk id, b = time, c = key, d = state */
    DXWL_EV_VK_KEY = 67,
    /* a = vk id, b/c/d = depressed/latched/locked, width = group */
    DXWL_EV_VK_MODS = 68,
    /* a = vk id, b = format, c = size */
    DXWL_EV_VK_KEYMAP = 69,
    /* a = text input id, b = commit serial: its pending state was applied */
    DXWL_EV_TEXT_INPUT_COMMIT = 70,
    /* a = surface, b = constraint id, c = kind (1 lock, 2 confine), d = lifetime */
    DXWL_EV_POINTER_CONSTRAINT = 71,
    /* a = constraint id, b = surface, c/d = x/y, width/height = w/h (0x0 clears) */
    DXWL_EV_CONSTRAINT_REGION = 72,
    /* a = constraint id, b = surface, c/d = x/y (wl_fixed surface-local) */
    DXWL_EV_CONSTRAINT_HINT = 73,
    /* a = constraint id, b = surface */
    DXWL_EV_CONSTRAINT_DEL = 74,
    /* a = surface, b = buffer, c = timeline id, d = point lo, width = point hi */
    DXWL_EV_SYNC_ACQUIRE = 75,
    /* a = surface, b = buffer, c = timeline id, d = point lo, width = point hi */
    DXWL_EV_SYNC_RELEASE = 76,
    /* a = offer, b = seat; text is a <=255-byte mime chunk */
    DXWL_EV_PRIMARY_OFFER = 77,
    /* a = offer */
    DXWL_EV_PRIMARY_OFFER_DONE = 78,
    /* a = offer (0 clears), b = seat */
    DXWL_EV_PRIMARY_SELECTION = 79,
    /* a = source, b = token; text = mime */
    DXWL_EV_PRIMARY_SEND = 80,
    /* a = source */
    DXWL_EV_PRIMARY_CANCELLED = 81,
    /* a = source, b = origin surface, c = icon surface or -1, d = serial;
     * width = actions bitmask, height = preferred action; text = mimes */
    DXWL_EV_DRAG_START = 82,
    /* a = drag id, b = surface or -1 for an X target, c/d = coords */
    DXWL_EV_DRAG_ENTER = 83,
    /* a = drag id, b = surface or -1 for an X target, c/d = coords */
    DXWL_EV_DRAG_MOTION = 84,
    /* a = drag id, b = surface or -1 for an X target */
    DXWL_EV_DRAG_LEAVE = 85,
    /* a = drag id, b = surface or -1 for an X target, c/d = coords */
    DXWL_EV_DRAG_DROP = 86,
    /* a = drag id, b = serial, c = actions; text = mime */
    DXWL_EV_DRAG_ACCEPT = 87,
    /* a = drag id, b = actions, c = preferred */
    DXWL_EV_DRAG_TARGET_ACTIONS = 88,
    /* a = drag id, b = action */
    DXWL_EV_DRAG_TARGET_FINISH = 89,
    /* a = drag id, b = action */
    DXWL_EV_DRAG_FINISH = 90,
    /* a = drag id */
    DXWL_EV_DRAG_CANCELLED = 91,
    /* a = seat, b = serial, c = cursor-shape enum, d = device id */
    DXWL_EV_CURSOR_SHAPE = 92,
    /* a = session, b = 0 output/1 foreign toplevel, c = source id, d = options */
    DXWL_EV_CAPTURE_SESSION = 93,
    /* a = frame, b = session, c = buffer; width/height = buffer size */
    DXWL_EV_CAPTURE_FRAME = 94,
    /* a = session */
    DXWL_EV_CAPTURE_CANCEL = 95,
    /* a = surface, b = client, c = layer, d = output */
    DXWL_EV_LAYER_CREATE = 96,
    /* a = surface, b = width, c = height */
    DXWL_EV_LAYER_SIZE = 97,
    /* a = surface, b = anchors */
    DXWL_EV_LAYER_ANCHOR = 98,
    /* a = surface, b = exclusive zone */
    DXWL_EV_LAYER_EXCLUSIVE = 99,
    /* a = surface, b = top, c = right, d = bottom, width = left */
    DXWL_EV_LAYER_MARGIN = 100,
    /* a = surface, b = layer */
    DXWL_EV_LAYER_LAYER = 101,
    /* a = surface, b = keyboard interactivity */
    DXWL_EV_LAYER_KEYBOARD = 102,
    /* a = surface */
    DXWL_EV_LAYER_MAP = 103,
    /* a = surface */
    DXWL_EV_LAYER_UNMAP = 104,
    /* a = frame, b = output, c = overlay cursor */
    DXWL_EV_SCREENCOPY_FRAME = 105,
    /* a = frame, b = buffer, c = flags */
    DXWL_EV_SCREENCOPY_COPY = 106
};

#define DXWL_REGION_INPUT 0
#define DXWL_REGION_OPAQUE 1

enum dxwl_window_action {
    DXWL_ACTION_MAXIMIZE = 1,
    DXWL_ACTION_UNSET_MAXIMIZE = 2,
    DXWL_ACTION_FULLSCREEN = 3,
    DXWL_ACTION_UNSET_FULLSCREEN = 4,
    DXWL_ACTION_MINIMIZE = 5,
    DXWL_ACTION_MOVE = 6,
    DXWL_ACTION_RESIZE = 7,
    DXWL_ACTION_SHOW_MENU = 8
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

/* DXWL_EV_ERROR sets a = protocol code, b = client id, c = object id and a
 * "client N object M: message" text tail, so the JS side can log the origin.
 * BUFFER/COMMIT carry the attach offset in c/d. */

/* The event sink: one call per transition, `user` is opaque to the host. */
typedef void (*dxwl_event_cb)(void *user, const dxwl_event *event);

/* --- lifecycle ------------------------------------------------------------ */

/* The flat ABI version; 2 for this header. */
/* Additive event/command additions keep version 2; shared layouts are frozen. */
DX_EXPORT int dxwl_abi(void);

/* Host-owned text of the most recent protocol/start error, or "". */
DX_EXPORT const char *dxwl_error(void);

/* Create the display, every global, and bind `<runtime>/<name>`. 0 on success,
 * DXWL_NO_LIB is retained for ABI compatibility, DXWL_ERR on any error. */
DX_EXPORT int dxwl_start(const char *name);

/* Install the event sink. One sink per process; a second call replaces it. */
DX_EXPORT int dxwl_subscribe(dxwl_event_cb cb, void *user);

/* The bound socket path (absolute) or "" before dxwl_start. */
DX_EXPORT const char *dxwl_socket(void);

/* The wl_event_loop fd to poll for POLLIN; -1 before start. */
DX_EXPORT int dxwl_fd(void);

/* wl_event_loop_dispatch(timeout_ms) + wl_display_flush_clients. Events raised
 * while this runs are delivered through the sink before it returns. */
DX_EXPORT int dxwl_dispatch(int32_t timeout_ms);

/* Push queued server events to the clients and close fds whose deferred
 * lifetime ends after this flush. Commands sent from the present hook
 * (frame_done, presentation feedback) run after dxwl_dispatch. */
DX_EXPORT int dxwl_flush(void);

/* Events delivered to the sink stay valid in a growable queue until the JS
 * side acknowledges them with dxwl_event_ack(count), or dxwl_stop() frees
 * them. Returns the number of events still queued. */
DX_EXPORT int dxwl_event_ack(int32_t count);

/* Total events dropped because the queue hit its cap since dxwl_start(). */
DX_EXPORT uint32_t dxwl_events_dropped(void);

DX_EXPORT void dxwl_stop(void);

/* --- server -> client ----------------------------------------------------- */

/* xdg_toplevel.configure at the X window size; the client answers with a
 * commit. `maximized`/`fullscreen` are 0/1. */
DX_EXPORT int dxwl_configure(int32_t surface, int32_t width, int32_t height, int32_t maximized, int32_t fullscreen);

/* xdg_toplevel.configure with an xdg_toplevel_state bitmask (bit i = state i)
 * and optional configure_bounds (width/height <= 0 omit it). */
DX_EXPORT int dxwl_configure_states(int32_t surface, int32_t width, int32_t height, int32_t states_mask,
                          int32_t bounds_width, int32_t bounds_height);

/* Complete a frame callback (the token came with DXWL_EV_FRAME). */
DX_EXPORT int dxwl_frame_done(int32_t surface, int32_t callback, uint32_t ms);

/* Answer a DXWL_EV_PRESENTATION feedback with wp_presentation_feedback.presented.
 * Times are nanoseconds on CLOCK_MONOTONIC; the feedback object is consumed. */
DX_EXPORT int dxwl_presentation_done(int32_t feedback, uint32_t tv_sec_hi, uint32_t tv_sec_lo, uint32_t tv_nsec,
                           uint32_t refresh, uint32_t seq_hi, uint32_t seq_lo, uint32_t flags);

/* Report a feedback as discarded (unmapped/superseded); consumes the resource. */
DX_EXPORT int dxwl_presentation_discarded(int32_t feedback);

/* Report that the feedback is for the given output via sync_output. */
DX_EXPORT int dxwl_presentation_sync_output(int32_t feedback, int32_t output_id);

/* The server consumed the buffer contents. */
DX_EXPORT int dxwl_release_buffer(int32_t buffer);

/* Copy a rectangle (in buffer pixels) of a wl_shm buffer into `dst`.
 * Returns 0 when copied, 1 when not shm, -1 when the buffer/rect is invalid. */
DX_EXPORT int dxwl_buffer_copy_rect(int32_t buffer, int32_t x, int32_t y, int32_t width, int32_t height,
                          uint8_t *dst, int32_t dst_stride);

/* The X window is gone: send xdg_toplevel.close and keep the server-side
 * resources alive until the client destroys the surface (or a bounded
 * timeout expires), so late requests are not answered with invalid objects. */
DX_EXPORT int dxwl_close_surface(int32_t surface);

/* Describe the single legacy wl_output. Call once after dxwl_start. */
DX_EXPORT int dxwl_output(int32_t width, int32_t height, int32_t scale, const char *name, const char *make, const char *model);

/* Per-head outputs. `add` creates or updates an output's mode/position and
 * integer scale/transform; `meta` sets strings and physical size; `remove`
 * retires an output from the active set. */
DX_EXPORT int dxwl_output_add(int32_t id, int32_t width, int32_t height, int32_t x, int32_t y,
                    int32_t refresh_mhz, int32_t scale, int32_t transform);
DX_EXPORT int dxwl_output_meta(int32_t id, const char *name, const char *description, const char *make,
                     const char *model, int32_t physical_width, int32_t physical_height);
/* xdg-output logical geometry for an output; sent via zxdg_output_v1. */
DX_EXPORT int dxwl_output_logical(int32_t id, int32_t x, int32_t y, int32_t width, int32_t height);
DX_EXPORT int dxwl_output_remove(int32_t id);
DX_EXPORT int dxwl_output_enter(int32_t surface, int32_t output_id);
DX_EXPORT int dxwl_output_leave(int32_t surface, int32_t output_id);

/* --- input: X -> wayland -------------------------------------------------- */

/* Key, button, motion, axis and modifier commands never broadcast: they are
 * delivered only to the client that owns the current keyboard/pointer focus,
 * and return DXWL_ERR when no focus is live (or the client is gone).
 * wl_pointer v5 events (frame/axis_source/axis_discrete) follow the pointer
 * focus; axis_value120 is sent only to pointers bound at v8 or newer. */
DX_EXPORT int dxwl_keyboard_enter(int32_t seat, int32_t surface);
DX_EXPORT int dxwl_keyboard_leave(int32_t seat, int32_t surface);
DX_EXPORT int dxwl_keyboard_key(int32_t seat, uint32_t time, uint32_t key, uint32_t pressed);
DX_EXPORT int dxwl_keyboard_modifiers(int32_t seat, uint32_t depressed, uint32_t latched, uint32_t locked, uint32_t group);
DX_EXPORT int dxwl_keyboard_repeat_info(int32_t seat, int32_t rate, int32_t delay);
DX_EXPORT int dxwl_set_keymap(const char *text, size_t len);

DX_EXPORT int dxwl_pointer_enter(int32_t seat, int32_t surface, int32_t x, int32_t y);
DX_EXPORT int dxwl_pointer_leave(int32_t seat, int32_t surface);
DX_EXPORT int dxwl_pointer_motion(int32_t seat, uint32_t time, int32_t x, int32_t y);
DX_EXPORT int dxwl_pointer_button(int32_t seat, uint32_t time, uint32_t button, uint32_t pressed);
DX_EXPORT int dxwl_pointer_axis(int32_t seat, uint32_t time, uint32_t axis, int32_t value);
DX_EXPORT int dxwl_pointer_frame(int32_t seat);
DX_EXPORT int dxwl_pointer_axis_source(int32_t seat, uint32_t source);
DX_EXPORT int dxwl_pointer_axis_value120(int32_t seat, uint32_t axis, int32_t value120);
DX_EXPORT int dxwl_pointer_axis_discrete(int32_t seat, uint32_t axis, int32_t discrete);

/* The popup's own window was destroyed server-side. */
DX_EXPORT int dxwl_popup_done(int32_t surface);

/* 1 = server-side decorations (the WM draws the frame), 2 = client-side. */
DX_EXPORT int dxwl_decoration(int32_t surface, int32_t mode);

/* Preferred fractional scale in 120ths: 120 = 1.0, 144 = 1.2, 180 = 1.5. */
DX_EXPORT int dxwl_surface_scale(int32_t surface, int32_t scale);

/* --- data (clipboard and drag) -------------------------------------------- */

/* Read the offer as `mime` into a pipe; returns the read end, or -1. The
 * caller owns the fd. */
DX_EXPORT int dxwl_data_read(int32_t offer, const char *mime);

/* Announce what this side can supply, so Wayland clients can paste from X. */
DX_EXPORT int dxwl_data_source(int32_t seat, const char *mimes);

/* Answer DXWL_EV_DATA_SEND for `token`; the host copies the bytes and writes
 * them non-blockingly, closing and freeing the token once drained (or on
 * error/client close). */
DX_EXPORT int dxwl_data_supply(int32_t token, const char *data, int32_t len);

/* Pump queued non-blocking data transfers without blocking the main loop;
 * a bounded slice is written per call. Call from the JS dispatch/present
 * tick. */
DX_EXPORT int dxwl_data_pump(void);

/* Drop a source (and its offers). */
DX_EXPORT int dxwl_data_source_destroy(int32_t source);

/* Take the selection from a Wayland offer so X clients can paste it. */
DX_EXPORT int dxwl_selection_offer(int32_t seat, int32_t offer);

/* --- primary selection ---------------------------------------------------- */

DX_EXPORT int dxwl_primary_read(int32_t offer, const char *mime);
DX_EXPORT int dxwl_primary_source(int32_t seat, const char *mimes);
DX_EXPORT int dxwl_primary_supply(int32_t token, const char *data, int32_t len);
DX_EXPORT int dxwl_primary_supply_begin(int32_t token);
DX_EXPORT int dxwl_primary_supply_chunk(int32_t token, const char *data, int32_t len);
DX_EXPORT int dxwl_primary_supply_end(int32_t token);
DX_EXPORT int dxwl_primary_pump(void);
DX_EXPORT int dxwl_primary_source_destroy(int32_t source);

/* Chunked answer to DXWL_EV_DATA_SEND (fallback remains dxwl_data_supply). */
DX_EXPORT int dxwl_data_supply_begin(int32_t token);
DX_EXPORT int dxwl_data_supply_chunk(int32_t token, const char *data, int32_t len);
DX_EXPORT int dxwl_data_supply_end(int32_t token);

/* --- drag and drop -------------------------------------------------------- */

DX_EXPORT int dxwl_drag_read(int32_t drag, const char *mime);
DX_EXPORT int dxwl_dnd_icon(int32_t drag, int32_t icon);
DX_EXPORT int dxwl_dnd_source_action(int32_t drag, int32_t action);
DX_EXPORT int dxwl_dnd_drop_performed(int32_t drag);
DX_EXPORT int dxwl_dnd_finished(int32_t drag, int32_t action);
DX_EXPORT int dxwl_dnd_cancelled(int32_t drag);
DX_EXPORT int dxwl_dnd_target_begin(int32_t drag, int32_t surface, const char *mimes);
DX_EXPORT int dxwl_dnd_target_enter(int32_t drag, int32_t surface, int32_t x, int32_t y);
DX_EXPORT int dxwl_dnd_target_motion(int32_t drag, int32_t x, int32_t y);
DX_EXPORT int dxwl_dnd_target_leave(int32_t drag);
DX_EXPORT int dxwl_dnd_target_drop(int32_t drag);

/* --- capture and optional screencopy -------------------------------------- */

DX_EXPORT int dxwl_capture_session_configure(int32_t session, int32_t width, int32_t height, int32_t transform);
DX_EXPORT int dxwl_capture_write(int32_t frame, int32_t buffer, const uint8_t *data, int32_t width, int32_t height, int32_t stride);
DX_EXPORT int dxwl_capture_damage(int32_t frame, int32_t x, int32_t y, int32_t width, int32_t height);
DX_EXPORT int dxwl_capture_ready(int32_t frame, int32_t transform);
DX_EXPORT int dxwl_capture_failed(int32_t frame, int32_t reason);
DX_EXPORT int dxwl_screencopy_buffer(int32_t frame, int32_t format, int32_t width, int32_t height, int32_t stride);
DX_EXPORT int dxwl_screencopy_write(int32_t frame, int32_t buffer, const uint8_t *data, int32_t width, int32_t height, int32_t stride);
DX_EXPORT int dxwl_screencopy_damage(int32_t frame, int32_t x, int32_t y, int32_t width, int32_t height);
DX_EXPORT int dxwl_screencopy_ready(int32_t frame);
DX_EXPORT int dxwl_screencopy_failed(int32_t frame);

/* --- layer shell ---------------------------------------------------------- */

DX_EXPORT int dxwl_layer_configure(int32_t surface, int32_t width, int32_t height);

/* --- buffers -------------------------------------------------------------- */

/* Copy a wl_shm buffer into `dst` (ARGB8888 rows, `dst_stride` bytes each).
 * Returns 0 when copied, 1 when the buffer is not shm (use dxwl_buffer_fd),
 * -1 when the buffer is gone. */
DX_EXPORT int dxwl_buffer_copy(int32_t buffer, uint8_t *dst, int32_t dst_stride);

/* A copy of a dmabuf buffer's first plane; ownership of `fd` stays with the host. */
DX_EXPORT int dxwl_buffer_fd(int32_t buffer, int32_t *width, int32_t *height, int32_t *stride, uint32_t *format, int32_t *fd);

/* --- text input / input method -------------------------------------------- */

/* Deliver compositor-side IME edits to a zwp_text_input_v3 object. `preedit`
 * and `commit_string` send their event; `done` applies the pending batch with
 * the object's current commit serial. */
DX_EXPORT int dxwl_text_input_preedit(int32_t input, const char *text, int32_t cursor_begin, int32_t cursor_end);
DX_EXPORT int dxwl_text_input_commit_string(int32_t input, const char *text);
DX_EXPORT int dxwl_text_input_delete_surrounding(int32_t input, uint32_t before_length, uint32_t after_length);
DX_EXPORT int dxwl_text_input_done(int32_t input);

/* Drive a zwp_input_method_v2 object with the focused text input's state. */
DX_EXPORT int dxwl_input_method_activate(int32_t method);
DX_EXPORT int dxwl_input_method_deactivate(int32_t method);
DX_EXPORT int dxwl_input_method_surrounding_text(int32_t method, const char *text, uint32_t cursor, uint32_t anchor);
DX_EXPORT int dxwl_input_method_text_change_cause(int32_t method, uint32_t cause);
DX_EXPORT int dxwl_input_method_content_type(int32_t method, uint32_t hint, uint32_t purpose);
DX_EXPORT int dxwl_input_method_done(int32_t method);

/* Send a text rectangle to a zwp_input_popup_surface_v2 object. */
DX_EXPORT int dxwl_input_popup_rect(int32_t popup, int32_t x, int32_t y, int32_t width, int32_t height);

/* --- pointer constraints, relative pointer, gestures ----------------------- */

/* Activate (1) or deactivate (0) a zwp_locked_pointer_v1 / zwp_confined_pointer_v1.
 * Deactivating a oneshot constraint makes it defunct; activating it again fails. */
DX_EXPORT int dxwl_pointer_constraint_activate(int32_t constraint, int32_t active);

/* wp_relative_pointer_v1.relative_motion; deltas are wl_fixed_t and time is ms. */
DX_EXPORT int dxwl_relative_motion(int32_t seat, uint32_t time_ms, int32_t dx_fixed, int32_t dy_fixed,
                         int32_t dx_unaccel_fixed, int32_t dy_unaccel_fixed);

/* zwp_pointer_gestures_v1 swipe, pinch and hold events (fixed-point deltas). */
DX_EXPORT int dxwl_gesture_swipe_begin(int32_t seat, uint32_t time_ms, int32_t fingers);
DX_EXPORT int dxwl_gesture_swipe_update(int32_t seat, uint32_t time_ms, int32_t dx_fixed, int32_t dy_fixed);
DX_EXPORT int dxwl_gesture_swipe_end(int32_t seat, uint32_t time_ms, int32_t cancelled);
DX_EXPORT int dxwl_gesture_pinch_begin(int32_t seat, uint32_t time_ms, int32_t fingers);
DX_EXPORT int dxwl_gesture_pinch_update(int32_t seat, uint32_t time_ms, int32_t dx_fixed, int32_t dy_fixed,
                              int32_t scale_fixed, int32_t rotation_fixed);
DX_EXPORT int dxwl_gesture_pinch_end(int32_t seat, uint32_t time_ms, int32_t cancelled);
DX_EXPORT int dxwl_gesture_hold_begin(int32_t seat, uint32_t time_ms, int32_t fingers);
DX_EXPORT int dxwl_gesture_hold_end(int32_t seat, uint32_t time_ms, int32_t cancelled);

/* --- touch ----------------------------------------------------------------- */

DX_EXPORT int dxwl_touch_down(int32_t seat, int32_t surface, uint32_t time_ms, int32_t id, int32_t x, int32_t y);
DX_EXPORT int dxwl_touch_motion(int32_t seat, uint32_t time_ms, int32_t id, int32_t x, int32_t y);
DX_EXPORT int dxwl_touch_up(int32_t seat, uint32_t time_ms, int32_t id);
DX_EXPORT int dxwl_touch_frame(int32_t seat);
DX_EXPORT int dxwl_touch_cancel(int32_t seat);

/* Update wl_seat.capabilities and broadcast hotplug to every bound seat
 * resource. Removing touch cancels active touch points. */
DX_EXPORT int dxwl_seat_capabilities(int32_t seat, uint32_t caps);

/* --- dmabuf maturity and explicit sync ------------------------------------- */

/* Number of dmabuf planes on a buffer (1 for packed formats, more for NV12/P010). */
DX_EXPORT int dxwl_buffer_plane_count(int32_t buffer);

/* Write 28 bytes for plane `plane` into `dst`: width, height, stride, format,
 * fd (dup, caller closes), modifier_hi, modifier_lo (all little-endian i32).
 * Returns 0 when written, -1 when the buffer/plane is invalid. */
DX_EXPORT int dxwl_buffer_plane_info(int32_t buffer, int32_t plane, uint8_t *dst, int32_t size);

/* Replace the dmabuf feedback table. `spec` lines are "format modifier" or
 * "format modifier_hi modifier_lo" (decimal or 0x hex); blank lines and #
 * comments are skipped. Negative major/minor keeps the current main device. */
DX_EXPORT int dxwl_dmabuf_config(const char *spec, int32_t device_major, int32_t device_minor);
DX_EXPORT int dxwl_dmabuf_device(int32_t device_major, int32_t device_minor);
DX_EXPORT int dxwl_dmabuf_reset(void);
DX_EXPORT int dxwl_dmabuf_format(uint32_t format, uint32_t modifier_hi, uint32_t modifier_lo);

/* The DRM device fd used to signal explicit-sync release points (dup'd). */
DX_EXPORT int dxwl_syncobj_device(int32_t fd);

/* --- idle ---------------------------------------------------------------- */

DX_EXPORT int dxwl_idle_notification_idled(int32_t notification);
DX_EXPORT int dxwl_idle_notification_resumed(int32_t notification);

#endif
