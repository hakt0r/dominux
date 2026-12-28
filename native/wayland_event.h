#ifndef DOMINUX_WAYLAND_EVENT_H
#define DOMINUX_WAYLAND_EVENT_H
#include <stdint.h>
#define DXWL_TEXT 256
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
#endif
