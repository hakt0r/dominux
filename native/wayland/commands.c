#include "internal.h"

/* --- server -> client ----------------------------------------------------- */

void push_state(struct wl_array *states, int32_t *slots, size_t *used, int32_t state)
{
    if (*used >= DXWL_STATES_MAX)
        return;
    slots[*used] = state;
    *used += 1;
    states->data = slots;
    states->size = *used * sizeof(*slots);
    states->alloc = DXWL_STATES_MAX * sizeof(*slots);
}

int dxwl_configure_states(int32_t surface_id, int32_t width, int32_t height, int32_t states_mask,
                          int32_t bounds_width, int32_t bounds_height)
{
    struct dxwl_surface *surface = find_surface(surface_id);
    int32_t slots[DXWL_STATES_MAX];
    struct wl_array states;
    size_t used = 0;
    int state;

    if (surface == NULL || surface->xdg_surface == NULL || surface->toplevel == NULL)
        return DXWL_ERR;
    if (width <= 0 || height <= 0)
        return DXWL_ERR;
    if (bounds_width > 0 && bounds_height > 0 &&
        wl_resource_get_version(surface->toplevel) >= XDG_TOPLEVEL_CONFIGURE_BOUNDS_SINCE_VERSION)
        xdg_toplevel_send_configure_bounds(surface->toplevel, bounds_width, bounds_height);
    memset(&states, 0, sizeof(states));
    for (state = XDG_TOPLEVEL_STATE_MAXIMIZED; state <= XDG_TOPLEVEL_STATE_SUSPENDED; state++)
        if ((states_mask & (1 << state)) != 0)
            push_state(&states, slots, &used, state);
    xdg_toplevel_send_configure(surface->toplevel, width, height, &states);
    send_xdg_configure(surface);
    return DXWL_OK;
}

int dxwl_configure(int32_t surface_id, int32_t width, int32_t height, int32_t maximized,
                   int32_t fullscreen)
{
    int states = 0;

    if (maximized)
        states |= 1 << XDG_TOPLEVEL_STATE_MAXIMIZED;
    if (fullscreen)
        states |= 1 << XDG_TOPLEVEL_STATE_FULLSCREEN;
    return dxwl_configure_states(surface_id, width, height, states, 0, 0);
}

int dxwl_frame_done(int32_t surface_id, int32_t callback_id, uint32_t ms)
{
    struct dxwl_callback *callback = find_callback(callback_id);
    struct wl_resource *resource;

    if (callback == NULL || callback->surface != surface_id)
        return DXWL_ERR;
    resource = callback->resource;
    wl_callback_send_done(resource, ms);
    wl_resource_destroy(resource);
    return DXWL_OK;
}

int dxwl_release_buffer(int32_t buffer_id)
{
    struct dxwl_buffer *buffer = find_buffer(buffer_id);

    if (buffer == NULL || buffer->resource == NULL)
        return DXWL_ERR;
    if (buffer->sync_release_fd >= 0) {
        signal_syncobj_point(buffer->sync_release_fd, buffer->sync_release_point);
        close(buffer->sync_release_fd);
        buffer->sync_release_fd = -1;
    }
    wl_buffer_send_release(buffer->resource);
    return DXWL_OK;
}

int dxwl_close_surface(int32_t surface_id)
{
    struct dxwl_surface *surface = find_surface(surface_id);

    if (surface == NULL)
        return DXWL_ERR;
    if (surface->toplevel != NULL)
        xdg_toplevel_send_close(surface->toplevel);
    surface->closing = 1;
    surface->close_deadline_ms = now_ms() + DXWL_CLOSE_TIMEOUT_MS;
    return DXWL_OK;
}

int dxwl_popup_done(int32_t surface_id)
{
    struct dxwl_surface *surface = find_surface(surface_id);

    if (surface == NULL || surface->popup == NULL)
        return DXWL_ERR;
    xdg_popup_send_popup_done(surface->popup);
    popup_closed(surface);
    return DXWL_OK;
}

int dxwl_decoration(int32_t surface_id, int32_t mode)
{
    struct dxwl_surface *surface = find_surface(surface_id);

    if (surface == NULL || (mode != DXWL_DECORATION_SERVER && mode != DXWL_DECORATION_CLIENT))
        return DXWL_ERR;
    surface->decoration_mode = mode;
    send_decoration_configure(surface);
    return DXWL_OK;
}

int dxwl_surface_scale(int32_t surface_id, int32_t scale)
{
    struct dxwl_surface *surface = find_surface(surface_id);

    if (surface == NULL || scale <= 0)
        return DXWL_ERR;
    surface->scale = scale;
    if (surface->fractional_scale != NULL)
        wp_fractional_scale_v1_send_preferred_scale(surface->fractional_scale, (uint32_t)scale);
    return DXWL_OK;
}

int dxwl_output(int32_t width, int32_t height, int32_t scale, const char *name, const char *make,
                const char *model)
{
    struct dxwl_output *output;

    if (width <= 0 || height <= 0 || scale <= 0)
        return DXWL_ERR;
    output = find_output(0);
    if (output == NULL) {
        output = new_output_record(0);
        if (output == NULL)
            return DXWL_ERR;
        register_output_global(output);
    }
    output->width = width;
    output->height = height;
    output->scale = scale;
    output->pristine = 0;
    output->logical_set = 0;
    if (name != NULL)
        snprintf(output->name, sizeof(output->name), "%s", name);
    if (make != NULL)
        snprintf(output->make, sizeof(output->make), "%s", make);
    if (model != NULL)
        snprintf(output->model, sizeof(output->model), "%s", model);
    if (width > host.screen_width)
        host.screen_width = width;
    if (height > host.screen_height)
        host.screen_height = height;
    send_output_update(output);
    refresh_output_preferred(output);
    return DXWL_OK;
}


