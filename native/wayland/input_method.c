#include "internal.h"

/* --- input-method-unstable-v2 --------------------------------------------- */

struct dxwl_im2_manager_impl {
    void (*get_input_method)(struct wl_client *client, struct wl_resource *resource,
                             struct wl_resource *seat, uint32_t id);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};

struct dxwl_im2_impl {
    void (*commit_string)(struct wl_client *client, struct wl_resource *resource, const char *text);
    void (*set_preedit_string)(struct wl_client *client, struct wl_resource *resource,
                               const char *text, int32_t cursor_begin, int32_t cursor_end);
    void (*delete_surrounding_text)(struct wl_client *client, struct wl_resource *resource,
                                    uint32_t before_length, uint32_t after_length);
    void (*commit)(struct wl_client *client, struct wl_resource *resource, uint32_t serial);
    void (*get_input_popup_surface)(struct wl_client *client, struct wl_resource *resource,
                                    uint32_t id, struct wl_resource *surface);
    void (*grab_keyboard)(struct wl_client *client, struct wl_resource *resource, uint32_t id);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};

struct dxwl_input_method *find_input_method(int32_t id)
{
    struct dxwl_input_method *method;

    for (method = host.input_methods; method != NULL; method = method->next)
        if (method->id == id)
            return method;
    return NULL;
}

void input_method_clear_pending(struct dxwl_input_method *method)
{
    method->pending_commit[0] = '\0';
    method->pending_commit_set = 0;
    method->pending_preedit[0] = '\0';
    method->pending_cursor_begin = 0;
    method->pending_cursor_end = 0;
    method->pending_preedit_set = 0;
    method->pending_before = 0;
    method->pending_after = 0;
    method->pending_delete_set = 0;
}

void input_method_grab_destroyed(struct wl_resource *resource)
{
    struct dxwl_ime_grab *grab = wl_resource_get_user_data(resource);
    struct dxwl_ime_grab **link = &host.ime_grabs;

    if (grab == NULL)
        return;
    while (*link != NULL && *link != grab)
        link = &(*link)->next;
    if (*link != NULL)
        *link = grab->next;
    free(grab);
}

void input_method_grab_release(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct dxwl_im2_grab_interface_impl {
    void (*release)(struct wl_client *client, struct wl_resource *resource);
} input_method_grab_implementation = {
    .release = input_method_grab_release,
};

void input_method_send_keymap(struct wl_resource *resource)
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
    wl_resource_post_event(resource, 0, (uint32_t)WL_KEYBOARD_KEYMAP_FORMAT_XKB_V1, sent,
                        (uint32_t)host.seat.keymap_len);
    defer_close(sent);
}

void ime_grab_send_keymap(struct dxwl_ime_grab *grab)
{
    if (grab == NULL || grab->resource == NULL)
        return;
    input_method_send_keymap(grab->resource);
}

void ime_grab_send_repeat(struct dxwl_ime_grab *grab)
{
    if (grab == NULL || grab->resource == NULL)
        return;
    wl_resource_post_event(grab->resource, 3, (int)host.seat.repeat_rate,
                        (int)host.seat.repeat_delay);
}

int any_ime_grab(void)
{
    struct dxwl_ime_grab *grab;

    for (grab = host.ime_grabs; grab != NULL; grab = grab->next)
        if (grab->resource != NULL && grab->method != NULL)
            return 1;
    return 0;
}

void text_input_keymap_changed(void)
{
    struct dxwl_ime_grab *grab;

    for (grab = host.ime_grabs; grab != NULL; grab = grab->next)
        ime_grab_send_keymap(grab);
}

void input_popup_destroyed(struct wl_resource *resource)
{
    struct dxwl_input_popup *popup = wl_resource_get_user_data(resource);
    struct dxwl_input_popup **link = &host.input_popups;

    if (popup == NULL)
        return;
    while (*link != NULL && *link != popup)
        link = &(*link)->next;
    if (*link != NULL)
        *link = popup->next;
    if (popup->surface != NULL) {
        struct dxwl_surface *surface = wl_resource_get_user_data(popup->surface);

        if (surface != NULL && surface->input_popup == resource)
            surface->input_popup = NULL;
    }
    free(popup);
}

