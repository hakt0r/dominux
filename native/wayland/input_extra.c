#include "internal.h"

/* --- zwp_relative_pointer_v1 ---------------------------------------------- */

struct dxwl_relative_pointer_manager_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*get_relative_pointer)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                 struct wl_resource *pointer);
};

struct dxwl_relative_pointer_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};

void relative_pointer_destroyed(struct wl_resource *resource)
{
    struct dxwl_relative_pointer *entry = wl_resource_get_user_data(resource);
    struct dxwl_relative_pointer **link = &host.relative_pointers;

    if (entry == NULL)
        return;
    while (*link != NULL && *link != entry)
        link = &(*link)->next;
    if (*link != NULL)
        *link = entry->next;
    free(entry);
}

void relative_pointer_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct dxwl_relative_pointer_impl relative_pointer_implementation = {
    .destroy = relative_pointer_destroy,
};

void relative_manager_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void relative_manager_get(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                 struct wl_resource *pointer)
{
    struct dxwl_relative_pointer *entry;

    if (!pointer_resource_valid(client, pointer)) {
        post_error(resource, 0, "invalid wl_pointer");
        return;
    }
    entry = calloc(1, sizeof(*entry));
    if (entry == NULL)
        return;
    entry->id = host.next_relative_pointer++;
    entry->client = client;
    entry->pointer_id = (int32_t)wl_resource_get_id(pointer);
    entry->resource = wl_resource_create(client, &dxwl_relative_pointer_v1_interface, 1, id);
    if (entry->resource == NULL) {
        free(entry);
        return;
    }
    wl_resource_set_implementation(entry->resource, &relative_pointer_implementation, entry,
                                   relative_pointer_destroyed);
    entry->next = host.relative_pointers;
    host.relative_pointers = entry;
}

static const struct dxwl_relative_pointer_manager_impl relative_manager_implementation = {
    .destroy = relative_manager_destroy,
    .get_relative_pointer = relative_manager_get,
};

void bind_relative_pointer_manager(struct wl_client *client, void *data, uint32_t version,
                                          uint32_t id)
{
    struct wl_resource *resource;

    UNUSED(data);
    if (version > 1)
        version = 1;
    resource = wl_resource_create(client, &dxwl_relative_pointer_manager_v1_interface, (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &relative_manager_implementation, NULL, NULL);
}

int dxwl_relative_motion(int32_t seat_id, uint32_t time_ms, int32_t dx_fixed, int32_t dy_fixed,
                         int32_t dx_unaccel_fixed, int32_t dy_unaccel_fixed)
{
    struct dxwl_relative_pointer *entry;
    uint64_t utime = (uint64_t)time_ms * 1000u;
    int32_t focus;

    if (seat_id != host.seat.id)
        return DXWL_ERR;
    focus = host.seat.pointer_focus;
    if (focus <= 0)
        return DXWL_ERR;
    for (entry = host.relative_pointers; entry != NULL; entry = entry->next) {
        if (!resource_matches_focus(entry->resource, focus))
            continue;
        wl_resource_post_event(entry->resource, 0, (uint32_t)(utime >> 32), (uint32_t)utime,
                            dx_fixed, dy_fixed, dx_unaccel_fixed, dy_unaccel_fixed);
    }
    return DXWL_OK;
}

/* --- zwp_pointer_gestures_v1 ---------------------------------------------- */

struct dxwl_pointer_gestures_impl {
    void (*get_swipe_gesture)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                              struct wl_resource *pointer);
    void (*get_pinch_gesture)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                              struct wl_resource *pointer);
    void (*release)(struct wl_client *client, struct wl_resource *resource);
    void (*get_hold_gesture)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                             struct wl_resource *pointer);
};

struct dxwl_gesture_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};

void gesture_destroyed(struct wl_resource *resource)
{
    struct dxwl_gesture *gesture = wl_resource_get_user_data(resource);
    struct dxwl_gesture **link = &host.gestures;

    if (gesture == NULL)
        return;
    while (*link != NULL && *link != gesture)
        link = &(*link)->next;
    if (*link != NULL)
        *link = gesture->next;
    free(gesture);
}

void gesture_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct dxwl_gesture_impl gesture_implementation = {
    .destroy = gesture_destroy,
};

void gesture_create(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                           struct wl_resource *pointer, int kind)
{
    struct dxwl_gesture *entry;
    const struct wl_interface *iface;

    if (!pointer_resource_valid(client, pointer)) {
        post_error(resource, 0, "invalid wl_pointer");
        return;
    }
    entry = calloc(1, sizeof(*entry));
    if (entry == NULL)
        return;
    entry->id = host.next_gesture++;
    entry->client = client;
    entry->kind = kind;
    entry->pointer_id = (int32_t)wl_resource_get_id(pointer);
    iface = kind == DXWL_GESTURE_SWIPE ? &dxwl_pointer_gesture_swipe_v1_interface :
            kind == DXWL_GESTURE_PINCH ? &dxwl_pointer_gesture_pinch_v1_interface :
                                        &dxwl_pointer_gesture_hold_v1_interface;
    {
        int version = wl_resource_get_version(resource);

        if (version < 1)
            version = 1;
        if (version > 3)
            version = 3;
        entry->resource = wl_resource_create(client, iface, version, id);
    }
    if (entry->resource == NULL) {
        free(entry);
        return;
    }
    wl_resource_set_implementation(entry->resource, &gesture_implementation, entry, gesture_destroyed);
    entry->next = host.gestures;
    host.gestures = entry;
}

