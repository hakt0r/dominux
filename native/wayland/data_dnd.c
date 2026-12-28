#include "internal.h"
struct dxwl_drag *find_drag(int32_t id)
{
    struct dxwl_drag *drag;
    for (drag = host.drags; drag != NULL; drag = drag->next)
        if (drag->id == id)
            return drag;
    return NULL;
}
void drop_drag(int32_t id)
{
    struct dxwl_drag *drag = find_drag(id);
    if (drag == NULL)
        return;
    UNLINK_NODE(host.drags, struct dxwl_drag, drag);
    free(drag);
}
void drag_source_destroyed(int32_t source_id)
{
    struct dxwl_drag *drag;
    for (drag = host.drags; drag != NULL; drag = drag->next) {
        if (drag->source_id == source_id) {
            emit_event4(DXWL_EV_DRAG_CANCELLED, drag->id, 0, 0, 0);
            drop_drag(drag->id);
            return;
        }
    }
}
static void drag_parse_mimes(struct dxwl_drag *drag, const char *text)
{
    const char *start = text;
    if (text == NULL)
        return;
    drag->mime_count = 0;
    for (;;) {
        const char *end = strchr(start, '\n');
        size_t length = end == NULL ? strlen(start) : (size_t)(end - start);
        char mime[DXWL_MIME_LEN];
        if (length >= DXWL_MIME_LEN)
            length = DXWL_MIME_LEN - 1;
        if (length > 0 && drag->mime_count < DXWL_MIME_COUNT) {
            memcpy(mime, start, length);
            mime[length] = '\0';
            snprintf(drag->mimes[drag->mime_count], DXWL_MIME_LEN, "%s", mime);
            drag->mime_count++;
        }
        if (end == NULL)
            break;
        start = end + 1;
    }
}
static struct dxwl_data_device *device_for_surface(struct dxwl_surface *surface)
{
    struct wl_client *client;
    struct dxwl_data_device *device;
    if (surface == NULL)
        return NULL;
    client = wl_resource_get_client(surface->resource);
    for (device = host.devices; device != NULL; device = device->next)
        if (device->client == client)
            return device;
    return NULL;
}
static struct dxwl_data_offer *create_target_offer(struct dxwl_drag *drag, struct dxwl_surface *surface)
{
    struct dxwl_data_device *device = device_for_surface(surface);
    struct dxwl_data_offer *offer;
    int index;
    if (device == NULL)
        return NULL;
    offer = offer_new(device->client, device->resource, drag->source_id);
    if (offer == NULL)
        return NULL;
    offer->client = device->client;
    offer->device = device->resource;
    offer->target = 1;
    offer->drag_id = drag->id;
    offer->dnd_actions = drag->actions;
    offer->preferred_action = drag->preferred;
    offer->action = drag->preferred;
    offer->resource =
        wl_resource_create(device->client, &wl_data_offer_interface, wl_resource_get_version(device->resource), 0);
    if (offer->resource == NULL) {
        free_offer(offer);
        return NULL;
    }
    wl_resource_set_implementation(offer->resource, &offer_implementation, offer, offer_destroyed);
    wl_data_device_send_data_offer(device->resource, offer->resource);
    for (index = 0; index < drag->mime_count; index++)
        wl_data_offer_send_offer(offer->resource, drag->mimes[index]);
    if (drag->actions != 0 && wl_resource_get_version(offer->resource) >= 3)
        wl_data_offer_send_source_actions(offer->resource, drag->actions);
    drag->target_offer = offer->id;
    drag->surface = surface->id;
    return offer;
}
static int target_ensure_offer(struct dxwl_drag *drag, struct dxwl_surface *surface)
{
    struct dxwl_data_offer *offer;
    if (drag == NULL || surface == NULL)
        return DXWL_ERR;
    offer = find_offer(drag->target_offer);
    if (offer != NULL && drag->surface == surface->id && offer->target)
        return DXWL_OK;
    if (offer != NULL) {
        if (offer->device != NULL)
            wl_data_device_send_leave(offer->device);
        offer->drag_id = 0;
        drag->target_offer = 0;
    }
    offer = create_target_offer(drag, surface);
    if (offer == NULL)
        return DXWL_ERR;
    return DXWL_OK;
}
int dxwl_drag_read(int32_t drag_id, const char *mime)
{
    struct dxwl_drag *drag = find_drag(drag_id);
    struct dxwl_data_source *source;
    int fds[2];
    int sent;
    if (drag == NULL || mime == NULL)
        return DXWL_ERR;
    source = find_source(drag->source_id);
    if (source == NULL || source->resource == NULL)
        return DXWL_ERR;
    if (pipe2(fds, O_CLOEXEC) != 0)
        return DXWL_ERR;
    if (post_client_fd(fds[1], &sent) != 0) {
        close(fds[0]);
        close(fds[1]);
        return DXWL_ERR;
    }
    close(fds[1]);
    wl_data_source_send_send(source->resource, mime, sent);
    defer_close(sent);
    return fds[0];
}
int dxwl_dnd_icon(int32_t drag_id, int32_t icon)
{
    struct dxwl_drag *drag = find_drag(drag_id);
    if (drag == NULL)
        return DXWL_ERR;
    drag->icon = icon;
    return DXWL_OK;
}
int dxwl_dnd_source_action(int32_t drag_id, int32_t action)
{
    struct dxwl_drag *drag = find_drag(drag_id);
    struct dxwl_data_source *source;
    if (drag == NULL)
        return DXWL_ERR;
    drag->action = (uint32_t)action;
    source = find_source(drag->source_id);
    if (source != NULL && source->resource != NULL && wl_resource_get_version(source->resource) >= 3)
        wl_data_source_send_action(source->resource, (uint32_t)action);
    return DXWL_OK;
}
int dxwl_dnd_drop_performed(int32_t drag_id)
{
    struct dxwl_drag *drag = find_drag(drag_id);
    struct dxwl_data_source *source;
    if (drag == NULL)
        return DXWL_ERR;
    source = find_source(drag->source_id);
    if (source != NULL && source->resource != NULL && wl_resource_get_version(source->resource) >= 3)
        wl_data_source_send_dnd_drop_performed(source->resource);
    return DXWL_OK;
}
int dxwl_dnd_finished(int32_t drag_id, int32_t action)
{
    struct dxwl_drag *drag = find_drag(drag_id);
    struct dxwl_data_source *source;
    if (drag == NULL)
        return DXWL_ERR;
    drag->action = (uint32_t)action;
    source = find_source(drag->source_id);
    if (source != NULL && source->resource != NULL && wl_resource_get_version(source->resource) >= 3) {
        wl_data_source_send_action(source->resource, (uint32_t)action);
        wl_data_source_send_dnd_finished(source->resource);
    }
    drop_drag(drag_id);
    return DXWL_OK;
}
int dxwl_dnd_cancelled(int32_t drag_id)
{
    struct dxwl_drag *drag = find_drag(drag_id);
    struct dxwl_data_source *source;
    if (drag == NULL)
        return DXWL_ERR;
    source = find_source(drag->source_id);
    if (source != NULL && source->resource != NULL)
        wl_data_source_send_cancelled(source->resource);
    {
        struct dxwl_data_offer *offer = find_offer(drag->target_offer);
        if (offer != NULL && offer->device != NULL && offer->drag_id == drag_id)
            wl_data_device_send_leave(offer->device);
    }
    drop_drag(drag_id);
    return DXWL_OK;
}
int dxwl_dnd_target_begin(int32_t drag_id, int32_t surface_id, const char *mimes)
{
    struct dxwl_surface *surface = find_surface(surface_id);
    struct dxwl_drag *drag = find_drag(drag_id);
    int created = 0;
    if (surface == NULL)
        return DXWL_ERR;
    if (drag == NULL) {
        drag = calloc(1, sizeof(*drag));
        if (drag == NULL)
            return DXWL_ERR;
        drag->id = drag_id;
        drag->source_id = 0;
        drag->origin = -1;
        drag->icon = -1;
        drag->surface = -1;
        drag->next = host.drags;
        host.drags = drag;
        created = 1;
    }
    drag->actions = 0;
    drag_parse_mimes(drag, mimes);
    if (drag->target_offer != 0) {
        struct dxwl_data_offer *offer = find_offer(drag->target_offer);
        if (offer != NULL && offer->resource != NULL)
            wl_resource_destroy(offer->resource);
        else if (offer != NULL)
            free_offer(offer);
        drag->target_offer = 0;
        drag->surface = -1;
    }
    if (create_target_offer(drag, surface) == NULL) {
        if (created)
            drop_drag(drag_id);
        return DXWL_ERR;
    }
    return DXWL_OK;
}
int dxwl_dnd_target_enter(int32_t drag_id, int32_t surface_id, int32_t x, int32_t y)
{
    struct dxwl_drag *drag = find_drag(drag_id);
    struct dxwl_surface *surface = find_surface(surface_id);
    struct dxwl_data_offer *offer;
    uint32_t serial;
    if (drag == NULL || surface == NULL)
        return DXWL_ERR;
    if (drag->source_id > 0 && drag->mime_count == 0) {
        struct dxwl_data_source *source = find_source(drag->source_id);
        if (source != NULL) {
            drag->mime_count = source->mime_count;
            memcpy(drag->mimes, source->mimes, sizeof(drag->mimes));
        }
    }
    if (target_ensure_offer(drag, surface) != DXWL_OK)
        return DXWL_ERR;
    offer = find_offer(drag->target_offer);
    if (offer == NULL || offer->resource == NULL || offer->device == NULL)
        return DXWL_ERR;
    serial = wl_display_next_serial(host.display);
    drag->serial_enter = serial;
    wl_data_device_send_enter(offer->device, serial, surface->resource, wl_fixed_from_int(x), wl_fixed_from_int(y),
                              offer->resource);
    return DXWL_OK;
}
int dxwl_dnd_target_motion(int32_t drag_id, int32_t x, int32_t y)
{
    struct dxwl_drag *drag = find_drag(drag_id);
    struct dxwl_data_offer *offer;
    if (drag == NULL)
        return DXWL_ERR;
    offer = find_offer(drag->target_offer);
    if (offer == NULL || offer->device == NULL)
        return DXWL_ERR;
    wl_data_device_send_motion(offer->device, (uint32_t)now_ms(), wl_fixed_from_int(x), wl_fixed_from_int(y));
    return DXWL_OK;
}
int dxwl_dnd_target_leave(int32_t drag_id)
{
    struct dxwl_drag *drag = find_drag(drag_id);
    struct dxwl_data_offer *offer;
    if (drag == NULL)
        return DXWL_ERR;
    offer = find_offer(drag->target_offer);
    if (offer != NULL) {
        if (offer->device != NULL)
            wl_data_device_send_leave(offer->device);
        offer->drag_id = 0;
    }
    drag->target_offer = 0;
    drag->surface = -1;
    return DXWL_OK;
}
int dxwl_dnd_target_drop(int32_t drag_id)
{
    struct dxwl_drag *drag = find_drag(drag_id);
    struct dxwl_data_offer *offer;
    if (drag == NULL)
        return DXWL_ERR;
    offer = find_offer(drag->target_offer);
    if (offer == NULL || offer->device == NULL)
        return DXWL_ERR;
    wl_data_device_send_drop(offer->device);
    return DXWL_OK;
}