/* --- cursor shape --------------------------------------------------------- */

struct dxwl_cursor_shape_manager_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*get_pointer)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                        struct wl_resource *pointer);
    void (*get_tablet_tool_v2)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                               struct wl_resource *tablet_tool);
};

struct dxwl_cursor_shape_device_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*set_shape)(struct wl_client *client, struct wl_resource *resource, uint32_t serial,
                      uint32_t shape);
};

static void cursor_shape_manager_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void cursor_shape_device_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void cursor_shape_device_set_shape(struct wl_client *client, struct wl_resource *resource,
                                          uint32_t serial, uint32_t shape)
{
    uint32_t limit = wl_resource_get_version(resource) >= 2 ? 36u : 34u;

    UNUSED(client);
    if (shape < 1u || shape > limit) {
        post_error(resource, 1u, "invalid cursor shape");
        return;
    }
    emit_event4(DXWL_EV_CURSOR_SHAPE, host.seat.id, (int32_t)serial, (int32_t)shape,
                (int32_t)(intptr_t)wl_resource_get_user_data(resource));
}

static const struct dxwl_cursor_shape_device_impl cursor_shape_device_implementation = {
    .destroy = cursor_shape_device_destroy,
    .set_shape = cursor_shape_device_set_shape,
};

static void cursor_shape_get_device(struct wl_client *client, struct wl_resource *resource,
                                    uint32_t id, struct wl_resource *pointer)
{
    struct wl_resource *device;
    int32_t device_id = host.next_cursor_shape_device++;

    if (!pointer_resource_valid(client, pointer)) {
        post_error(resource, 0u, "invalid wl_pointer");
        return;
    }
    device = wl_resource_create(client, &dxwl_cursor_shape_device_v1_interface,
                                wl_resource_get_version(resource), id);
    if (device == NULL) {
        wl_resource_post_no_memory(resource);
        return;
    }
    wl_resource_set_implementation(device, &cursor_shape_device_implementation,
                                   (void *)(intptr_t)device_id, NULL);
}

static void cursor_shape_manager_get_pointer(struct wl_client *client,
                                             struct wl_resource *resource, uint32_t id,
                                             struct wl_resource *pointer)
{
    cursor_shape_get_device(client, resource, id, pointer);
}

static void cursor_shape_manager_get_tablet(struct wl_client *client,
                                            struct wl_resource *resource, uint32_t id,
                                            struct wl_resource *tablet_tool)
{
    UNUSED(tablet_tool);
    if (id == 0)
        return;
    post_error(resource, 0u, "tablet tools are not supported");
    UNUSED(client);
}

static const struct dxwl_cursor_shape_manager_impl cursor_shape_manager_implementation = {
    .destroy = cursor_shape_manager_destroy,
    .get_pointer = cursor_shape_manager_get_pointer,
    .get_tablet_tool_v2 = cursor_shape_manager_get_tablet,
};

void bind_cursor_shape_manager(struct wl_client *client, void *data, uint32_t version,
                               uint32_t id)
{
    struct wl_resource *resource;

    UNUSED(data);
    if (version > 2)
        version = 2;
    resource = wl_resource_create(client, &dxwl_cursor_shape_manager_v1_interface, (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &cursor_shape_manager_implementation, NULL, NULL);
}

/* --- image copy capture --------------------------------------------------- */

static int32_t output_id_of_resource(struct wl_resource *resource)
{
    struct dxwl_output_resource *entry = resource == NULL ? NULL :
                                         wl_resource_get_user_data(resource);

    if (entry == NULL || entry->output == NULL)
        return -1;
    return entry->output->id;
}

struct dxwl_capture_source_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};

struct dxwl_capture_source_manager_impl {
    void (*create_source)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                          struct wl_resource *source);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};

struct dxwl_capture_manager_impl {
    void (*create_session)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                           struct wl_resource *source, uint32_t options);
    void (*create_pointer_cursor_session)(struct wl_client *client, struct wl_resource *resource,
                                          uint32_t id, struct wl_resource *source,
                                          struct wl_resource *pointer);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};

struct dxwl_capture_session_impl {
    void (*create_frame)(struct wl_client *client, struct wl_resource *resource, uint32_t id);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};

struct dxwl_capture_frame_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*attach_buffer)(struct wl_client *client, struct wl_resource *resource,
                          struct wl_resource *buffer);
    void (*damage_buffer)(struct wl_client *client, struct wl_resource *resource, int32_t x,
                          int32_t y, int32_t width, int32_t height);
    void (*capture)(struct wl_client *client, struct wl_resource *resource);
};

static const struct dxwl_capture_session_impl capture_session_implementation;

struct dxwl_capture_cursor_session_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*get_capture_session)(struct wl_client *client, struct wl_resource *resource, uint32_t id);
};

static void capture_source_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct dxwl_capture_source_impl capture_source_implementation = {
    .destroy = capture_source_destroy,
};

static void capture_source_destroyed(struct wl_resource *resource)
{
    struct dxwl_capture_source *source = wl_resource_get_user_data(resource);
    struct dxwl_capture_source **link = &host.capture_sources;

    if (source == NULL)
        return;
    while (*link != NULL && *link != source)
        link = &(*link)->next;
    if (*link != NULL)
        *link = source->next;
    free(source);
}

