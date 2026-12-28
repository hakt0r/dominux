#include "internal.h"

/* --- text-input-unstable-v3 ----------------------------------------------- */

struct dxwl_ti_manager_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*get_text_input)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                           struct wl_resource *seat);
};

struct dxwl_ti_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*enable)(struct wl_client *client, struct wl_resource *resource);
    void (*disable)(struct wl_client *client, struct wl_resource *resource);
    void (*set_surrounding_text)(struct wl_client *client, struct wl_resource *resource,
                                 const char *text, int32_t cursor, int32_t anchor);
    void (*set_text_change_cause)(struct wl_client *client, struct wl_resource *resource,
                                  uint32_t cause);
    void (*set_content_type)(struct wl_client *client, struct wl_resource *resource, uint32_t hint,
                             uint32_t purpose);
    void (*set_cursor_rectangle)(struct wl_client *client, struct wl_resource *resource, int32_t x,
                                 int32_t y, int32_t width, int32_t height);
    void (*commit)(struct wl_client *client, struct wl_resource *resource);
    void (*set_available_actions)(struct wl_client *client, struct wl_resource *resource,
                                  struct wl_array *available_actions);
    void (*show_input_panel)(struct wl_client *client, struct wl_resource *resource);
    void (*hide_input_panel)(struct wl_client *client, struct wl_resource *resource);
};

struct dxwl_text_input *find_text_input(int32_t id)
{
    struct dxwl_text_input *ti;

    for (ti = host.text_inputs; ti != NULL; ti = ti->next)
        if (ti->id == id)
            return ti;
    return NULL;
}

void text_input_clear_current(struct dxwl_text_input *ti)
{
    ti->enabled = 0;
    ti->hint = 0;
    ti->purpose = 0;
    ti->has_surrounding = 0;
    ti->cursor = 0;
    ti->anchor = 0;
    ti->cause = 0;
    ti->surrounding[0] = '\0';
    ti->has_cursor = 0;
    ti->cursor_x = 0;
    ti->cursor_y = 0;
    ti->cursor_width = 0;
    ti->cursor_height = 0;
    ti->committed_cursor_set = 0;
}

void text_input_clear_pending(struct dxwl_text_input *ti)
{
    ti->pending_enabled = 0;
    ti->pending_enabled_set = 0;
    ti->pending_has_surrounding = 0;
    ti->pending_cursor = 0;
    ti->pending_anchor = 0;
    ti->pending_cause = 0;
    ti->pending_cause_set = 0;
    ti->pending_surrounding[0] = '\0';
    ti->pending_hint = 0;
    ti->pending_purpose = 0;
    ti->pending_content_set = 0;
    ti->pending_has_cursor = 0;
    ti->pending_cursor_x = 0;
    ti->pending_cursor_y = 0;
    ti->pending_cursor_width = 0;
    ti->pending_cursor_height = 0;
    ti->pending_cursor_set = 0;
}

void text_input_reset_state(struct dxwl_text_input *ti)
{
    text_input_clear_current(ti);
    text_input_clear_pending(ti);
}

void text_input_emit_event(int32_t type, int32_t a, int32_t b, int32_t c, int32_t d,
                                  const char *text)
{
    dxwl_event event;

    memset(&event, 0, sizeof(event));
    event.type = type;
    event.a = a;
    event.b = b;
    event.c = c;
    event.d = d;
    event.fd = -1;
    if (text != NULL) {
        size_t index = 0;

        while (index + 1 < DXWL_TEXT && text[index] != '\0') {
            event.text[index] = text[index];
            index++;
        }
    }
    emit_record(&event);
}

void text_input_surface_enter(struct dxwl_surface *surface)
{
    struct dxwl_text_input *ti;

    if (surface == NULL || surface->resource == NULL)
        return;
    for (ti = host.text_inputs; ti != NULL; ti = ti->next) {
        if (ti->resource == NULL)
            continue;
        if (wl_resource_get_client(ti->resource) != surface->client)
            continue;
        if (ti->focused_surface == surface->id)
            continue;
        text_input_reset_state(ti);
        ti->focused_surface = surface->id;
        wl_resource_post_event(ti->resource, 0, surface->resource);
        emit_event(DXWL_EV_TEXT_INPUT_ENTER, ti->id, surface->id);
    }
}

