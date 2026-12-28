#include "internal.h"
void device_destroyed(struct wl_resource *resource)
{
    struct dxwl_data_device *device = wl_resource_get_user_data(resource);
    struct dxwl_data_offer *offer;
    if (device == NULL)
        return;
    unlink_device(device);
    offer = host.offers;
    while (offer != NULL) {
        struct dxwl_data_offer *next = offer->next;
        if (offer->device == resource && offer->resource != NULL)
            wl_resource_destroy(offer->resource);
        offer = next;
    }
    free(device);
}
void device_start_drag(struct wl_client *client, struct wl_resource *resource, struct wl_resource *source_resource,
                       struct wl_resource *origin_resource, struct wl_resource *icon_resource, uint32_t serial)
{
    struct dxwl_data_source *source = source_resource == NULL ? NULL : wl_resource_get_user_data(source_resource);
    struct dxwl_surface *origin = origin_resource == NULL ? NULL : wl_resource_get_user_data(origin_resource);
    struct dxwl_surface *icon = icon_resource == NULL ? NULL : wl_resource_get_user_data(icon_resource);
    struct dxwl_drag *drag;
    dxwl_event event;
    char *text;
    int32_t drag_id;
    UNUSED(client);
    if (source != NULL && source->used) {
        post_error(resource, 1u, "data source already used");
        return;
    }
    if (origin_resource != NULL && wl_resource_get_client(origin_resource) != wl_resource_get_client(resource)) {
        post_error(resource, 0u, "invalid drag origin");
        return;
    }
    if (icon_resource != NULL && wl_resource_get_client(icon_resource) != wl_resource_get_client(resource)) {
        post_error(resource, 0u, "invalid drag icon");
        return;
    }
    drag_id = source != NULL ? source->id : host.next_source++;
    drop_drag(drag_id);
    drag = calloc(1, sizeof(*drag));
    if (drag == NULL)
        return;
    drag->id = drag_id;
    drag->source_id = source != NULL ? source->id : 0;
    drag->origin = origin != NULL ? origin->id : -1;
    drag->icon = icon != NULL ? icon->id : -1;
    drag->serial = serial;
    drag->actions = source != NULL ? source->dnd_actions : 0;
    drag->preferred = (drag->actions & 1u) != 0     ? 1u
                      : (drag->actions & 2u) != 0   ? 2u
                      : (drag->actions & 128u) != 0 ? 128u
                                                    : 0u;
    if (source != NULL) {
        source->used = 1;
        drag->mime_count = source->mime_count;
        memcpy(drag->mimes, source->mimes, sizeof(drag->mimes));
    }
    drag->next = host.drags;
    host.drags = drag;
    memset(&event, 0, sizeof(event));
    event.type = DXWL_EV_DRAG_START;
    event.a = drag->id;
    event.b = drag->origin;
    event.c = drag->icon;
    event.d = (int32_t)serial;
    event.width = drag->actions;
    event.height = drag->preferred;
    event.fd = -1;
    text = source != NULL ? source_text_of(source) : NULL;
    if (text != NULL) {
        size_t index = 0;
        while (index + 1 < DXWL_TEXT && text[index] != '\0') {
            event.text[index] = text[index];
            index++;
        }
        event.text[index] = '\0';
    }
    free(text);
    emit_record(&event);
}
void device_set_selection(struct wl_client *client, struct wl_resource *resource, struct wl_resource *source_resource,
                          uint32_t serial)
{
    struct dxwl_data_source *source = source_resource == NULL ? NULL : wl_resource_get_user_data(source_resource);
    struct dxwl_data_offer *offer;
    UNUSED(client);
    UNUSED(resource);
    UNUSED(serial);
    if (source != NULL && (source->host || source->primary))
        return;
    {
        struct dxwl_data_source *previous = find_source(host.current_source);
        if (previous != NULL && previous != source && previous->resource != NULL)
            wl_data_source_send_cancelled(previous->resource);
    }
    if (host.selection_offer != 0) {
        offer = find_offer(host.selection_offer);
        if (offer != NULL)
            free_offer(offer);
        host.selection_offer = 0;
    }
    host.current_source = source == NULL ? 0 : source->id;
    broadcast_selection();
    if (source == NULL) {
        emit_event(DXWL_EV_SELECTION, 0, host.seat.id);
        return;
    }
    offer = offer_new(source->client, NULL, source->id);
    if (offer == NULL)
        return;
    host.selection_offer = offer->id;
    emit_source_mime_chunks(DXWL_EV_DATA_OFFER, offer->id, host.seat.id, source);
    emit_event(DXWL_EV_DATA_OFFER_DONE, offer->id, 0);
    emit_event(DXWL_EV_SELECTION, offer->id, host.seat.id);
}
void device_release(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}
static const struct wl_data_device_interface device_implementation = {
    .start_drag = device_start_drag,
    .set_selection = device_set_selection,
    .release = device_release,
};
void manager_create_data_source(struct wl_client *client, struct wl_resource *resource, uint32_t id)
{
    struct dxwl_data_source *source = calloc(1, sizeof(*source));
    if (source == NULL) {
        wl_resource_post_no_memory(resource);
        return;
    }
    source->resource = wl_resource_create(client, &wl_data_source_interface, wl_resource_get_version(resource), id);
    if (source->resource == NULL) {
        free(source);
        wl_resource_post_no_memory(resource);
        return;
    }
    source->id = host.next_source++;
    source->seat = host.seat.id;
    source->host = 0;
    source->client = client;
    wl_resource_set_implementation(source->resource, &source_implementation, source, source_destroyed);
    source->next = host.sources;
    host.sources = source;
}
void manager_get_data_device(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                             struct wl_resource *seat_resource)
{
    struct dxwl_data_device *device = calloc(1, sizeof(*device));
    UNUSED(seat_resource);
    if (device == NULL) {
        wl_resource_post_no_memory(resource);
        return;
    }
    device->resource = wl_resource_create(client, &wl_data_device_interface, wl_resource_get_version(resource), id);
    if (device->resource == NULL) {
        free(device);
        wl_resource_post_no_memory(resource);
        return;
    }
    device->client = client;
    wl_resource_set_implementation(device->resource, &device_implementation, device, device_destroyed);
    device->next = host.devices;
    host.devices = device;
    send_selection_to_device(device);
}
void manager_release(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}
static const struct wl_data_device_manager_interface manager_implementation = {
    .create_data_source = manager_create_data_source,
    .get_data_device = manager_get_data_device,
    .release = manager_release,
};
void bind_data_device_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource = wl_resource_create(client, &wl_data_device_manager_interface, (int)version, id);
    UNUSED(data);
    if (resource == NULL)
        return;
    wl_resource_set_implementation(resource, &manager_implementation, NULL, NULL);
}
void drop_offers_of(int32_t source_id)
{
    struct dxwl_data_offer *offer = host.offers;
    while (offer != NULL) {
        struct dxwl_data_offer *next = offer->next;
        if (offer->source == source_id) {
            if (offer->resource == NULL) {
                unlink_offer(offer);
                free(offer);
            }
            else {
                /* The client still owns its wl_data_offer object; retiring the
                 * source must not free a resource id the client has not
                 * destroyed itself. */
                offer->source = 0;
            }
        }
        offer = next;
    }
}
void clear_data_state(void)
{
    while (host.tokens != NULL) {
        struct dxwl_data_token *entry = host.tokens;
        unlink_token(entry);
        if (entry->fd >= 0)
            close(entry->fd);
        free(entry->data);
        free(entry);
    }
    while (host.sources != NULL) {
        struct dxwl_data_source *source = host.sources;
        unlink_source(source);
        free(source);
    }
    while (host.offers != NULL) {
        struct dxwl_data_offer *offer = host.offers;
        unlink_offer(offer);
        free(offer);
    }
    while (host.primary_devices != NULL) {
        struct dxwl_primary_device *device = host.primary_devices;
        host.primary_devices = device->next;
        free(device);
    }
    while (host.drags != NULL) {
        struct dxwl_drag *drag = host.drags;
        host.drags = drag->next;
        free(drag);
    }
    host.current_source = 0;
    host.selection_offer = 0;
    host.current_primary_source = 0;
    host.primary_selection_offer = 0;
}
int dxwl_data_read(int32_t offer_id, const char *mime)
{
    struct dxwl_data_offer *offer = find_offer(offer_id);
    struct dxwl_data_source *source;
    int fds[2];
    int sent;
    if (offer == NULL || mime == NULL)
        return DXWL_ERR;
    source = find_source(offer->source);
    if (source == NULL || source->host || source->resource == NULL)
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
int dxwl_data_source(int32_t seat_id, const char *mimes)
{
    struct dxwl_data_source *source;
    if (seat_id != host.seat.id)
        return DXWL_ERR;
    source = calloc(1, sizeof(*source));
    if (source == NULL)
        return DXWL_ERR;
    source->id = host.next_source++;
    source->seat = seat_id;
    source->host = 1;
    source_add_mimes(source, mimes);
    source->next = host.sources;
    host.sources = source;
    {
        struct dxwl_data_source *previous = find_source(host.current_source);
        if (previous != NULL && previous->resource != NULL)
            wl_data_source_send_cancelled(previous->resource);
    }
    host.current_source = source->id;
    broadcast_selection();
    return source->id;
}
int dxwl_data_source_destroy(int32_t source_id)
{
    struct dxwl_data_source *source = find_source(source_id);
    if (source == NULL)
        return DXWL_ERR;
    if (!source->host) {
        if (source->resource != NULL)
            wl_resource_destroy(source->resource);
        return DXWL_OK;
    }
    if (host.current_source == source_id) {
        host.current_source = 0;
        broadcast_selection();
    }
    if (host.selection_offer != 0) {
        struct dxwl_data_offer *offer = find_offer(host.selection_offer);
        if (offer != NULL && offer->source == source_id) {
            free_offer(offer);
            host.selection_offer = 0;
        }
    }
    drop_offers_of(source_id);
    token_cleanup_source(source_id);
    unlink_source(source);
    free(source);
    return DXWL_OK;
}
int dxwl_selection_offer(int32_t seat_id, int32_t offer_id)
{
    struct dxwl_data_offer *offer = find_offer(offer_id);
    struct dxwl_data_source *source;
    if (seat_id != host.seat.id || offer == NULL)
        return DXWL_ERR;
    source = find_source(offer->source);
    if (source == NULL)
        return DXWL_ERR;
    host.current_source = source->id;
    broadcast_selection();
    return DXWL_OK;
}