static void capture_source_create(struct wl_client *client, struct wl_resource *resource,
                                  uint32_t id, struct wl_resource *object, int kind)
{
    struct dxwl_capture_source *source;
    int32_t object_id;

    if (object != NULL && wl_resource_get_client(object) != client) {
        post_error(resource, 0u, "invalid capture source object");
        return;
    }
    if (kind == 0)
        object_id = output_id_of_resource(object);
    else
        object_id = object == NULL ? -1 : (int32_t)wl_resource_get_id(object);
    source = calloc(1, sizeof(*source));
    if (source == NULL) {
        wl_resource_post_no_memory(resource);
        return;
    }
    source->id = host.next_capture_source++;
    source->kind = kind;
    source->source_id = object_id;
    source->resource = wl_resource_create(client, &dxwl_capture_source_interface, 1, id);
    if (source->resource == NULL) {
        free(source);
        wl_resource_post_no_memory(resource);
        return;
    }
    wl_resource_set_implementation(source->resource, &capture_source_implementation, source,
                                   capture_source_destroyed);
    source->next = host.capture_sources;
    host.capture_sources = source;
}

static void output_capture_source_create(struct wl_client *client, struct wl_resource *resource,
                                         uint32_t id, struct wl_resource *output)
{
    capture_source_create(client, resource, id, output, 0);
}

static void foreign_capture_source_create(struct wl_client *client, struct wl_resource *resource,
                                          uint32_t id, struct wl_resource *handle)
{
    capture_source_create(client, resource, id, handle, 1);
}

static void capture_source_manager_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct dxwl_capture_source_manager_impl output_capture_source_manager_implementation = {
    .create_source = output_capture_source_create,
    .destroy = capture_source_manager_destroy,
};

static const struct dxwl_capture_source_manager_impl foreign_capture_source_manager_implementation = {
    .create_source = foreign_capture_source_create,
    .destroy = capture_source_manager_destroy,
};

void bind_capture_source_manager(struct wl_client *client, void *data, uint32_t version,
                                 uint32_t id)
{
    struct wl_resource *resource;

    UNUSED(data);
    if (version > 1)
        version = 1;
    resource = wl_resource_create(client, &dxwl_output_capture_source_manager_interface,
                                  (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource,
                                       &output_capture_source_manager_implementation, NULL, NULL);
}

void bind_foreign_capture_source_manager(struct wl_client *client, void *data, uint32_t version,
                                         uint32_t id)
{
    struct wl_resource *resource;

    UNUSED(data);
    if (version > 1)
        version = 1;
    resource = wl_resource_create(client, &dxwl_foreign_capture_source_manager_interface,
                                  (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource,
                                       &foreign_capture_source_manager_implementation, NULL, NULL);
}

static struct dxwl_capture_session *find_capture_session(int32_t id)
{
    struct dxwl_capture_session *session;

    for (session = host.capture_sessions; session != NULL; session = session->next)
        if (session->id == id)
            return session;
    return NULL;
}

static struct dxwl_capture_frame *find_capture_frame(int32_t id)
{
    struct dxwl_capture_frame *frame;

    for (frame = host.capture_frames; frame != NULL; frame = frame->next)
        if (frame->id == id)
            return frame;
    return NULL;
}

static struct dxwl_screencopy_frame *find_screencopy_frame(int32_t id)
{
    struct dxwl_screencopy_frame *frame;

    for (frame = host.screencopy_frames; frame != NULL; frame = frame->next)
        if (frame->id == id)
            return frame;
    return NULL;
}

static void capture_session_destroyed(struct wl_resource *resource)
{
    struct dxwl_capture_session *session = wl_resource_get_user_data(resource);
    struct dxwl_capture_session **link = &host.capture_sessions;

    if (session == NULL)
        return;
    while (*link != NULL && *link != session)
        link = &(*link)->next;
    if (*link != NULL)
        *link = session->next;
    emit_event(DXWL_EV_CAPTURE_CANCEL, session->id, 0);
    free(session);
}

static void capture_session_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void capture_manager_create_session(struct wl_client *client, struct wl_resource *resource,
                                           uint32_t id, struct wl_resource *source_resource,
                                           uint32_t options)
{
    struct dxwl_capture_source *source = source_resource == NULL ? NULL :
                                         wl_resource_get_user_data(source_resource);
    struct dxwl_capture_session *session;

    if (source == NULL || wl_resource_get_client(source_resource) != client) {
        post_error(resource, 1u, "invalid capture source");
        return;
    }
    if ((options & ~1u) != 0) {
        post_error(resource, 1u, "invalid option flag");
        return;
    }
    session = calloc(1, sizeof(*session));
    if (session == NULL) {
        wl_resource_post_no_memory(resource);
        return;
    }
    session->id = host.next_capture_session++;
    session->kind = source->kind;
    session->source_id = source->source_id;
    session->options = options;
    session->client = client;
    session->resource = wl_resource_create(client, &dxwl_capture_session_interface, 1, id);
    if (session->resource == NULL) {
        free(session);
        wl_resource_post_no_memory(resource);
        return;
    }
    wl_resource_set_implementation(session->resource, &capture_session_implementation, session,
                                   capture_session_destroyed);
    session->next = host.capture_sessions;
    host.capture_sessions = session;
    emit_event4(DXWL_EV_CAPTURE_SESSION, session->id, source->kind, source->source_id,
                (int32_t)options);
}

static void capture_cursor_session_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void capture_cursor_session_get(struct wl_client *client, struct wl_resource *resource,
                                       uint32_t id)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(id);
}

static const struct dxwl_capture_cursor_session_impl capture_cursor_session_implementation = {
    .destroy = capture_cursor_session_destroy,
    .get_capture_session = capture_cursor_session_get,
};

static void capture_manager_create_cursor_session(struct wl_client *client,
                                                  struct wl_resource *resource, uint32_t id,
                                                  struct wl_resource *source,
                                                  struct wl_resource *pointer)
{
    struct wl_resource *cursor;
    uint32_t version = wl_resource_get_version(resource);

    UNUSED(source);
    UNUSED(pointer);
    if (version > 1)
        version = 1;
    cursor = wl_resource_create(client, &dxwl_capture_cursor_session_interface, (int)version, id);
    if (cursor == NULL) {
        wl_resource_post_no_memory(resource);
        return;
    }
    wl_resource_set_implementation(cursor, &capture_cursor_session_implementation, NULL, NULL);
}

static void capture_manager_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct dxwl_capture_manager_impl capture_manager_implementation = {
    .create_session = capture_manager_create_session,
    .create_pointer_cursor_session = capture_manager_create_cursor_session,
    .destroy = capture_manager_destroy,
};

void bind_capture_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource;

    UNUSED(data);
    if (version > 1)
        version = 1;
    resource = wl_resource_create(client, &dxwl_capture_manager_interface, (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &capture_manager_implementation, NULL, NULL);
}

static void capture_frame_destroyed(struct wl_resource *resource)
{
    struct dxwl_capture_frame *frame = wl_resource_get_user_data(resource);
    struct dxwl_capture_frame **link = &host.capture_frames;

    if (frame == NULL)
        return;
    while (*link != NULL && *link != frame)
        link = &(*link)->next;
    if (*link != NULL)
        *link = frame->next;
    free(frame);
}

static void capture_frame_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void capture_frame_attach(struct wl_client *client, struct wl_resource *resource,
                                 struct wl_resource *buffer_resource)
{
    struct dxwl_capture_frame *frame = wl_resource_get_user_data(resource);
    struct dxwl_buffer *buffer = buffer_resource == NULL ? NULL :
                                 wl_resource_get_user_data(buffer_resource);

    UNUSED(client);
    if (frame == NULL)
        return;
    if (buffer == NULL || wl_resource_get_client(buffer_resource) != wl_resource_get_client(resource)) {
        frame->attached = 0;
        frame->buffer = 0;
        return;
    }
    frame->buffer = buffer->id;
    frame->width = buffer->width;
    frame->height = buffer->height;
    frame->attached = 1;
}

static void capture_frame_damage(struct wl_client *client, struct wl_resource *resource,
                                 int32_t x, int32_t y, int32_t width, int32_t height)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(x);
    UNUSED(y);
    UNUSED(width);
    UNUSED(height);
}