void text_input_surface_leave(struct dxwl_surface *surface, int notify_surface)
{
    struct dxwl_text_input *ti;

    if (surface == NULL)
        return;
    for (ti = host.text_inputs; ti != NULL; ti = ti->next) {
        if (ti->focused_surface != surface->id)
            continue;
        text_input_reset_state(ti);
        ti->focused_surface = 0;
        emit_event(DXWL_EV_TEXT_INPUT_LEAVE, ti->id, surface->id);
        if (notify_surface && ti->resource != NULL && surface->resource != NULL &&
            wl_resource_get_client(ti->resource) == surface->client)
            wl_resource_post_event(ti->resource, 1, surface->resource);
    }
}

void text_input_surface_destroyed(int32_t surface_id)
{
    struct dxwl_text_input *ti;

    for (ti = host.text_inputs; ti != NULL; ti = ti->next) {
        if (ti->focused_surface != surface_id)
            continue;
        text_input_reset_state(ti);
        ti->focused_surface = 0;
        emit_event(DXWL_EV_TEXT_INPUT_LEAVE, ti->id, surface_id);
    }
}

void text_input_destroyed(struct wl_resource *resource)
{
    struct dxwl_text_input *ti = wl_resource_get_user_data(resource);
    struct dxwl_text_input **link = &host.text_inputs;

    if (ti == NULL)
        return;
    if (ti->focused_surface != 0)
        emit_event(DXWL_EV_TEXT_INPUT_LEAVE, ti->id, ti->focused_surface);
    while (*link != NULL && *link != ti)
        link = &(*link)->next;
    if (*link != NULL)
        *link = ti->next;
    emit_event(DXWL_EV_TEXT_INPUT_DESTROY, ti->id, 0);
    free(ti);
}

void text_input_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void text_input_enable(struct wl_client *client, struct wl_resource *resource)
{
    struct dxwl_text_input *ti = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (ti == NULL || ti->focused_surface == 0)
        return;
    text_input_clear_pending(ti);
    ti->pending_enabled = 1;
    ti->pending_enabled_set = 1;
}

void text_input_disable(struct wl_client *client, struct wl_resource *resource)
{
    struct dxwl_text_input *ti = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (ti == NULL || ti->focused_surface == 0)
        return;
    text_input_clear_pending(ti);
    ti->pending_enabled = 0;
    ti->pending_enabled_set = 1;
}

void text_input_set_surrounding_text(struct wl_client *client, struct wl_resource *resource,
                                            const char *text, int32_t cursor, int32_t anchor)
{
    struct dxwl_text_input *ti = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (ti == NULL || ti->focused_surface == 0)
        return;
    snprintf(ti->pending_surrounding, sizeof(ti->pending_surrounding), "%s",
             text == NULL ? "" : text);
    ti->pending_cursor = cursor;
    ti->pending_anchor = anchor;
    ti->pending_has_surrounding = 1;
}

void text_input_set_text_change_cause(struct wl_client *client, struct wl_resource *resource,
                                             uint32_t cause)
{
    struct dxwl_text_input *ti = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (ti == NULL || ti->focused_surface == 0)
        return;
    ti->pending_cause = (int32_t)cause;
    ti->pending_cause_set = 1;
}

void text_input_set_content_type(struct wl_client *client, struct wl_resource *resource,
                                        uint32_t hint, uint32_t purpose)
{
    struct dxwl_text_input *ti = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (ti == NULL || ti->focused_surface == 0)
        return;
    ti->pending_hint = (int32_t)hint;
    ti->pending_purpose = (int32_t)purpose;
    ti->pending_content_set = 1;
}

void text_input_set_cursor_rectangle(struct wl_client *client, struct wl_resource *resource,
                                            int32_t x, int32_t y, int32_t width, int32_t height)
{
    struct dxwl_text_input *ti = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (ti == NULL || ti->focused_surface == 0)
        return;
    ti->pending_cursor_x = x;
    ti->pending_cursor_y = y;
    ti->pending_cursor_width = width;
    ti->pending_cursor_height = height;
    ti->pending_has_cursor = 1;
    ti->pending_cursor_set = 1;
}