void gestures_get_swipe(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                               struct wl_resource *pointer)
{
    gesture_create(client, resource, id, pointer, DXWL_GESTURE_SWIPE);
}

void gestures_get_pinch(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                               struct wl_resource *pointer)
{
    gesture_create(client, resource, id, pointer, DXWL_GESTURE_PINCH);
}

void gestures_get_hold(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                              struct wl_resource *pointer)
{
    gesture_create(client, resource, id, pointer, DXWL_GESTURE_HOLD);
}

void gestures_release(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct dxwl_pointer_gestures_impl gestures_implementation = {
    .get_swipe_gesture = gestures_get_swipe,
    .get_pinch_gesture = gestures_get_pinch,
    .release = gestures_release,
    .get_hold_gesture = gestures_get_hold,
};

void bind_pointer_gestures(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource;

    UNUSED(data);
    if (version > 3)
        version = 3;
    resource = wl_resource_create(client, &dxwl_pointer_gestures_v1_interface, (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &gestures_implementation, NULL, NULL);
}

struct dxwl_surface *gesture_focus_surface(int32_t seat_id)
{
    if (seat_id != host.seat.id || host.seat.pointer_focus <= 0)
        return NULL;
    return find_surface(host.seat.pointer_focus_surface);
}

int gesture_begin(int32_t seat_id, uint32_t time_ms, int32_t fingers, int kind)
{
    struct dxwl_surface *surface = gesture_focus_surface(seat_id);
    struct dxwl_gesture *gesture;
    uint32_t serial;

    if (surface == NULL)
        return DXWL_ERR;
    serial = wl_display_next_serial(host.display);
    for (gesture = host.gestures; gesture != NULL; gesture = gesture->next) {
        if (gesture->kind != kind || !resource_matches_focus(gesture->resource, host.seat.pointer_focus))
            continue;
        wl_resource_post_event(gesture->resource, 0, serial, time_ms, surface->resource, fingers);
    }
    return DXWL_OK;
}

int gesture_update(int32_t seat_id, uint32_t time_ms, int32_t dx_fixed, int32_t dy_fixed,
                          int32_t scale_fixed, int32_t rotation_fixed, int kind)
{
    struct dxwl_surface *surface = gesture_focus_surface(seat_id);
    struct dxwl_gesture *gesture;

    if (surface == NULL)
        return DXWL_ERR;
    for (gesture = host.gestures; gesture != NULL; gesture = gesture->next) {
        if (gesture->kind != kind || !resource_matches_focus(gesture->resource, host.seat.pointer_focus))
            continue;
        if (kind == DXWL_GESTURE_PINCH)
            wl_resource_post_event(gesture->resource, 1, time_ms, dx_fixed, dy_fixed, scale_fixed,
                                rotation_fixed);
        else
            wl_resource_post_event(gesture->resource, 1, time_ms, dx_fixed, dy_fixed);
    }
    return DXWL_OK;
}

int gesture_end(int32_t seat_id, uint32_t time_ms, int32_t cancelled, int kind)
{
    struct dxwl_surface *surface = gesture_focus_surface(seat_id);
    struct dxwl_gesture *gesture;
    uint32_t serial;

    if (surface == NULL)
        return DXWL_ERR;
    serial = wl_display_next_serial(host.display);
    for (gesture = host.gestures; gesture != NULL; gesture = gesture->next) {
        if (gesture->kind != kind || !resource_matches_focus(gesture->resource, host.seat.pointer_focus))
            continue;
        wl_resource_post_event(gesture->resource, kind == DXWL_GESTURE_HOLD ? 1u : 2u, serial, time_ms,
                            cancelled);
    }
    return DXWL_OK;
}

int dxwl_gesture_swipe_begin(int32_t seat, uint32_t time_ms, int32_t fingers)
{
    return gesture_begin(seat, time_ms, fingers, DXWL_GESTURE_SWIPE);
}

int dxwl_gesture_swipe_update(int32_t seat, uint32_t time_ms, int32_t dx_fixed, int32_t dy_fixed)
{
    return gesture_update(seat, time_ms, dx_fixed, dy_fixed, 0, 0, DXWL_GESTURE_SWIPE);
}

int dxwl_gesture_swipe_end(int32_t seat, uint32_t time_ms, int32_t cancelled)
{
    return gesture_end(seat, time_ms, cancelled, DXWL_GESTURE_SWIPE);
}

int dxwl_gesture_pinch_begin(int32_t seat, uint32_t time_ms, int32_t fingers)
{
    return gesture_begin(seat, time_ms, fingers, DXWL_GESTURE_PINCH);
}

int dxwl_gesture_pinch_update(int32_t seat, uint32_t time_ms, int32_t dx_fixed, int32_t dy_fixed,
                              int32_t scale_fixed, int32_t rotation_fixed)
{
    return gesture_update(seat, time_ms, dx_fixed, dy_fixed, scale_fixed, rotation_fixed,
                          DXWL_GESTURE_PINCH);
}

int dxwl_gesture_pinch_end(int32_t seat, uint32_t time_ms, int32_t cancelled)
{
    return gesture_end(seat, time_ms, cancelled, DXWL_GESTURE_PINCH);
}

int dxwl_gesture_hold_begin(int32_t seat, uint32_t time_ms, int32_t fingers)
{
    return gesture_begin(seat, time_ms, fingers, DXWL_GESTURE_HOLD);
}

int dxwl_gesture_hold_end(int32_t seat, uint32_t time_ms, int32_t cancelled)
{
    return gesture_end(seat, time_ms, cancelled, DXWL_GESTURE_HOLD);
}