static void capture_frame_capture(struct wl_client *client, struct wl_resource *resource)
{
    struct dxwl_capture_frame *frame = wl_resource_get_user_data(resource);
    dxwl_event event;

    UNUSED(client);
    if (frame == NULL)
        return;
    if (!frame->attached) {
        post_error(resource, 1u, "capture sent without attach_buffer");
        return;
    }
    if (frame->captured) {
        post_error(resource, 3u, "capture request already sent");
        return;
    }
    frame->captured = 1;
    memset(&event, 0, sizeof(event));
    event.type = DXWL_EV_CAPTURE_FRAME;
    event.a = frame->id;
    event.b = frame->session;
    event.c = frame->buffer;
    event.width = frame->width;
    event.height = frame->height;
    event.fd = -1;
    emit_record(&event);
}

static const struct dxwl_capture_frame_impl capture_frame_implementation = {
    .destroy = capture_frame_destroy,
    .attach_buffer = capture_frame_attach,
    .damage_buffer = capture_frame_damage,
    .capture = capture_frame_capture,
};

static void capture_session_create_frame(struct wl_client *client, struct wl_resource *resource,
                                         uint32_t id)
{
    struct dxwl_capture_session *session = wl_resource_get_user_data(resource);
    struct dxwl_capture_frame *frame;

    if (session == NULL)
        return;
    frame = calloc(1, sizeof(*frame));
    if (frame == NULL) {
        wl_resource_post_no_memory(resource);
        return;
    }
    frame->id = host.next_capture_frame++;
    frame->session = session->id;
    frame->resource = wl_resource_create(client, &dxwl_capture_frame_interface, 1, id);
    if (frame->resource == NULL) {
        free(frame);
        wl_resource_post_no_memory(resource);
        return;
    }
    wl_resource_set_implementation(frame->resource, &capture_frame_implementation, frame,
                                   capture_frame_destroyed);
    frame->next = host.capture_frames;
    host.capture_frames = frame;
}

static const struct dxwl_capture_session_impl capture_session_implementation = {
    .create_frame = capture_session_create_frame,
    .destroy = capture_session_destroy,
};

/* --- wlr screencopy ------------------------------------------------------- */

struct dxwl_screencopy_manager_impl {
    void (*capture_output)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                           int32_t overlay_cursor, struct wl_resource *output);
    void (*capture_output_region)(struct wl_client *client, struct wl_resource *resource,
                                  uint32_t id, int32_t overlay_cursor, struct wl_resource *output,
                                  int32_t x, int32_t y, int32_t width, int32_t height);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};

struct dxwl_screencopy_frame_impl {
    void (*copy)(struct wl_client *client, struct wl_resource *resource, struct wl_resource *buffer);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*copy_with_damage)(struct wl_client *client, struct wl_resource *resource,
                             struct wl_resource *buffer);
};

