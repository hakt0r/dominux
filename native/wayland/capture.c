#include "internal.h"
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
    void (*create_pointer_cursor_session)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                          struct wl_resource *source, struct wl_resource *pointer);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};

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
    if (source == NULL)
        return;
    UNLINK_NODE(host.capture_sources, struct dxwl_capture_source, source);
    free(source);
}
static void capture_source_create(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                  struct wl_resource *object, int kind)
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
    wl_resource_set_implementation(source->resource, &capture_source_implementation, source, capture_source_destroyed);
    source->next = host.capture_sources;
    host.capture_sources = source;
}
static void output_capture_source_create(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                         struct wl_resource *output)
{
    capture_source_create(client, resource, id, output, 0);
}
static void foreign_capture_source_create(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                          struct wl_resource *handle)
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
void bind_capture_source_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource;
    UNUSED(data);
    if (version > 1)
        version = 1;
    resource = wl_resource_create(client, &dxwl_output_capture_source_manager_interface, (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &output_capture_source_manager_implementation, NULL, NULL);
}
void bind_foreign_capture_source_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource;
    UNUSED(data);
    if (version > 1)
        version = 1;
    resource = wl_resource_create(client, &dxwl_foreign_capture_source_manager_interface, (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &foreign_capture_source_manager_implementation, NULL, NULL);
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
static void capture_session_destroyed(struct wl_resource *resource)
{
    struct dxwl_capture_session *session = wl_resource_get_user_data(resource);
    if (session == NULL)
        return;
    UNLINK_NODE(host.capture_sessions, struct dxwl_capture_session, session);
    emit_event(DXWL_EV_CAPTURE_CANCEL, session->id, 0);
    free(session);
}
void capture_session_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}
static void capture_manager_create_session(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                           struct wl_resource *source_resource, uint32_t options)
{
    struct dxwl_capture_source *source = source_resource == NULL ? NULL : wl_resource_get_user_data(source_resource);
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
    emit_event4(DXWL_EV_CAPTURE_SESSION, session->id, source->kind, source->source_id, (int32_t)options);
}
static void capture_cursor_session_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}
static void capture_cursor_session_get(struct wl_client *client, struct wl_resource *resource, uint32_t id)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(id);
}
static const struct dxwl_capture_cursor_session_impl capture_cursor_session_implementation = {
    .destroy = capture_cursor_session_destroy,
    .get_capture_session = capture_cursor_session_get,
};
static void capture_manager_create_cursor_session(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                                  struct wl_resource *source, struct wl_resource *pointer)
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
int dxwl_capture_session_configure(int32_t session_id, int32_t width, int32_t height, int32_t transform)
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
int dxwl_capture_write(int32_t frame_id, int32_t buffer_id, const uint8_t *data, int32_t width, int32_t height,
                       int32_t stride)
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
    }
    else {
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