void input_popup_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct dxwl_im2_popup_interface_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
} input_popup_implementation = {
    .destroy = input_popup_destroy,
};

void input_method_unavailable(struct dxwl_input_method *method)
{
    if (method->resource == NULL)
        return;
    wl_resource_post_event(method->resource, 6);
}

void input_method_destroyed(struct wl_resource *resource)
{
    struct dxwl_input_method *method = wl_resource_get_user_data(resource);
    struct dxwl_input_method **link = &host.input_methods;
    struct dxwl_ime_grab *grab;
    struct dxwl_input_popup *popup;

    if (method == NULL)
        return;
    while (*link != NULL && *link != method)
        link = &(*link)->next;
    if (*link != NULL)
        *link = method->next;
    for (grab = host.ime_grabs; grab != NULL; grab = grab->next)
        if (grab->method == method)
            grab->method = NULL;
    for (popup = host.input_popups; popup != NULL; popup = popup->next)
        if (popup->method == method)
            popup->method = NULL;
    if (!method->unavailable)
        emit_event4(DXWL_EV_INPUT_METHOD, method->id, 0, method->client_id, 0);
    free(method);
}

void input_method_commit_string(struct wl_client *client, struct wl_resource *resource,
                                       const char *text)
{
    struct dxwl_input_method *method = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (method == NULL || method->unavailable)
        return;
    snprintf(method->pending_commit, sizeof(method->pending_commit), "%s", text == NULL ? "" : text);
    method->pending_commit_set = 1;
}

void input_method_set_preedit_string(struct wl_client *client, struct wl_resource *resource,
                                            const char *text, int32_t cursor_begin,
                                            int32_t cursor_end)
{
    struct dxwl_input_method *method = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (method == NULL || method->unavailable)
        return;
    snprintf(method->pending_preedit, sizeof(method->pending_preedit), "%s",
             text == NULL ? "" : text);
    method->pending_cursor_begin = cursor_begin;
    method->pending_cursor_end = cursor_end;
    method->pending_preedit_set = 1;
}

void input_method_delete_surrounding_text(struct wl_client *client,
                                                 struct wl_resource *resource,
                                                 uint32_t before_length, uint32_t after_length)
{
    struct dxwl_input_method *method = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (method == NULL || method->unavailable)
        return;
    method->pending_before = before_length;
    method->pending_after = after_length;
    method->pending_delete_set = 1;
}

void input_method_commit(struct wl_client *client, struct wl_resource *resource,
                                uint32_t serial)
{
    struct dxwl_input_method *method = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (method == NULL || method->unavailable)
        return;
    if (serial != method->done_count) {
        input_method_clear_pending(method);
        return;
    }
    if (method->pending_preedit_set)
        text_input_emit_event(DXWL_EV_IME_PREEDIT, method->id, method->pending_cursor_begin,
                              method->pending_cursor_end, 0, method->pending_preedit);
    if (method->pending_delete_set)
        emit_event4(DXWL_EV_IME_DELETE, method->id, (int32_t)method->pending_before,
                    (int32_t)method->pending_after, 0);
    if (method->pending_commit_set)
        text_input_emit_event(DXWL_EV_IME_COMMIT, method->id, 0, 0, 0, method->pending_commit);
    emit_event4(DXWL_EV_IME_COMMIT_APPLIED, method->id, (int32_t)method->done_count, 0, 0);
    input_method_clear_pending(method);
}