void text_input_apply_cursor(struct dxwl_text_input *ti, int32_t x, int32_t y, int32_t width,
                                    int32_t height)
{
    dxwl_event event;

    ti->cursor_x = x;
    ti->cursor_y = y;
    ti->cursor_width = width;
    ti->cursor_height = height;
    ti->has_cursor = 1;
    memset(&event, 0, sizeof(event));
    event.type = DXWL_EV_TEXT_INPUT_CURSOR;
    event.a = ti->id;
    event.b = x;
    event.c = y;
    event.width = (uint32_t)width;
    event.height = (uint32_t)height;
    event.fd = -1;
    emit_record(&event);
}

void text_input_send_popup_rects(int32_t x, int32_t y, int32_t width, int32_t height);

void text_input_surface_commit(struct dxwl_surface *surface)
{
    struct dxwl_text_input *ti;

    if (surface == NULL)
        return;
    for (ti = host.text_inputs; ti != NULL; ti = ti->next) {
        if (ti->focused_surface != surface->id || !ti->committed_cursor_set)
            continue;
        ti->committed_cursor_set = 0;
        text_input_apply_cursor(ti, ti->committed_cursor_x, ti->committed_cursor_y,
                                ti->committed_cursor_width, ti->committed_cursor_height);
        text_input_send_popup_rects(ti->cursor_x, ti->cursor_y, ti->cursor_width,
                                    ti->cursor_height);
    }
}

void text_input_send_popup_rects(int32_t x, int32_t y, int32_t width, int32_t height)
{
    struct dxwl_input_popup *popup;

    for (popup = host.input_popups; popup != NULL; popup = popup->next) {
        dxwl_event event;

        if (popup->resource == NULL)
            continue;
        wl_resource_post_event(popup->resource, 0, x, y, width, height);
        memset(&event, 0, sizeof(event));
        event.type = DXWL_EV_INPUT_POPUP_RECT;
        event.a = popup->id;
        event.b = x;
        event.c = y;
        event.width = (uint32_t)width;
        event.height = (uint32_t)height;
        event.fd = -1;
        emit_record(&event);
    }
}

void text_input_commit(struct wl_client *client, struct wl_resource *resource)
{
    struct dxwl_text_input *ti = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (ti == NULL || ti->focused_surface == 0)
        return;
    if (ti->pending_enabled_set) {
        if (ti->pending_enabled) {
            text_input_clear_current(ti);
            ti->enabled = 1;
        } else {
            text_input_clear_current(ti);
            ti->enabled = 0;
        }
        ti->pending_enabled_set = 0;
        emit_event4(DXWL_EV_TEXT_INPUT_STATE, ti->id, ti->enabled, ti->hint, ti->purpose);
    }
    if (ti->pending_content_set) {
        ti->hint = ti->pending_hint;
        ti->purpose = ti->pending_purpose;
        ti->pending_content_set = 0;
        emit_event4(DXWL_EV_TEXT_INPUT_STATE, ti->id, ti->enabled, ti->hint, ti->purpose);
    }
    if (ti->pending_has_surrounding || ti->pending_cause_set) {
        if (ti->pending_has_surrounding) {
            snprintf(ti->surrounding, sizeof(ti->surrounding), "%s", ti->pending_surrounding);
            ti->cursor = ti->pending_cursor;
            ti->anchor = ti->pending_anchor;
            ti->has_surrounding = 1;
            ti->pending_has_surrounding = 0;
        }
        ti->cause = ti->pending_cause_set ? ti->pending_cause : 0;
        ti->pending_cause_set = 0;
        text_input_emit_event(DXWL_EV_TEXT_INPUT_SURROUND, ti->id, ti->cursor, ti->anchor,
                              ti->cause, ti->surrounding);
    }
    if (ti->pending_cursor_set) {
        if (ti->resource != NULL && wl_resource_get_version(ti->resource) >= 2) {
            ti->committed_cursor_x = ti->pending_cursor_x;
            ti->committed_cursor_y = ti->pending_cursor_y;
            ti->committed_cursor_width = ti->pending_cursor_width;
            ti->committed_cursor_height = ti->pending_cursor_height;
            ti->committed_cursor_set = 1;
        } else {
            text_input_apply_cursor(ti, ti->pending_cursor_x, ti->pending_cursor_y,
                                    ti->pending_cursor_width, ti->pending_cursor_height);
            text_input_send_popup_rects(ti->cursor_x, ti->cursor_y, ti->cursor_width,
                                        ti->cursor_height);
        }
        ti->pending_cursor_set = 0;
    }
    ti->commit_count++;
    wl_resource_post_event(ti->resource, 5, ti->commit_count);
    emit_event(DXWL_EV_TEXT_INPUT_COMMIT, ti->id, (int32_t)ti->commit_count);
}

