#include "internal.h"

/* --- input ---------------------------------------------------------------- */

static const int32_t DRAG_BUTTON_LEFT = 272;

static struct dxwl_drag *active_source_drag(void)
{
    struct dxwl_drag *drag;

    for (drag = host.drags; drag != NULL; drag = drag->next)
        if (drag->source_id > 0)
            return drag;
    return NULL;
}

static void drag_emit_enter(struct dxwl_drag *drag, int32_t surface, int32_t x, int32_t y)
{
    drag->hover_surface = surface;
    emit_event4(DXWL_EV_DRAG_ENTER, drag->id, surface, x, y);
}

static void drag_emit_motion(struct dxwl_drag *drag, int32_t surface, int32_t x, int32_t y)
{
    if (surface > 0 && drag->hover_surface != surface)
        drag_emit_enter(drag, surface, x, y);
    drag->hover_surface = surface;
    emit_event4(DXWL_EV_DRAG_MOTION, drag->id, surface, x, y);
}

int dxwl_set_keymap(const char *text, size_t len)
{
    struct dxwl_keyboard *keyboard;
    char *copy;

    if (text == NULL || len == 0)
        return DXWL_ERR;
    copy = malloc(len);
    if (copy == NULL)
        return DXWL_ERR;
    memcpy(copy, text, len);
    free(host.seat.keymap);
    host.seat.keymap = copy;
    host.seat.keymap_len = len;
    for (keyboard = host.seat.keyboards; keyboard != NULL; keyboard = keyboard->next)
        send_keymap(keyboard);
    text_input_keymap_changed();
    return DXWL_OK;
}

int dxwl_keyboard_enter(int32_t seat_id, int32_t surface_id)
{
    struct dxwl_surface *surface = find_surface(surface_id);
    struct wl_array keys;
    struct dxwl_keyboard *keyboard;
    int32_t client_id;
    uint32_t serial;

    if (seat_id != host.seat.id || surface == NULL)
        return DXWL_ERR;
    client_id = surface_client_id(surface);
    if (client_id <= 0)
        return DXWL_ERR;
    host.seat.keyboard_focus = client_id;
    host.seat.keyboard_focus_surface = surface->id;
    serial = wl_display_next_serial(host.display);
    memset(&keys, 0, sizeof(keys));
    for (keyboard = host.seat.keyboards; keyboard != NULL; keyboard = keyboard->next) {
        if (resource_matches_focus(keyboard->resource, client_id))
            wl_keyboard_send_enter(keyboard->resource, serial, surface->resource, &keys);
    }
    text_input_surface_enter(surface);
    return DXWL_OK;
}

int dxwl_keyboard_leave(int32_t seat_id, int32_t surface_id)
{
    struct dxwl_surface *surface = find_surface(surface_id);
    struct dxwl_keyboard *keyboard;
    int32_t client_id;
    uint32_t serial;

    if (seat_id != host.seat.id || surface == NULL)
        return DXWL_ERR;
    client_id = surface_client_id(surface);
    if (host.seat.keyboard_focus != client_id && host.seat.keyboard_focus_surface != surface_id)
        return DXWL_ERR;
    serial = wl_display_next_serial(host.display);
    for (keyboard = host.seat.keyboards; keyboard != NULL; keyboard = keyboard->next) {
        if (resource_matches_focus(keyboard->resource, client_id))
            wl_keyboard_send_leave(keyboard->resource, serial, surface->resource);
    }
    text_input_surface_leave(surface, 1);
    if (host.seat.keyboard_focus_surface == surface_id || host.seat.keyboard_focus == client_id) {
        host.seat.keyboard_focus = 0;
        host.seat.keyboard_focus_surface = 0;
    }
    return DXWL_OK;
}

