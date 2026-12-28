#include "internal.h"

/* --- wl_seat, wl_keyboard, wl_pointer ------------------------------------- */

void keyboard_destroyed(struct wl_resource *resource)
{
    struct dxwl_keyboard *keyboard = wl_resource_get_user_data(resource);
    struct dxwl_keyboard **link = &host.seat.keyboards;

    if (keyboard == NULL)
        return;
    while (*link != NULL && *link != keyboard)
        link = &(*link)->next;
    if (*link != NULL)
        *link = keyboard->next;
    free(keyboard);
}

void keyboard_release(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct wl_keyboard_interface keyboard_implementation = {
    .release = keyboard_release,
};

void pointer_destroyed(struct wl_resource *resource)
{
    struct dxwl_pointer *pointer = wl_resource_get_user_data(resource);
    struct dxwl_pointer **link = &host.seat.pointers;

    if (pointer == NULL)
        return;
    while (*link != NULL && *link != pointer)
        link = &(*link)->next;
    if (*link != NULL)
        *link = pointer->next;
    free(pointer);
}

void pointer_set_cursor(struct wl_client *client, struct wl_resource *resource,
                               uint32_t serial, struct wl_resource *surface_resource, int32_t x, int32_t y)
{
    struct dxwl_surface *surface = surface_resource == NULL ? NULL :
                                  wl_resource_get_user_data(surface_resource);

    UNUSED(serial);
    UNUSED(resource);
    if (surface_resource == NULL) {
        emit_event4(DXWL_EV_CURSOR, -1, client_id_for(client), 0, 0);
        return;
    }
    if (surface == NULL)
        return;
    if (wl_resource_get_client(surface_resource) != client)
        return;
    if (surface->xdg_surface != NULL || surface->subsurface != NULL ||
        surface->popup != NULL || surface->parent >= 0)
        return;
    surface->cursor_role = 1;
    emit_event4(DXWL_EV_CURSOR, surface->id, surface_client_id(surface), x, y);
}

void pointer_release(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct wl_pointer_interface pointer_implementation = {
    .set_cursor = pointer_set_cursor,
    .release = pointer_release,
};

void seat_get_pointer(struct wl_client *client, struct wl_resource *resource, uint32_t id)
{
    struct dxwl_pointer *pointer = calloc(1, sizeof(*pointer));

    if (pointer == NULL)
        return;
    pointer->resource = wl_resource_create(client, &wl_pointer_interface,
                                           wl_resource_get_version(resource), id);
    if (pointer->resource == NULL) {
        free(pointer);
        return;
    }
    wl_resource_set_implementation(pointer->resource, &pointer_implementation, pointer,
                                   pointer_destroyed);
    pointer->next = host.seat.pointers;
    host.seat.pointers = pointer;
    emit_event(DXWL_EV_POINTER, host.seat.id, 0);
}

void send_keymap(struct dxwl_keyboard *keyboard)
{
    void *map;
    int fd;
    int sent;

    if (host.seat.keymap == NULL || host.seat.keymap_len == 0)
        return;
    fd = memfd_create("dominux-keymap", MFD_CLOEXEC);
    if (fd < 0)
        return;
    if (ftruncate(fd, (off_t)host.seat.keymap_len) != 0) {
        close(fd);
        return;
    }
    map = mmap(NULL, host.seat.keymap_len, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (map == MAP_FAILED) {
        close(fd);
        return;
    }
    memcpy(map, host.seat.keymap, host.seat.keymap_len);
    munmap(map, host.seat.keymap_len);
    if (post_client_fd(fd, &sent) != 0) {
        close(fd);
        return;
    }
    close(fd);
    wl_keyboard_send_keymap(keyboard->resource, WL_KEYBOARD_KEYMAP_FORMAT_XKB_V1, sent,
                            (uint32_t)host.seat.keymap_len);
    defer_close(sent);
}

void seat_get_keyboard(struct wl_client *client, struct wl_resource *resource, uint32_t id)
{
    struct dxwl_keyboard *keyboard = calloc(1, sizeof(*keyboard));

    if (keyboard == NULL)
        return;
    keyboard->resource = wl_resource_create(client, &wl_keyboard_interface,
                                            wl_resource_get_version(resource), id);
    if (keyboard->resource == NULL) {
        free(keyboard);
        return;
    }
    wl_resource_set_implementation(keyboard->resource, &keyboard_implementation, keyboard,
                                   keyboard_destroyed);
    keyboard->next = host.seat.keyboards;
    host.seat.keyboards = keyboard;
    send_keymap(keyboard);
    if (host.seat.has_repeat_info &&
        wl_resource_get_version(keyboard->resource) >= WL_KEYBOARD_REPEAT_INFO_SINCE_VERSION)
        wl_keyboard_send_repeat_info(keyboard->resource, host.seat.repeat_rate,
                                     host.seat.repeat_delay);
    emit_event(DXWL_EV_KEYBOARD, host.seat.id, 0);
}

void touch_destroyed(struct wl_resource *resource)
{
    struct dxwl_touch *touch = wl_resource_get_user_data(resource);
    struct dxwl_touch **link = &host.seat.touches;

    if (touch == NULL)
        return;
    while (*link != NULL && *link != touch)
        link = &(*link)->next;
    if (*link != NULL)
        *link = touch->next;
    free(touch);
}

void touch_release(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct wl_touch_interface touch_implementation = {
    .release = touch_release,
};

void seat_get_touch(struct wl_client *client, struct wl_resource *resource, uint32_t id)
{
    struct dxwl_touch *touch;
    int version;

    if ((host.seat.caps & WL_SEAT_CAPABILITY_TOUCH) == 0) {
        post_error(resource, WL_SEAT_ERROR_MISSING_CAPABILITY, "touch is not supported");
        return;
    }
    touch = calloc(1, sizeof(*touch));
    if (touch == NULL)
        return;
    version = wl_resource_get_version(resource);
    if (version > dxwl_touch_interface.version)
        version = dxwl_touch_interface.version;
    touch->resource = wl_resource_create(client, &dxwl_touch_interface, version, id);
    if (touch->resource == NULL) {
        free(touch);
        return;
    }
    touch->client = client;
    wl_resource_set_implementation(touch->resource, &touch_implementation, touch, touch_destroyed);
    touch->next = host.seat.touches;
    host.seat.touches = touch;
}

void seat_resource_destroyed(struct wl_resource *resource)
{
    struct dxwl_seat_resource *entry = wl_resource_get_user_data(resource);
    struct dxwl_seat_resource **link = &host.seat.resources;

    if (entry == NULL)
        return;
    while (*link != NULL && *link != entry)
        link = &(*link)->next;
    if (*link != NULL)
        *link = entry->next;
    free(entry);
}

void seat_release(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct wl_seat_interface seat_implementation = {
    .get_pointer = seat_get_pointer,
    .get_keyboard = seat_get_keyboard,
    .get_touch = seat_get_touch,
    .release = seat_release,
};

void bind_seat(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct dxwl_seat_resource *entry = calloc(1, sizeof(*entry));
    struct wl_resource *resource;

    UNUSED(data);
    if (entry == NULL)
        return;
    resource = wl_resource_create(client, &wl_seat_interface, (int)version, id);
    if (resource == NULL) {
        free(entry);
        return;
    }
    entry->resource = resource;
    wl_resource_set_implementation(resource, &seat_implementation, entry, seat_resource_destroyed);
    entry->next = host.seat.resources;
    host.seat.resources = entry;
    wl_seat_send_capabilities(resource, host.seat.caps);
    if (version >= WL_SEAT_NAME_SINCE_VERSION)
        wl_seat_send_name(resource, "seat0");
    emit_event(DXWL_EV_SEAT, host.seat.id, (int32_t)host.seat.caps);
}

/* --- touch and seat capabilities ------------------------------------------ */

void touch_mark_frame_client(int32_t client_id)
{
    int index;

    for (index = 0; index < host.seat.touch_frame_count; index++)
        if (host.seat.touch_frame_clients[index] == client_id)
            return;
    if (host.seat.touch_frame_count < DXWL_TOUCH_MAX)
        host.seat.touch_frame_clients[host.seat.touch_frame_count++] = client_id;
}

struct dxwl_touch_point *touch_point_of(struct dxwl_seat *seat, int32_t id)
{
    int index;

    for (index = 0; index < DXWL_TOUCH_MAX; index++)
        if (seat->touch_points[index].active && seat->touch_points[index].id == id)
            return &seat->touch_points[index];
    return NULL;
}

int dxwl_seat_capabilities(int32_t seat_id, uint32_t caps)
{
    struct dxwl_seat_resource *entry;
    struct dxwl_touch *touch;
    int index;

    if (seat_id != host.seat.id || (caps & ~(uint32_t)7u) != 0)
        return DXWL_ERR;
    if ((host.seat.caps & WL_SEAT_CAPABILITY_TOUCH) != 0 &&
        (caps & WL_SEAT_CAPABILITY_TOUCH) == 0) {
        for (index = 0; index < DXWL_TOUCH_MAX; index++)
            if (host.seat.touch_points[index].active) {
                int32_t client_id = host.seat.touch_points[index].client_id;

                for (touch = host.seat.touches; touch != NULL; touch = touch->next)
                    if (client_id > 0 && resource_matches_focus(touch->resource, client_id))
                        wl_resource_post_event(touch->resource, 4);
                host.seat.touch_points[index].active = 0;
            }
        host.seat.touch_frame_count = 0;
    }
    host.seat.caps = caps;
    for (entry = host.seat.resources; entry != NULL; entry = entry->next)
        wl_seat_send_capabilities(entry->resource, caps);
    emit_event(DXWL_EV_SEAT, host.seat.id, (int32_t)caps);
    return DXWL_OK;
}

int dxwl_touch_down(int32_t seat_id, int32_t surface_id, uint32_t time_ms, int32_t id,
                    int32_t x, int32_t y)
{
    struct dxwl_surface *surface = find_surface(surface_id);
    struct dxwl_touch_point *point = NULL;
    struct dxwl_touch *touch;
    int32_t client_id;
    uint32_t serial;
    int index;

    if (seat_id != host.seat.id || surface == NULL || (host.seat.caps & WL_SEAT_CAPABILITY_TOUCH) == 0)
        return DXWL_ERR;
    client_id = surface_client_id(surface);
    if (client_id <= 0)
        return DXWL_ERR;
    for (index = 0; index < DXWL_TOUCH_MAX; index++) {
        if (host.seat.touch_points[index].active) {
            if (host.seat.touch_points[index].id == id)
                return DXWL_ERR;
            continue;
        }
        if (point == NULL)
            point = &host.seat.touch_points[index];
    }
    if (point == NULL)
        return DXWL_ERR;
    point->active = 1;
    point->id = id;
    point->surface = surface_id;
    point->client_id = client_id;
    serial = wl_display_next_serial(host.display);
    for (touch = host.seat.touches; touch != NULL; touch = touch->next) {
        if (!resource_matches_focus(touch->resource, client_id))
            continue;
        wl_resource_post_event(touch->resource, 0, serial, time_ms, surface->resource, id,
                            wl_fixed_from_int(x), wl_fixed_from_int(y));
    }
    touch_mark_frame_client(client_id);
    return DXWL_OK;
}

int dxwl_touch_motion(int32_t seat_id, uint32_t time_ms, int32_t id, int32_t x, int32_t y)
{
    struct dxwl_touch_point *point;
    struct dxwl_touch *touch;

    if (seat_id != host.seat.id)
        return DXWL_ERR;
    point = touch_point_of(&host.seat, id);
    if (point == NULL)
        return DXWL_ERR;
    for (touch = host.seat.touches; touch != NULL; touch = touch->next) {
        if (!resource_matches_focus(touch->resource, point->client_id))
            continue;
        wl_resource_post_event(touch->resource, 2, time_ms, id, wl_fixed_from_int(x), wl_fixed_from_int(y));
    }
    if (point->client_id > 0)
        touch_mark_frame_client(point->client_id);
    return DXWL_OK;
}

int dxwl_touch_up(int32_t seat_id, uint32_t time_ms, int32_t id)
{
    struct dxwl_touch_point *point;
    struct dxwl_touch *touch;
    uint32_t serial;

    if (seat_id != host.seat.id)
        return DXWL_ERR;
    point = touch_point_of(&host.seat, id);
    if (point == NULL)
        return DXWL_ERR;
    serial = wl_display_next_serial(host.display);
    for (touch = host.seat.touches; touch != NULL; touch = touch->next) {
        if (!resource_matches_focus(touch->resource, point->client_id))
            continue;
        wl_resource_post_event(touch->resource, 1, serial, time_ms, id);
    }
    if (point->client_id > 0)
        touch_mark_frame_client(point->client_id);
    point->active = 0;
    return DXWL_OK;
}

int dxwl_touch_frame(int32_t seat_id)
{
    struct dxwl_touch *touch;
    int index;

    if (seat_id != host.seat.id)
        return DXWL_ERR;
    for (index = 0; index < host.seat.touch_frame_count; index++) {
        int32_t client_id = host.seat.touch_frame_clients[index];

        for (touch = host.seat.touches; touch != NULL; touch = touch->next) {
            if (!resource_matches_focus(touch->resource, client_id))
                continue;
            wl_resource_post_event(touch->resource, 3);
        }
    }
    host.seat.touch_frame_count = 0;
    return DXWL_OK;
}

int dxwl_touch_cancel(int32_t seat_id)
{
    struct dxwl_touch *touch;
    int index;

    if (seat_id != host.seat.id)
        return DXWL_ERR;
    for (index = 0; index < DXWL_TOUCH_MAX; index++) {
        int32_t client_id;

        if (!host.seat.touch_points[index].active)
            continue;
        client_id = host.seat.touch_points[index].client_id;
        for (touch = host.seat.touches; touch != NULL; touch = touch->next) {
            if (!resource_matches_focus(touch->resource, client_id))
                continue;
            wl_resource_post_event(touch->resource, 4);
        }
        host.seat.touch_points[index].active = 0;
    }
    host.seat.touch_frame_count = 0;
    return DXWL_OK;
}