static void screencopy_frame_destroyed(struct wl_resource *resource)
{
    struct dxwl_screencopy_frame *frame = wl_resource_get_user_data(resource);
    struct dxwl_screencopy_frame **link = &host.screencopy_frames;

    if (frame == NULL)
        return;
    while (*link != NULL && *link != frame)
        link = &(*link)->next;
    if (*link != NULL)
        *link = frame->next;
    free(frame);
}

static void screencopy_frame_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void screencopy_frame_copy_common(struct wl_client *client, struct wl_resource *resource,
                                         struct wl_resource *buffer_resource, uint32_t flags)
{
    struct dxwl_screencopy_frame *frame = wl_resource_get_user_data(resource);
    struct dxwl_buffer *buffer = buffer_resource == NULL ? NULL :
                                 wl_resource_get_user_data(buffer_resource);

    UNUSED(client);
    if (frame == NULL)
        return;
    if (buffer == NULL || wl_resource_get_client(buffer_resource) != wl_resource_get_client(resource)) {
        wl_resource_post_event(resource, 3);
        return;
    }
    frame->buffer = buffer->id;
    frame->flags = flags;
    emit_event4(DXWL_EV_SCREENCOPY_COPY, frame->id, buffer->id, (int32_t)flags, 0);
}

static void screencopy_frame_copy(struct wl_client *client, struct wl_resource *resource,
                                  struct wl_resource *buffer)
{
    screencopy_frame_copy_common(client, resource, buffer, 0);
}

static void screencopy_frame_copy_damage(struct wl_client *client, struct wl_resource *resource,
                                         struct wl_resource *buffer)
{
    screencopy_frame_copy_common(client, resource, buffer, 1);
}

static const struct dxwl_screencopy_frame_impl screencopy_frame_implementation = {
    .copy = screencopy_frame_copy,
    .destroy = screencopy_frame_destroy,
    .copy_with_damage = screencopy_frame_copy_damage,
};

static struct dxwl_screencopy_frame *screencopy_frame_new(struct wl_client *client,
                                                          struct wl_resource *manager,
                                                          uint32_t id, int32_t overlay_cursor,
                                                          struct wl_resource *output)
{
    struct dxwl_screencopy_frame *frame = calloc(1, sizeof(*frame));
    uint32_t version = wl_resource_get_version(manager);

    if (frame == NULL) {
        wl_resource_post_no_memory(manager);
        return NULL;
    }
    if (version > 3)
        version = 3;
    frame->id = host.next_screencopy_frame++;
    frame->output = output_id_of_resource(output);
    frame->overlay = overlay_cursor;
    frame->resource = wl_resource_create(client, &dxwl_screencopy_frame_interface,
                                         (int)version, id);
    if (frame->resource == NULL) {
        free(frame);
        wl_resource_post_no_memory(manager);
        return NULL;
    }
    wl_resource_set_implementation(frame->resource, &screencopy_frame_implementation, frame,
                                   screencopy_frame_destroyed);
    frame->next = host.screencopy_frames;
    host.screencopy_frames = frame;
    emit_event4(DXWL_EV_SCREENCOPY_FRAME, frame->id, frame->output, overlay_cursor, 0);
    return frame;
}

static void screencopy_capture_output(struct wl_client *client, struct wl_resource *resource,
                                      uint32_t id, int32_t overlay_cursor,
                                      struct wl_resource *output)
{
    screencopy_frame_new(client, resource, id, overlay_cursor, output);
}

static void screencopy_capture_output_region(struct wl_client *client, struct wl_resource *resource,
                                             uint32_t id, int32_t overlay_cursor,
                                             struct wl_resource *output, int32_t x, int32_t y,
                                             int32_t width, int32_t height)
{
    UNUSED(x);
    UNUSED(y);
    UNUSED(width);
    UNUSED(height);
    screencopy_frame_new(client, resource, id, overlay_cursor, output);
}

static void screencopy_manager_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct dxwl_screencopy_manager_impl screencopy_manager_implementation = {
    .capture_output = screencopy_capture_output,
    .capture_output_region = screencopy_capture_output_region,
    .destroy = screencopy_manager_destroy,
};

void bind_screencopy_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource;

    UNUSED(data);
    if (version > 3)
        version = 3;
    resource = wl_resource_create(client, &dxwl_screencopy_manager_interface, (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &screencopy_manager_implementation, NULL, NULL);
}

/* --- wlr layer shell ------------------------------------------------------ */

struct dxwl_layer_shell_impl {
    void (*get_layer_surface)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                              struct wl_resource *surface, struct wl_resource *output,
                              uint32_t layer, const char *namespace);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};

struct dxwl_layer_surface_impl {
    void (*set_size)(struct wl_client *client, struct wl_resource *resource, uint32_t width,
                     uint32_t height);
    void (*set_anchor)(struct wl_client *client, struct wl_resource *resource, uint32_t anchor);
    void (*set_exclusive_zone)(struct wl_client *client, struct wl_resource *resource, int32_t zone);
    void (*set_margin)(struct wl_client *client, struct wl_resource *resource, int32_t top,
                       int32_t right, int32_t bottom, int32_t left);
    void (*set_keyboard_interactivity)(struct wl_client *client, struct wl_resource *resource,
                                       uint32_t keyboard_interactivity);
    void (*get_popup)(struct wl_client *client, struct wl_resource *resource,
                      struct wl_resource *popup);
    void (*ack_configure)(struct wl_client *client, struct wl_resource *resource, uint32_t serial);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*set_layer)(struct wl_client *client, struct wl_resource *resource, uint32_t layer);
    void (*set_exclusive_edge)(struct wl_client *client, struct wl_resource *resource,
                               uint32_t edge);
};