int dxwl_keyboard_key(int32_t seat_id, uint32_t time, uint32_t key, uint32_t pressed)
{
    struct dxwl_keyboard *keyboard;
    struct dxwl_ime_grab *grab;
    uint32_t serial;
    uint32_t state = pressed ? WL_KEYBOARD_KEY_STATE_PRESSED : WL_KEYBOARD_KEY_STATE_RELEASED;
    int32_t focus;

    if (seat_id != host.seat.id)
        return DXWL_ERR;
    if (any_ime_grab()) {
        serial = wl_display_next_serial(host.display);
        for (grab = host.ime_grabs; grab != NULL; grab = grab->next)
            if (grab->resource != NULL && grab->method != NULL)
                wl_resource_post_event(grab->resource, 1, serial, time, key, state);
        return DXWL_OK;
    }
    focus = host.seat.keyboard_focus;
    if (focus <= 0)
        return DXWL_ERR;
    serial = wl_display_next_serial(host.display);
    for (keyboard = host.seat.keyboards; keyboard != NULL; keyboard = keyboard->next) {
        if (resource_matches_focus(keyboard->resource, focus))
            wl_keyboard_send_key(keyboard->resource, serial, time, key, state);
    }
    return DXWL_OK;
}

int dxwl_keyboard_modifiers(int32_t seat_id, uint32_t depressed, uint32_t latched, uint32_t locked,
                            uint32_t group)
{
    struct dxwl_keyboard *keyboard;
    struct dxwl_ime_grab *grab;
    uint32_t serial;
    int32_t focus;

    if (seat_id != host.seat.id)
        return DXWL_ERR;
    focus = host.seat.keyboard_focus;
    if (focus <= 0)
        return DXWL_ERR;
    serial = wl_display_next_serial(host.display);
    if (any_ime_grab()) {
        for (grab = host.ime_grabs; grab != NULL; grab = grab->next)
            if (grab->resource != NULL && grab->method != NULL)
                wl_resource_post_event(grab->resource, 2, serial, depressed, latched, locked, group);
        return DXWL_OK;
    }
    for (keyboard = host.seat.keyboards; keyboard != NULL; keyboard = keyboard->next) {
        if (resource_matches_focus(keyboard->resource, focus))
            wl_keyboard_send_modifiers(keyboard->resource, serial, depressed, latched, locked, group);
    }
    return DXWL_OK;
}

int dxwl_keyboard_repeat_info(int32_t seat_id, int32_t rate, int32_t delay)
{
    struct dxwl_keyboard *keyboard;

    if (seat_id != host.seat.id || rate < 0 || delay < 0)
        return DXWL_ERR;
    host.seat.repeat_rate = rate;
    host.seat.repeat_delay = delay;
    host.seat.has_repeat_info = 1;
    for (keyboard = host.seat.keyboards; keyboard != NULL; keyboard = keyboard->next) {
        if (wl_resource_get_version(keyboard->resource) < WL_KEYBOARD_REPEAT_INFO_SINCE_VERSION)
            continue;
        wl_keyboard_send_repeat_info(keyboard->resource, rate, delay);
    }
    {
        struct dxwl_ime_grab *grab;

        for (grab = host.ime_grabs; grab != NULL; grab = grab->next)
            ime_grab_send_repeat(grab);
    }
    return DXWL_OK;
}

int dxwl_pointer_enter(int32_t seat_id, int32_t surface_id, int32_t x, int32_t y)
{
    struct dxwl_surface *surface = find_surface(surface_id);
    struct dxwl_pointer *pointer;
    int32_t client_id;
    uint32_t serial;

    if (seat_id != host.seat.id || surface == NULL)
        return DXWL_ERR;
    client_id = surface_client_id(surface);
    if (client_id <= 0)
        return DXWL_ERR;
    host.seat.pointer_focus = client_id;
    host.seat.pointer_focus_surface = surface->id;
    host.seat.pointer_x = x;
    host.seat.pointer_y = y;
    serial = wl_display_next_serial(host.display);
    for (pointer = host.seat.pointers; pointer != NULL; pointer = pointer->next) {
        if (resource_matches_focus(pointer->resource, client_id))
            wl_pointer_send_enter(pointer->resource, serial, surface->resource,
                                  wl_fixed_from_int(x), wl_fixed_from_int(y));
    }
    {
        struct dxwl_drag *drag = active_source_drag();

        if (drag != NULL && drag->hover_surface != surface->id)
            drag_emit_enter(drag, surface->id, x, y);
    }
    return DXWL_OK;
}