void input_method_get_popup(struct wl_client *client, struct wl_resource *resource,
                                   uint32_t id, struct wl_resource *surface_resource)
{
    struct dxwl_input_method *method = wl_resource_get_user_data(resource);
    struct dxwl_surface *surface = surface_resource == NULL ? NULL :
                                   wl_resource_get_user_data(surface_resource);
    struct dxwl_input_popup *popup;

    if (method == NULL || method->unavailable || surface == NULL)
        return;
    if (surface->xdg_surface != NULL || surface->subsurface != NULL || surface->popup != NULL ||
        surface->input_popup != NULL || surface->cursor_role || surface->parent >= 0) {
        post_error(resource, 0, "surface already has a role");
        return;
    }
    popup = calloc(1, sizeof(*popup));
    if (popup == NULL)
        return;
    popup->id = host.next_input_popup++;
    popup->method = method;
    popup->surface = surface_resource;
    popup->resource = wl_resource_create(client, &dxwl_input_popup_surface_v2_interface,
                                         wl_resource_get_version(resource), id);
    if (popup->resource == NULL) {
        free(popup);
        return;
    }
    surface->input_popup = popup->resource;
    wl_resource_set_implementation(popup->resource, &input_popup_implementation, popup,
                                   input_popup_destroyed);
    popup->next = host.input_popups;
    host.input_popups = popup;
    emit_event4(DXWL_EV_INPUT_POPUP, popup->id, surface->id, method->id, 0);
    {
        struct dxwl_text_input *ti;

        for (ti = host.text_inputs; ti != NULL; ti = ti->next) {
            dxwl_event event;

            if (ti->focused_surface == 0 || !ti->enabled || !ti->has_cursor)
                continue;
            wl_resource_post_event(popup->resource, 0, ti->cursor_x, ti->cursor_y,
                                ti->cursor_width, ti->cursor_height);
            memset(&event, 0, sizeof(event));
            event.type = DXWL_EV_INPUT_POPUP_RECT;
            event.a = popup->id;
            event.b = ti->cursor_x;
            event.c = ti->cursor_y;
            event.width = (uint32_t)ti->cursor_width;
            event.height = (uint32_t)ti->cursor_height;
            event.fd = -1;
            emit_record(&event);
            break;
        }
    }
}

void input_method_grab_keyboard(struct wl_client *client, struct wl_resource *resource,
                                       uint32_t id)
{
    struct dxwl_input_method *method = wl_resource_get_user_data(resource);
    struct dxwl_ime_grab *grab;

    if (method == NULL || method->unavailable)
        return;
    grab = calloc(1, sizeof(*grab));
    if (grab == NULL)
        return;
    grab->id = host.next_ime_grab++;
    grab->method = method;
    grab->resource = wl_resource_create(client, &dxwl_input_method_keyboard_grab_v2_interface,
                                        wl_resource_get_version(resource), id);
    if (grab->resource == NULL) {
        free(grab);
        return;
    }
    wl_resource_set_implementation(grab->resource, &input_method_grab_implementation, grab,
                                   input_method_grab_destroyed);
    grab->next = host.ime_grabs;
    host.ime_grabs = grab;
    ime_grab_send_keymap(grab);
    ime_grab_send_repeat(grab);
    emit_event(DXWL_EV_IME_GRAB, grab->id, method->id);
}

void input_method_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct dxwl_im2_impl input_method_implementation = {
    .commit_string = input_method_commit_string,
    .set_preedit_string = input_method_set_preedit_string,
    .delete_surrounding_text = input_method_delete_surrounding_text,
    .commit = input_method_commit,
    .get_input_popup_surface = input_method_get_popup,
    .grab_keyboard = input_method_grab_keyboard,
    .destroy = input_method_destroy,
};

void input_method_manager_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void input_method_manager_get(struct wl_client *client, struct wl_resource *resource,
                                     struct wl_resource *seat, uint32_t id)
{
    struct dxwl_input_method *method = calloc(1, sizeof(*method));
    struct dxwl_input_method *existing;