static void layer_surface_destroyed(struct wl_resource *resource)
{
    struct dxwl_layer_surface *layer = wl_resource_get_user_data(resource);
    struct dxwl_layer_surface **link = &host.layer_surfaces;

    if (layer == NULL)
        return;
    if (layer->surface_ref != NULL && layer->surface_ref->layer_surface == resource)
        layer->surface_ref->layer_surface = NULL;
    while (*link != NULL && *link != layer)
        link = &(*link)->next;
    if (*link != NULL)
        *link = layer->next;
    if (layer->mapped)
        emit_event(DXWL_EV_LAYER_UNMAP, layer->surface_id, 0);
    free(layer);
}

static void layer_surface_set_size(struct wl_client *client, struct wl_resource *resource,
                                   uint32_t width, uint32_t height)
{
    struct dxwl_layer_surface *layer = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (layer == NULL)
        return;
    layer->width = width;
    layer->height = height;
    emit_event4(DXWL_EV_LAYER_SIZE, layer->surface_id, (int32_t)width, (int32_t)height, 0);
}

static void layer_surface_set_anchor(struct wl_client *client, struct wl_resource *resource,
                                     uint32_t anchor)
{
    struct dxwl_layer_surface *layer = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (layer == NULL)
        return;
    layer->anchor = anchor;
    emit_event4(DXWL_EV_LAYER_ANCHOR, layer->surface_id, (int32_t)anchor, 0, 0);
}

static void layer_surface_set_exclusive_zone(struct wl_client *client, struct wl_resource *resource,
                                             int32_t zone)
{
    struct dxwl_layer_surface *layer = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (layer == NULL)
        return;
    layer->exclusive_zone = zone;
    emit_event4(DXWL_EV_LAYER_EXCLUSIVE, layer->surface_id, zone, 0, 0);
}

static void layer_surface_set_margin(struct wl_client *client, struct wl_resource *resource,
                                     int32_t top, int32_t right, int32_t bottom, int32_t left)
{
    struct dxwl_layer_surface *layer = wl_resource_get_user_data(resource);
    dxwl_event event;

    UNUSED(client);
    if (layer == NULL)
        return;
    layer->margin_top = top;
    layer->margin_right = right;
    layer->margin_bottom = bottom;
    layer->margin_left = left;
    memset(&event, 0, sizeof(event));
    event.type = DXWL_EV_LAYER_MARGIN;
    event.a = layer->surface_id;
    event.b = top;
    event.c = right;
    event.d = bottom;
    event.width = (uint32_t)left;
    event.fd = -1;
    emit_record(&event);
}

static void layer_surface_set_keyboard(struct wl_client *client, struct wl_resource *resource,
                                       uint32_t keyboard)
{
    struct dxwl_layer_surface *layer = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (layer == NULL)
        return;
    layer->keyboard = keyboard;
    emit_event4(DXWL_EV_LAYER_KEYBOARD, layer->surface_id, (int32_t)keyboard, 0, 0);
}

static void layer_surface_get_popup(struct wl_client *client, struct wl_resource *resource,
                                    struct wl_resource *popup)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(popup);
}

static void layer_surface_ack_configure(struct wl_client *client, struct wl_resource *resource,
                                        uint32_t serial)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(serial);
}

static void layer_surface_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static void layer_surface_set_layer(struct wl_client *client, struct wl_resource *resource,
                                    uint32_t layer_value)
{
    struct dxwl_layer_surface *layer = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (layer == NULL)
        return;
    layer->layer = (int32_t)layer_value;
    emit_event4(DXWL_EV_LAYER_LAYER, layer->surface_id, (int32_t)layer_value, 0, 0);
}

static void layer_surface_set_exclusive_edge(struct wl_client *client, struct wl_resource *resource,
                                             uint32_t edge)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(edge);
}

static const struct dxwl_layer_surface_impl layer_surface_implementation = {
    .set_size = layer_surface_set_size,
    .set_anchor = layer_surface_set_anchor,
    .set_exclusive_zone = layer_surface_set_exclusive_zone,
    .set_margin = layer_surface_set_margin,
    .set_keyboard_interactivity = layer_surface_set_keyboard,
    .get_popup = layer_surface_get_popup,
    .ack_configure = layer_surface_ack_configure,
    .destroy = layer_surface_destroy,
    .set_layer = layer_surface_set_layer,
    .set_exclusive_edge = layer_surface_set_exclusive_edge,
};

static void layer_shell_get_layer_surface(struct wl_client *client, struct wl_resource *resource,
                                          uint32_t id, struct wl_resource *surface_resource,
                                          struct wl_resource *output_resource, uint32_t layer_value,
                                          const char *namespace)
{
    struct dxwl_surface *surface = surface_resource == NULL ? NULL :
                                   wl_resource_get_user_data(surface_resource);
    struct dxwl_layer_surface *layer;
    uint32_t version = wl_resource_get_version(resource);

    UNUSED(namespace);
    if (surface == NULL || wl_resource_get_client(surface_resource) != client) {
        post_error(resource, 0u, "invalid layer surface");
        return;
    }
    if (layer_value > 3u) {
        post_error(resource, 1u, "invalid layer");
        return;
    }
    if (surface->layer_surface != NULL || surface->xdg_surface != NULL || surface->popup != NULL) {
        post_error(resource, 0u, "surface already has a role");
        return;
    }
    layer = calloc(1, sizeof(*layer));
    if (layer == NULL) {
        wl_resource_post_no_memory(resource);
        return;
    }
    if (version > 5)
        version = 5;
    layer->id = host.next_layer_surface++;
    layer->surface_id = surface->id;
    layer->client_id = surface_client_id(surface);
    layer->layer = (int32_t)layer_value;
    layer->output_id = output_id_of_resource(output_resource);
    layer->surface_ref = surface;
    layer->resource = wl_resource_create(client, &dxwl_layer_surface_interface, (int)version, id);
    if (layer->resource == NULL) {
        free(layer);
        wl_resource_post_no_memory(resource);
        return;
    }
    wl_resource_set_implementation(layer->resource, &layer_surface_implementation, layer,
                                   layer_surface_destroyed);
    layer->next = host.layer_surfaces;
    host.layer_surfaces = layer;
    surface->layer_surface = layer->resource;
    emit_event4(DXWL_EV_LAYER_CREATE, layer->surface_id, layer->client_id, layer->layer,
                layer->output_id);
}