int dxwl_pointer_leave(int32_t seat_id, int32_t surface_id)
{
    struct dxwl_surface *surface = find_surface(surface_id);
    struct dxwl_pointer *pointer;
    int32_t client_id;
    uint32_t serial;

    if (seat_id != host.seat.id || surface == NULL)
        return DXWL_ERR;
    client_id = surface_client_id(surface);
    if (host.seat.pointer_focus != client_id && host.seat.pointer_focus_surface != surface_id)
        return DXWL_ERR;
    serial = wl_display_next_serial(host.display);
    for (pointer = host.seat.pointers; pointer != NULL; pointer = pointer->next) {
        if (!resource_matches_focus(pointer->resource, client_id))
            continue;
        wl_pointer_send_leave(pointer->resource, serial, surface->resource);
        if (wl_resource_get_version(pointer->resource) >= WL_POINTER_FRAME_SINCE_VERSION)
            wl_pointer_send_frame(pointer->resource);
    }
    constraint_pointer_leave(surface_id);
    {
        struct dxwl_drag *drag = active_source_drag();

        if (drag != NULL && drag->hover_surface == surface->id) {
            drag->hover_surface = 0;
            emit_event4(DXWL_EV_DRAG_LEAVE, drag->id, surface->id,
                        host.seat.pointer_x, host.seat.pointer_y);
        }
    }
    if (host.seat.pointer_focus_surface == surface_id || host.seat.pointer_focus == client_id) {
        host.seat.pointer_focus = 0;
        host.seat.pointer_focus_surface = 0;
    }
    return DXWL_OK;
}

int dxwl_pointer_motion(int32_t seat_id, uint32_t time, int32_t x, int32_t y)
{
    struct dxwl_pointer *pointer;
    int32_t focus;

    if (seat_id != host.seat.id)
        return DXWL_ERR;
    host.seat.pointer_x = x;
    host.seat.pointer_y = y;
    focus = host.seat.pointer_focus;
    {
        struct dxwl_drag *drag = active_source_drag();

        if (drag != NULL)
            drag_emit_motion(drag, focus > 0 ? host.seat.pointer_focus_surface : -1, x, y);
    }
    if (focus <= 0)
        return DXWL_ERR;
    for (pointer = host.seat.pointers; pointer != NULL; pointer = pointer->next) {
        if (resource_matches_focus(pointer->resource, focus))
            wl_pointer_send_motion(pointer->resource, time, wl_fixed_from_int(x), wl_fixed_from_int(y));
    }
    return DXWL_OK;
}

int dxwl_pointer_button(int32_t seat_id, uint32_t time, uint32_t button, uint32_t pressed)
{
    struct dxwl_pointer *pointer;
    uint32_t serial;
    uint32_t state = pressed ? WL_POINTER_BUTTON_STATE_PRESSED : WL_POINTER_BUTTON_STATE_RELEASED;
    int32_t focus;

    if (seat_id != host.seat.id)
        return DXWL_ERR;
    focus = host.seat.pointer_focus;
    if (!pressed && button == (uint32_t)DRAG_BUTTON_LEFT) {
        struct dxwl_drag *drag = active_source_drag();

        if (drag != NULL && drag->hover_surface != 0)
            emit_event4(DXWL_EV_DRAG_DROP, drag->id, drag->hover_surface,
                        host.seat.pointer_x, host.seat.pointer_y);
    }
    if (focus <= 0)
        return DXWL_ERR;
    serial = wl_display_next_serial(host.display);
    for (pointer = host.seat.pointers; pointer != NULL; pointer = pointer->next) {
        if (resource_matches_focus(pointer->resource, focus))
            wl_pointer_send_button(pointer->resource, serial, time, button, state);
    }
    return DXWL_OK;
}

