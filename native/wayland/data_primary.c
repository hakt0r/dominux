#include "internal.h"
struct dxwl_primary_offer_impl {
    void (*receive)(struct wl_client *client, struct wl_resource *resource, const char *mime_type, int32_t fd);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};
struct dxwl_primary_source_impl {
    void (*offer)(struct wl_client *client, struct wl_resource *resource, const char *mime_type);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};
struct dxwl_primary_device_impl {
    void (*set_selection)(struct wl_client *client, struct wl_resource *resource, struct wl_resource *source,
                          uint32_t serial);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};
struct dxwl_primary_manager_impl {
    void (*create_source)(struct wl_client *client, struct wl_resource *resource, uint32_t id);
    void (*get_device)(struct wl_client *client, struct wl_resource *resource, uint32_t id, struct wl_resource *seat);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};
static void primary_offer_destroyed(struct wl_resource *resource)
{
    struct dxwl_data_offer *offer = wl_resource_get_user_data(resource);
    if (offer == NULL)
        return;
    unlink_offer(offer);
    free(offer);
}
static void primary_device_destroyed(struct wl_resource *resource)
{
    struct dxwl_primary_device *device = wl_resource_get_user_data(resource);
    struct dxwl_data_offer *offer;
    if (device == NULL)
        return;
    UNLINK_NODE(host.primary_devices, struct dxwl_primary_device, device);
    offer = host.offers;
    while (offer != NULL) {
        struct dxwl_data_offer *next = offer->next;
        if (offer->device == resource && offer->resource != NULL)
            wl_resource_destroy(offer->resource);
        offer = next;
    }
    free(device);
}
static void primary_device_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}
static void primary_device_set_selection(struct wl_client *client, struct wl_resource *resource,
                                         struct wl_resource *source_resource, uint32_t serial)
{
    struct dxwl_data_source *source = source_resource == NULL ? NULL : wl_resource_get_user_data(source_resource);
    struct dxwl_data_offer *offer;
    UNUSED(client);
    UNUSED(resource);
    UNUSED(serial);
    if (source != NULL && (source->host || !source->primary))
        return;
    {
        struct dxwl_data_source *previous = find_source(host.current_primary_source);
        if (previous != NULL && previous != source && previous->resource != NULL)
            wl_resource_post_event(previous->resource, 1);
    }
    if (host.primary_selection_offer != 0) {
        offer = find_offer(host.primary_selection_offer);
        if (offer != NULL)
            free_offer(offer);
        host.primary_selection_offer = 0;
    }
    host.current_primary_source = source == NULL ? 0 : source->id;
    broadcast_primary_selection();
    if (source == NULL) {
        emit_event4(DXWL_EV_PRIMARY_SELECTION, 0, host.seat.id, 0, 0);
        return;
    }
    offer = offer_new(source->client, NULL, source->id);
    if (offer == NULL)
        return;
    offer->primary = 1;
    host.primary_selection_offer = offer->id;
    emit_source_mime_chunks(DXWL_EV_PRIMARY_OFFER, offer->id, host.seat.id, source);
    emit_event(DXWL_EV_PRIMARY_OFFER_DONE, offer->id, 0);
    emit_event4(DXWL_EV_PRIMARY_SELECTION, offer->id, host.seat.id, 0, 0);
}
static const struct dxwl_primary_device_impl primary_device_implementation = {
    .set_selection = primary_device_set_selection,
    .destroy = primary_device_destroy,
};
static const struct dxwl_primary_offer_impl primary_offer_implementation = {
    .receive = offer_receive,
    .destroy = offer_destroy_request,
};
static const struct dxwl_primary_source_impl primary_source_implementation = {
    .offer = source_offer,
    .destroy = source_destroy,
};
static void send_primary_selection_to_device(struct dxwl_primary_device *device)
{
    struct dxwl_data_source *source = find_source(host.current_primary_source);
    struct dxwl_data_offer *offer;
    const struct wl_interface *iface;
    int index;
    if (source == NULL || !source->primary) {
        wl_resource_post_event(device->resource, 1, NULL);
        return;
    }
    offer = offer_new(device->client, device->resource, source->id);
    if (offer == NULL)
        return;
    offer->primary = 1;
    offer->gtk = device->gtk;
    iface = device->gtk ? &dxwl_gtk_primary_selection_offer_interface : &dxwl_primary_selection_offer_interface;
    offer->resource = wl_resource_create(device->client, iface, 1, 0);
    if (offer->resource == NULL) {
        free_offer(offer);
        return;
    }
    wl_resource_set_implementation(offer->resource, &primary_offer_implementation, offer, primary_offer_destroyed);
    wl_resource_post_event(device->resource, 0, offer->resource);
    for (index = 0; index < source->mime_count; index++)
        wl_resource_post_event(offer->resource, 0, source->mimes[index]);
    wl_resource_post_event(device->resource, 1, offer->resource);
}
void broadcast_primary_selection(void)
{
    struct dxwl_primary_device *device;
    for (device = host.primary_devices; device != NULL; device = device->next)
        send_primary_selection_to_device(device);
}
static void primary_manager_create_source(struct wl_client *client, struct wl_resource *resource, uint32_t id)
{
    struct dxwl_data_source *source = calloc(1, sizeof(*source));
    int gtk = wl_resource_get_user_data(resource) != NULL;
    if (source == NULL) {
        wl_resource_post_no_memory(resource);
        return;
    }
    source->id = host.next_source++;
    source->seat = host.seat.id;
    source->primary = 1;
    source->gtk = gtk;
    source->client = client;
    source->resource = wl_resource_create(
        client, gtk ? &dxwl_gtk_primary_selection_source_interface : &dxwl_primary_selection_source_interface, 1, id);
    if (source->resource == NULL) {
        free(source);
        wl_resource_post_no_memory(resource);
        return;
    }
    wl_resource_set_implementation(source->resource, &primary_source_implementation, source, source_destroyed);
    source->next = host.sources;
    host.sources = source;
}
static void primary_manager_get_device(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                       struct wl_resource *seat)
{
    struct dxwl_primary_device *device = calloc(1, sizeof(*device));
    int gtk = wl_resource_get_user_data(resource) != NULL;
    UNUSED(seat);
    if (device == NULL) {
        wl_resource_post_no_memory(resource);
        return;
    }
    device->client = client;
    device->gtk = gtk;
    device->resource = wl_resource_create(
        client, gtk ? &dxwl_gtk_primary_selection_device_interface : &dxwl_primary_selection_device_interface, 1, id);
    if (device->resource == NULL) {
        free(device);
        wl_resource_post_no_memory(resource);
        return;
    }
    wl_resource_set_implementation(device->resource, &primary_device_implementation, device, primary_device_destroyed);
    device->next = host.primary_devices;
    host.primary_devices = device;
    send_primary_selection_to_device(device);
}
static void primary_manager_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}
static const struct dxwl_primary_manager_impl primary_manager_implementation = {
    .create_source = primary_manager_create_source,
    .get_device = primary_manager_get_device,
    .destroy = primary_manager_destroy,
};
void bind_primary_selection_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource;
    UNUSED(data);
    if (version > 1)
        version = 1;
    resource = wl_resource_create(client, &dxwl_primary_selection_device_manager_interface, (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &primary_manager_implementation, NULL, NULL);
}
void bind_gtk_primary_selection_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource;
    UNUSED(data);
    if (version > 1)
        version = 1;
    resource = wl_resource_create(client, &dxwl_gtk_primary_selection_device_manager_interface, (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &primary_manager_implementation, (void *)1, NULL);
}
int dxwl_primary_read(int32_t offer_id, const char *mime)
{
    struct dxwl_data_offer *offer = find_offer(offer_id);
    struct dxwl_data_source *source;
    int fds[2];
    int sent;
    if (offer == NULL || !offer->primary || mime == NULL)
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
    wl_resource_post_event(source->resource, 0, mime, sent);
    defer_close(sent);
    return fds[0];
}
int dxwl_primary_source(int32_t seat_id, const char *mimes)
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
    source->primary = 1;
    source_add_mimes(source, mimes);
    source->next = host.sources;
    host.sources = source;
    {
        struct dxwl_data_source *previous = find_source(host.current_primary_source);
        if (previous != NULL && previous->resource != NULL)
            wl_resource_post_event(previous->resource, 1);
    }
    host.current_primary_source = source->id;
    broadcast_primary_selection();
    return source->id;
}
int dxwl_primary_supply(int32_t token, const char *data, int32_t len) { return dxwl_data_supply(token, data, len); }
int dxwl_primary_supply_begin(int32_t token) { return dxwl_data_supply_begin(token); }
int dxwl_primary_supply_chunk(int32_t token, const char *data, int32_t len)
{
    return dxwl_data_supply_chunk(token, data, len);
}
int dxwl_primary_supply_end(int32_t token) { return dxwl_data_supply_end(token); }
int dxwl_primary_pump(void) { return dxwl_data_pump(); }
int dxwl_primary_source_destroy(int32_t source_id)
{
    struct dxwl_data_source *source = find_source(source_id);
    if (source == NULL || !source->primary)
        return DXWL_ERR;
    if (!source->host) {
        if (source->resource != NULL)
            wl_resource_destroy(source->resource);
        return DXWL_OK;
    }
    if (host.current_primary_source == source_id) {
        host.current_primary_source = 0;
        broadcast_primary_selection();
        emit_event4(DXWL_EV_PRIMARY_SELECTION, 0, host.seat.id, 0, 0);
    }
    if (host.primary_selection_offer != 0) {
        struct dxwl_data_offer *offer = find_offer(host.primary_selection_offer);
        if (offer != NULL && offer->source == source_id) {
            free_offer(offer);
            host.primary_selection_offer = 0;
        }
    }
    drop_offers_of(source_id);
    token_cleanup_source(source_id);
    unlink_source(source);
    emit_event(DXWL_EV_PRIMARY_CANCELLED, source_id, 0);
    free(source);
    return DXWL_OK;
}