static void layer_shell_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct dxwl_layer_shell_impl layer_shell_implementation = {
    .get_layer_surface = layer_shell_get_layer_surface,
    .destroy = layer_shell_destroy,
};

void bind_layer_shell(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource;

    UNUSED(data);
    if (version > 5)
        version = 5;
    resource = wl_resource_create(client, &dxwl_layer_shell_interface, (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &layer_shell_implementation, NULL, NULL);
}

void layer_surface_commit(struct dxwl_surface *surface, int32_t attached)
{
    struct dxwl_layer_surface *layer = surface == NULL || surface->layer_surface == NULL ? NULL :
                                       wl_resource_get_user_data(surface->layer_surface);

    if (layer == NULL)
        return;
    if (attached == -1) {
        if (layer->mapped)
            emit_event(DXWL_EV_LAYER_UNMAP, surface->id, 0);
        layer->mapped = 0;
        return;
    }
    if (!layer->mapped) {
        layer->mapped = 1;
        emit_event(DXWL_EV_LAYER_MAP, surface->id, 0);
    }
}

void layer_surface_surface_destroyed(struct dxwl_surface *surface)
{
    if (surface == NULL || surface->layer_surface == NULL)
        return;
    {
        struct wl_resource *resource = surface->layer_surface;

        surface->layer_surface = NULL;
        wl_resource_destroy(resource);
    }
}

/* --- capture and layer commands ------------------------------------------- */

static int write_buffer_rect(struct dxwl_buffer *buffer, const uint8_t *data, int32_t width,
                             int32_t height, int32_t src_stride)
{
    int fd = -1;
    size_t base = 0;
    uint32_t dst_stride = 0;
    size_t row_bytes;
    int32_t row;

    if (buffer == NULL || data == NULL || width <= 0 || height <= 0)
        return DXWL_ERR;
    row_bytes = (size_t)width * 4u;
    if ((size_t)src_stride < row_bytes)
        return DXWL_ERR;
    if (buffer->pool != NULL) {
        fd = buffer->pool->fd;
        base = buffer->offset;
        dst_stride = buffer->stride;
        if ((size_t)width > buffer->width || (size_t)height > buffer->height ||
            base + (size_t)(height - 1) * dst_stride + row_bytes > buffer->pool->size)
            return DXWL_ERR;
    } else if (buffer->plane_count > 0) {
        fd = buffer->planes[0].fd;
        base = buffer->planes[0].offset;
        dst_stride = buffer->planes[0].stride;
    } else {
        return DXWL_ERR;
    }
    if (fd < 0 || dst_stride < row_bytes)
        return DXWL_ERR;
    for (row = 0; row < height; row++) {
        const uint8_t *source = data + (size_t)row * (size_t)src_stride;
        size_t offset = base + (size_t)row * dst_stride;
        size_t written = 0;

        while (written < row_bytes) {
            ssize_t count = pwrite(fd, source + written, row_bytes - written,
                                   (off_t)(offset + written));

            if (count < 0) {
                if (errno == EINTR)
                    continue;
                return DXWL_ERR;
            }
            if (count == 0)
                return DXWL_ERR;
            written += (size_t)count;
        }
    }
    return DXWL_OK;
}

int dxwl_capture_session_configure(int32_t session_id, int32_t width, int32_t height,
                                   int32_t transform)
{
    struct dxwl_capture_session *session = find_capture_session(session_id);
    int32_t buffer_width = width;
    int32_t buffer_height = height;

    if (session == NULL || session->resource == NULL || width <= 0 || height <= 0)
        return DXWL_ERR;
    if (transform == 1 || transform == 3) {
        buffer_width = height;
        buffer_height = width;
    }
    wl_resource_post_event(session->resource, 0, (uint32_t)buffer_width, (uint32_t)buffer_height);
    wl_resource_post_event(session->resource, 1, (uint32_t)WL_SHM_FORMAT_ARGB8888);
    wl_resource_post_event(session->resource, 1, (uint32_t)WL_SHM_FORMAT_XRGB8888);
    wl_resource_post_event(session->resource, 4);
    return DXWL_OK;
}

int dxwl_capture_write(int32_t frame_id, int32_t buffer_id, const uint8_t *data, int32_t width,
                       int32_t height, int32_t stride)
{
    struct dxwl_capture_frame *frame = find_capture_frame(frame_id);
    struct dxwl_buffer *buffer = find_buffer(buffer_id);

    if (frame == NULL || buffer == NULL)
        return DXWL_ERR;
    return write_buffer_rect(buffer, data, width, height, stride);
}

int dxwl_capture_damage(int32_t frame_id, int32_t x, int32_t y, int32_t width, int32_t height)
{
    struct dxwl_capture_frame *frame = find_capture_frame(frame_id);

    if (frame == NULL || frame->resource == NULL)
        return DXWL_ERR;
    wl_resource_post_event(frame->resource, 1, x, y, width, height);
    return DXWL_OK;
}

int dxwl_capture_ready(int32_t frame_id, int32_t transform)
{
    struct dxwl_capture_frame *frame = find_capture_frame(frame_id);
    struct timespec ts;
    uint64_t sec;
    uint32_t nsec = 0;

    if (frame == NULL || frame->resource == NULL)
        return DXWL_ERR;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) == 0) {
        sec = (uint64_t)ts.tv_sec;
        nsec = (uint32_t)ts.tv_nsec;
    } else {
        sec = 0;
    }
    wl_resource_post_event(frame->resource, 0, (uint32_t)transform);
    wl_resource_post_event(frame->resource, 2, (uint32_t)(sec >> 32), (uint32_t)sec, nsec);
    wl_resource_post_event(frame->resource, 3);
    return DXWL_OK;
}