int dxwl_pointer_axis(int32_t seat_id, uint32_t time, uint32_t axis, int32_t value)
{
    struct dxwl_pointer *pointer;
    int32_t focus;

    if (seat_id != host.seat.id || axis > WL_POINTER_AXIS_HORIZONTAL_SCROLL)
        return DXWL_ERR;
    focus = host.seat.pointer_focus;
    if (focus <= 0)
        return DXWL_ERR;
    for (pointer = host.seat.pointers; pointer != NULL; pointer = pointer->next) {
        if (resource_matches_focus(pointer->resource, focus))
            wl_pointer_send_axis(pointer->resource, time, axis, wl_fixed_from_int(value));
    }
    return DXWL_OK;
}

int dxwl_pointer_frame(int32_t seat_id)
{
    struct dxwl_pointer *pointer;
    int32_t focus;

    if (seat_id != host.seat.id)
        return DXWL_ERR;
    focus = host.seat.pointer_focus;
    if (focus <= 0)
        return DXWL_ERR;
    for (pointer = host.seat.pointers; pointer != NULL; pointer = pointer->next) {
        if (!resource_matches_focus(pointer->resource, focus))
            continue;
        if (wl_resource_get_version(pointer->resource) < WL_POINTER_FRAME_SINCE_VERSION)
            continue;
        wl_pointer_send_frame(pointer->resource);
    }
    return DXWL_OK;
}

int dxwl_pointer_axis_source(int32_t seat_id, uint32_t source)
{
    struct dxwl_pointer *pointer;
    int32_t focus;

    if (seat_id != host.seat.id || source > WL_POINTER_AXIS_SOURCE_WHEEL_TILT)
        return DXWL_ERR;
    focus = host.seat.pointer_focus;
    if (focus <= 0)
        return DXWL_ERR;
    for (pointer = host.seat.pointers; pointer != NULL; pointer = pointer->next) {
        int version;

        if (!resource_matches_focus(pointer->resource, focus))
            continue;
        version = wl_resource_get_version(pointer->resource);
        if (version < WL_POINTER_AXIS_SOURCE_SINCE_VERSION)
            continue;
        if (source == WL_POINTER_AXIS_SOURCE_WHEEL_TILT && version < 6)
            continue;
        wl_pointer_send_axis_source(pointer->resource, source);
    }
    return DXWL_OK;
}

int dxwl_pointer_axis_value120(int32_t seat_id, uint32_t axis, int32_t value120)
{
    struct dxwl_pointer *pointer;
    int32_t focus;

    if (seat_id != host.seat.id || axis > WL_POINTER_AXIS_HORIZONTAL_SCROLL)
        return DXWL_ERR;
    focus = host.seat.pointer_focus;
    if (focus <= 0)
        return DXWL_ERR;
    for (pointer = host.seat.pointers; pointer != NULL; pointer = pointer->next) {
        if (!resource_matches_focus(pointer->resource, focus))
            continue;
        if (wl_resource_get_version(pointer->resource) < WL_POINTER_AXIS_VALUE120_SINCE_VERSION)
            continue;
        wl_pointer_send_axis_value120(pointer->resource, axis, value120);
    }
    return DXWL_OK;
}

int dxwl_pointer_axis_discrete(int32_t seat_id, uint32_t axis, int32_t discrete)
{
    struct dxwl_pointer *pointer;
    int32_t focus;

    if (seat_id != host.seat.id || axis > WL_POINTER_AXIS_HORIZONTAL_SCROLL)
        return DXWL_ERR;
    focus = host.seat.pointer_focus;
    if (focus <= 0)
        return DXWL_ERR;
    for (pointer = host.seat.pointers; pointer != NULL; pointer = pointer->next) {
        if (!resource_matches_focus(pointer->resource, focus))
            continue;
        if (wl_resource_get_version(pointer->resource) < WL_POINTER_AXIS_DISCRETE_SINCE_VERSION)
            continue;
        wl_pointer_send_axis_discrete(pointer->resource, axis, discrete);
    }
    return DXWL_OK;
}

