#include "internal.h"
static struct dxwl_screencopy_frame *find_screencopy_frame(int32_t id)
{
    struct dxwl_screencopy_frame *frame;
    for (frame = host.screencopy_frames; frame != NULL; frame = frame->next)
        if (frame->id == id)
            return frame;
    return NULL;
}
struct dxwl_screencopy_manager_impl {
    void (*capture_output)(struct wl_client *client, struct wl_resource *resource, uint32_t id, int32_t overlay_cursor,
                           struct wl_resource *output);
    void (*capture_output_region)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                  int32_t overlay_cursor, struct wl_resource *output, int32_t x, int32_t y,
                                  int32_t width, int32_t height);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};
struct dxwl_screencopy_frame_impl {
    void (*copy)(struct wl_client *client, struct wl_resource *resource, struct wl_resource *buffer);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*copy_with_damage)(struct wl_client *client, struct wl_resource *resource, struct wl_resource *buffer);
};
static void screencopy_frame_destroyed(struct wl_resource *resource)
{
    struct dxwl_screencopy_frame *frame = wl_resource_get_user_data(resource);
    if (frame == NULL)
        return;
    UNLINK_NODE(host.screencopy_frames, struct dxwl_screencopy_frame, frame);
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
    struct dxwl_buffer *buffer = buffer_resource == NULL ? NULL : wl_resource_get_user_data(buffer_resource);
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
static void screencopy_frame_copy(struct wl_client *client, struct wl_resource *resource, struct wl_resource *buffer)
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
static struct dxwl_screencopy_frame *screencopy_frame_new(struct wl_client *client, struct wl_resource *manager,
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
    frame->resource = wl_resource_create(client, &dxwl_screencopy_frame_interface, (int)version, id);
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
static void screencopy_capture_output(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                      int32_t overlay_cursor, struct wl_resource *output)
{
    screencopy_frame_new(client, resource, id, overlay_cursor, output);
}
static void screencopy_capture_output_region(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                             int32_t overlay_cursor, struct wl_resource *output, int32_t x, int32_t y,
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
int dxwl_screencopy_buffer(int32_t frame_id, int32_t format, int32_t width, int32_t height, int32_t stride)
{
    struct dxwl_screencopy_frame *frame = find_screencopy_frame(frame_id);
    if (frame == NULL || frame->resource == NULL || width <= 0 || height <= 0 || stride <= 0)
        return DXWL_ERR;
    wl_resource_post_event(frame->resource, 0, (uint32_t)format, (uint32_t)width, (uint32_t)height, (uint32_t)stride);
    if (wl_resource_get_version(frame->resource) >= 3)
        wl_resource_post_event(frame->resource, 6);
    return DXWL_OK;
}
int dxwl_screencopy_write(int32_t frame_id, int32_t buffer_id, const uint8_t *data, int32_t width, int32_t height,
                          int32_t stride)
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
        wl_resource_post_event(frame->resource, 4, (uint32_t)x, (uint32_t)y, (uint32_t)width, (uint32_t)height);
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
    }
    else {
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