void text_input_set_available_actions(struct wl_client *client, struct wl_resource *resource,
                                             struct wl_array *available_actions)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(available_actions);
}

void text_input_show_input_panel(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    UNUSED(resource);
}

void text_input_hide_input_panel(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    UNUSED(resource);
}

static const struct dxwl_ti_impl text_input_implementation = {
    .destroy = text_input_destroy,
    .enable = text_input_enable,
    .disable = text_input_disable,
    .set_surrounding_text = text_input_set_surrounding_text,
    .set_text_change_cause = text_input_set_text_change_cause,
    .set_content_type = text_input_set_content_type,
    .set_cursor_rectangle = text_input_set_cursor_rectangle,
    .commit = text_input_commit,
    .set_available_actions = text_input_set_available_actions,
    .show_input_panel = text_input_show_input_panel,
    .hide_input_panel = text_input_hide_input_panel,
};

void text_input_manager_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void text_input_manager_get(struct wl_client *client, struct wl_resource *resource,
                                   uint32_t id, struct wl_resource *seat)
{
    struct dxwl_text_input *ti = calloc(1, sizeof(*ti));

    UNUSED(seat);
    if (ti == NULL)
        return;
    ti->id = host.next_text_input++;
    ti->client = client;
    ti->client_id = client_id_for(client);
    ti->seat = host.seat.id;
    ti->resource = wl_resource_create(client, &dxwl_text_input_v3_interface,
                                      wl_resource_get_version(resource), id);
    if (ti->resource == NULL) {
        free(ti);
        return;
    }
    wl_resource_set_implementation(ti->resource, &text_input_implementation, ti,
                                   text_input_destroyed);
    ti->next = host.text_inputs;
    host.text_inputs = ti;
    if (host.seat.keyboard_focus_surface > 0) {
        struct dxwl_surface *surface = find_surface(host.seat.keyboard_focus_surface);

        if (surface != NULL && surface->client == client && surface->resource != NULL) {
            ti->focused_surface = surface->id;
            wl_resource_post_event(ti->resource, 0, surface->resource);
            emit_event(DXWL_EV_TEXT_INPUT_ENTER, ti->id, surface->id);
        }
    }
}

static const struct dxwl_ti_manager_impl text_input_manager_implementation = {
    .destroy = text_input_manager_destroy,
    .get_text_input = text_input_manager_get,
};

void bind_text_input_manager(struct wl_client *client, void *data, uint32_t version,
                                    uint32_t id)
{
    struct wl_resource *resource;

    UNUSED(data);
    if (version > 2)
        version = 2;
    resource = wl_resource_create(client, &dxwl_text_input_manager_v3_interface, (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &text_input_manager_implementation, NULL, NULL);
}

int dxwl_text_input_preedit(int32_t input, const char *text, int32_t cursor_begin,
                            int32_t cursor_end)
{
    struct dxwl_text_input *ti = find_text_input(input);

    if (ti == NULL || ti->resource == NULL)
        return DXWL_ERR;
    wl_resource_post_event(ti->resource, 2, text == NULL ? "" : text, cursor_begin, cursor_end);
    return DXWL_OK;
}

int dxwl_text_input_commit_string(int32_t input, const char *text)
{
    struct dxwl_text_input *ti = find_text_input(input);

    if (ti == NULL || ti->resource == NULL)
        return DXWL_ERR;
    wl_resource_post_event(ti->resource, 3, text == NULL ? "" : text);
    return DXWL_OK;
}

int dxwl_text_input_delete_surrounding(int32_t input, uint32_t before_length,
                                       uint32_t after_length)
{
    struct dxwl_text_input *ti = find_text_input(input);

    if (ti == NULL || ti->resource == NULL)
        return DXWL_ERR;
    wl_resource_post_event(ti->resource, 4, before_length, after_length);
    return DXWL_OK;
}

int dxwl_text_input_done(int32_t input)
{
    struct dxwl_text_input *ti = find_text_input(input);

    if (ti == NULL || ti->resource == NULL)
        return DXWL_ERR;
    wl_resource_post_event(ti->resource, 5, ti->commit_count);
    return DXWL_OK;
}