int dxwl_capture_failed(int32_t frame_id, int32_t reason)
{
    struct dxwl_capture_frame *frame = find_capture_frame(frame_id);

    if (frame == NULL || frame->resource == NULL)
        return DXWL_ERR;
    wl_resource_post_event(frame->resource, 4, (uint32_t)reason);
    return DXWL_OK;
}

int dxwl_screencopy_buffer(int32_t frame_id, int32_t format, int32_t width, int32_t height,
                           int32_t stride)
{
    struct dxwl_screencopy_frame *frame = find_screencopy_frame(frame_id);

    if (frame == NULL || frame->resource == NULL || width <= 0 || height <= 0 || stride <= 0)
        return DXWL_ERR;
    wl_resource_post_event(frame->resource, 0, (uint32_t)format, (uint32_t)width, (uint32_t)height,
                           (uint32_t)stride);
    if (wl_resource_get_version(frame->resource) >= 3)
        wl_resource_post_event(frame->resource, 6);
    return DXWL_OK;
}

int dxwl_screencopy_write(int32_t frame_id, int32_t buffer_id, const uint8_t *data, int32_t width,
                          int32_t height, int32_t stride)
{
    struct dxwl_screencopy_frame *frame = find_screencopy_frame(frame_id);
    struct dxwl_buffer *buffer = find_buffer(buffer_id);

    if (frame == NULL || buffer == NULL)
        return DXWL_ERR;
    return write_buffer_rect(buffer, data, width, height, stride);
}

int dxwl_screencopy_damage(int32_t frame_id, int32_t x, int32_t y, int32_t width, int32_t height)
{
    struct dxwl_screencopy_frame *frame = find_screencopy_frame(frame_id);

    if (frame == NULL || frame->resource == NULL)
        return DXWL_ERR;
    if (wl_resource_get_version(frame->resource) >= 2)
        wl_resource_post_event(frame->resource, 4, (uint32_t)x, (uint32_t)y, (uint32_t)width,
                               (uint32_t)height);
    return DXWL_OK;
}

int dxwl_screencopy_ready(int32_t frame_id)
{
    struct dxwl_screencopy_frame *frame = find_screencopy_frame(frame_id);
    struct timespec ts;
    uint64_t sec;
    uint32_t nsec = 0;

    if (frame == NULL || frame->resource == NULL)
        return DXWL_ERR;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) == 0) {
        sec = (uint64_t)ts.tv_sec;
        nsec = (uint32_t)ts.tv_nsec;
    } else {
        sec = 0;
    }
    wl_resource_post_event(frame->resource, 1, 0u);
    wl_resource_post_event(frame->resource, 2, (uint32_t)(sec >> 32), (uint32_t)sec, nsec);
    return DXWL_OK;
}

int dxwl_screencopy_failed(int32_t frame_id)
{
    struct dxwl_screencopy_frame *frame = find_screencopy_frame(frame_id);

    if (frame == NULL || frame->resource == NULL)
        return DXWL_ERR;
    wl_resource_post_event(frame->resource, 3);
    return DXWL_OK;
}

int dxwl_layer_configure(int32_t surface_id, int32_t width, int32_t height)
{
    struct dxwl_surface *surface = find_surface(surface_id);
    struct dxwl_layer_surface *layer = surface == NULL || surface->layer_surface == NULL ? NULL :
                                       wl_resource_get_user_data(surface->layer_surface);
    uint32_t serial;

    if (layer == NULL || layer->resource == NULL || width < 0 || height < 0)
        return DXWL_ERR;
    serial = wl_display_next_serial(host.display);
    wl_resource_post_event(layer->resource, 0, serial, (uint32_t)width, (uint32_t)height);
    return DXWL_OK;
}

void clear_m5_state(void)
{
    while (host.capture_frames != NULL) {
        struct dxwl_capture_frame *frame = host.capture_frames;

        host.capture_frames = frame->next;
        free(frame);
    }
    while (host.capture_sessions != NULL) {
        struct dxwl_capture_session *session = host.capture_sessions;

        host.capture_sessions = session->next;
        free(session);
    }
    while (host.capture_sources != NULL) {
        struct dxwl_capture_source *source = host.capture_sources;

        host.capture_sources = source->next;
        free(source);
    }
    while (host.screencopy_frames != NULL) {
        struct dxwl_screencopy_frame *frame = host.screencopy_frames;

        host.screencopy_frames = frame->next;
        free(frame);
    }
    while (host.layer_surfaces != NULL) {
        struct dxwl_layer_surface *layer = host.layer_surfaces;

        host.layer_surfaces = layer->next;
        if (layer->surface_ref != NULL)
            layer->surface_ref->layer_surface = NULL;
        free(layer);
    }
}