    UNUSED(seat);
    if (method == NULL)
        return;
    method->id = host.next_input_method++;
    method->client = client;
    method->client_id = client_id_for(client);
    for (existing = host.input_methods; existing != NULL; existing = existing->next) {
        if (!existing->unavailable) {
            method->unavailable = 1;
            break;
        }
    }
    method->resource = wl_resource_create(client, &dxwl_input_method_v2_interface,
                                          wl_resource_get_version(resource), id);
    if (method->resource == NULL) {
        free(method);
        return;
    }
    wl_resource_set_implementation(method->resource, &input_method_implementation, method,
                                   input_method_destroyed);
    method->next = host.input_methods;
    host.input_methods = method;
    if (method->unavailable) {
        input_method_unavailable(method);
        return;
    }
    emit_event4(DXWL_EV_INPUT_METHOD, method->id, 1, method->client_id, 0);
}

static const struct dxwl_im2_manager_impl input_method_manager_implementation = {
    .get_input_method = input_method_manager_get,
    .destroy = input_method_manager_destroy,
};

void bind_input_method_manager(struct wl_client *client, void *data, uint32_t version,
                                      uint32_t id)
{
    struct wl_resource *resource;

    UNUSED(data);
    if (version > 1)
        version = 1;
    resource = wl_resource_create(client, &dxwl_input_method_manager_v2_interface, (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &input_method_manager_implementation, NULL, NULL);
}

int dxwl_input_method_activate(int32_t id)
{
    struct dxwl_input_method *method = find_input_method(id);

    if (method == NULL || method->resource == NULL || method->unavailable)
        return DXWL_ERR;
    input_method_clear_pending(method);
    method->active = 1;
    wl_resource_post_event(method->resource, 0);
    return DXWL_OK;
}

int dxwl_input_method_deactivate(int32_t id)
{
    struct dxwl_input_method *method = find_input_method(id);

    if (method == NULL || method->resource == NULL || method->unavailable)
        return DXWL_ERR;
    method->active = 0;
    input_method_clear_pending(method);
    wl_resource_post_event(method->resource, 1);
    return DXWL_OK;
}

int dxwl_input_method_surrounding_text(int32_t id, const char *text, uint32_t cursor,
                                       uint32_t anchor)
{
    struct dxwl_input_method *method = find_input_method(id);

    if (method == NULL || method->resource == NULL || method->unavailable)
        return DXWL_ERR;
    wl_resource_post_event(method->resource, 2, text == NULL ? "" : text, cursor, anchor);
    return DXWL_OK;
}

int dxwl_input_method_text_change_cause(int32_t id, uint32_t cause)
{
    struct dxwl_input_method *method = find_input_method(id);

    if (method == NULL || method->resource == NULL || method->unavailable)
        return DXWL_ERR;
    wl_resource_post_event(method->resource, 3, cause);
    return DXWL_OK;
}

int dxwl_input_method_content_type(int32_t id, uint32_t hint, uint32_t purpose)
{
    struct dxwl_input_method *method = find_input_method(id);

    if (method == NULL || method->resource == NULL || method->unavailable)
        return DXWL_ERR;
    wl_resource_post_event(method->resource, 4, hint, purpose);
    return DXWL_OK;
}

int dxwl_input_method_done(int32_t id)
{
    struct dxwl_input_method *method = find_input_method(id);

    if (method == NULL || method->resource == NULL || method->unavailable)
        return DXWL_ERR;
    wl_resource_post_event(method->resource, 5);
    method->done_count++;
    return DXWL_OK;
}

int dxwl_input_popup_rect(int32_t id, int32_t x, int32_t y, int32_t width, int32_t height)
{
    struct dxwl_input_popup *popup;

    for (popup = host.input_popups; popup != NULL; popup = popup->next) {
        if (popup->id != id)
            continue;
        if (popup->resource == NULL)
            return DXWL_ERR;
        wl_resource_post_event(popup->resource, 0, x, y, width, height);
        return DXWL_OK;
    }
    return DXWL_ERR;
}

