#include "internal.h"
static void capture_frame_destroyed(struct wl_resource *resource)
{
    struct dxwl_capture_frame *frame = wl_resource_get_user_data(resource);
    if (frame == NULL)
        return;
    UNLINK_NODE(host.capture_frames, struct dxwl_capture_frame, frame);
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
    struct dxwl_buffer *buffer = buffer_resource == NULL ? NULL : wl_resource_get_user_data(buffer_resource);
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
static void capture_frame_damage(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y,
                                 int32_t width, int32_t height)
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
static void capture_session_create_frame(struct wl_client *client, struct wl_resource *resource, uint32_t id)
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
    wl_resource_set_implementation(frame->resource, &capture_frame_implementation, frame, capture_frame_destroyed);
    frame->next = host.capture_frames;
    host.capture_frames = frame;
}
const struct dxwl_capture_session_impl capture_session_implementation = {
    .create_frame = capture_session_create_frame,
    .destroy = capture_session_destroy,
};
