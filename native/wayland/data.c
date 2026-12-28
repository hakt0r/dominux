#include "internal.h"
struct dxwl_data_source *find_source(int32_t id)
{
    struct dxwl_data_source *source;
    for (source = host.sources; source != NULL; source = source->next)
        if (source->id == id)
            return source;
    return NULL;
}
struct dxwl_data_offer *find_offer(int32_t id)
{
    struct dxwl_data_offer *offer;
    for (offer = host.offers; offer != NULL; offer = offer->next)
        if (offer->id == id)
            return offer;
    return NULL;
}
struct dxwl_data_token *find_token(int32_t token)
{
    struct dxwl_data_token *entry;
    for (entry = host.tokens; entry != NULL; entry = entry->next)
        if (entry->token == token)
            return entry;
    return NULL;
}
void unlink_source(struct dxwl_data_source *source)
{
    UNLINK_NODE(host.sources, struct dxwl_data_source, source);
    source->next = NULL;
}
void unlink_offer(struct dxwl_data_offer *offer)
{
    UNLINK_NODE(host.offers, struct dxwl_data_offer, offer);
    offer->next = NULL;
}
void unlink_device(struct dxwl_data_device *device)
{
    UNLINK_NODE(host.devices, struct dxwl_data_device, device);
    device->next = NULL;
}
void unlink_token(struct dxwl_data_token *entry)
{
    UNLINK_NODE(host.tokens, struct dxwl_data_token, entry);
    entry->next = NULL;
}
void free_offer(struct dxwl_data_offer *offer)
{
    unlink_offer(offer);
    free(offer);
}
int source_add_mime(struct dxwl_data_source *source, const char *mime)
{
    int index;
    if (mime == NULL || mime[0] == '\0')
        return DXWL_ERR;
    for (index = 0; index < source->mime_count; index++)
        if (strcmp(source->mimes[index], mime) == 0)
            return DXWL_OK;
    if (source->mime_count >= DXWL_MIME_COUNT)
        return DXWL_ERR;
    snprintf(source->mimes[source->mime_count], DXWL_MIME_LEN, "%s", mime);
    source->mime_count++;
    return DXWL_OK;
}
void source_add_mimes(struct dxwl_data_source *source, const char *text)
{
    const char *start = text;
    if (text == NULL)
        return;
    for (;;) {
        const char *end = strchr(start, '\n');
        size_t length = end == NULL ? strlen(start) : (size_t)(end - start);
        char mime[DXWL_MIME_LEN];
        if (length >= DXWL_MIME_LEN)
            length = DXWL_MIME_LEN - 1;
        if (length > 0) {
            memcpy(mime, start, length);
            mime[length] = '\0';
            source_add_mime(source, mime);
        }
        if (end == NULL)
            break;
        start = end + 1;
    }
}
void source_join_mimes(struct dxwl_data_source *source, char *out, size_t size)
{
    size_t used = 0;
    int index;
    for (index = 0; index < source->mime_count; index++) {
        size_t length = strlen(source->mimes[index]);
        size_t extra = (index == 0 ? 0 : 1) + length;
        if (used + extra + 1 > size)
            break;
        if (index > 0)
            out[used++] = '\n';
        memcpy(out + used, source->mimes[index], length);
        used += length;
    }
    out[used] = '\0';
}
struct dxwl_data_offer *offer_new(struct wl_client *client, struct wl_resource *device, int32_t source_id)
{
    struct dxwl_data_offer *offer = calloc(1, sizeof(*offer));
    if (offer == NULL)
        return NULL;
    offer->id = host.next_offer++;
    offer->source = source_id;
    offer->client = client;
    offer->device = device;
    offer->next = host.offers;
    host.offers = offer;
    return offer;
}
void offer_destroyed(struct wl_resource *resource)
{
    struct dxwl_data_offer *offer = wl_resource_get_user_data(resource);
    if (offer == NULL)
        return;
    unlink_offer(offer);
    free(offer);
}
void source_destroyed(struct wl_resource *resource)
{
    struct dxwl_data_source *source = wl_resource_get_user_data(resource);
    if (source == NULL)
        return;
    unlink_source(source);
    token_cleanup_source(source->id);
    if (source->primary) {
        if (host.primary_selection_offer != 0) {
            struct dxwl_data_offer *offer = find_offer(host.primary_selection_offer);
            if (offer != NULL && offer->source == source->id) {
                free_offer(offer);
                host.primary_selection_offer = 0;
            }
        }
        if (host.current_primary_source == source->id) {
            host.current_primary_source = 0;
            broadcast_primary_selection();
            emit_event4(DXWL_EV_PRIMARY_SELECTION, 0, host.seat.id, 0, 0);
        }
        drop_offers_of(source->id);
        emit_event(DXWL_EV_PRIMARY_CANCELLED, source->id, 0);
        free(source);
        return;
    }
    drag_source_destroyed(source->id);
    if (host.selection_offer != 0) {
        struct dxwl_data_offer *offer = find_offer(host.selection_offer);
        if (offer != NULL && offer->source == source->id) {
            free_offer(offer);
            host.selection_offer = 0;
        }
    }
    if (host.current_source == source->id) {
        host.current_source = 0;
        broadcast_selection();
        emit_event(DXWL_EV_SELECTION, 0, host.seat.id);
    }
    emit_event(DXWL_EV_DATA_CANCELLED, source->id, 0);
    free(source);
}
void source_offer(struct wl_client *client, struct wl_resource *resource, const char *mime)
{
    struct dxwl_data_source *source = wl_resource_get_user_data(resource);
    UNUSED(client);
    if (source != NULL)
        source_add_mime(source, mime);
}
void source_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}
void source_set_actions(struct wl_client *client, struct wl_resource *resource, uint32_t dnd_actions)
{
    struct dxwl_data_source *source = wl_resource_get_user_data(resource);
    UNUSED(client);
    if (source != NULL)
        source->dnd_actions = dnd_actions;
}
const struct wl_data_source_interface source_implementation = {
    .offer = source_offer,
    .destroy = source_destroy,
    .set_actions = source_set_actions,
};
void offer_accept(struct wl_client *client, struct wl_resource *resource, uint32_t serial, const char *mime_type)
{
    struct dxwl_data_offer *offer = wl_resource_get_user_data(resource);
    dxwl_event event;
    UNUSED(client);
    if (offer == NULL || !offer->target)
        return;
    offer->accepted = mime_type != NULL;
    if (mime_type != NULL)
        snprintf(offer->accepted_mime, sizeof(offer->accepted_mime), "%s", mime_type);
    memset(&event, 0, sizeof(event));
    event.type = DXWL_EV_DRAG_ACCEPT;
    event.a = offer->drag_id;
    event.b = (int32_t)serial;
    event.c = (int32_t)offer->dnd_actions;
    event.fd = -1;
    if (mime_type != NULL) {
        size_t index = 0;
        while (index + 1 < DXWL_TEXT && mime_type[index] != '\0') {
            event.text[index] = mime_type[index];
            index++;
        }
        event.text[index] = '\0';
    }
    emit_record(&event);
}
void offer_receive(struct wl_client *client, struct wl_resource *resource, const char *mime_type, int32_t fd)
{
    struct dxwl_data_offer *offer = wl_resource_get_user_data(resource);
    struct dxwl_data_source *source;
    struct dxwl_data_token *token;
    int sent;
    UNUSED(client);
    if (offer == NULL || mime_type == NULL) {
        close(fd);
        return;
    }
    if (offer->source <= 0 && offer->drag_id > 0) {
        token = token_new(fd, client_id_for(client), offer->drag_id);
        if (token == NULL) {
            close(fd);
            return;
        }
        emit_mime_event(DXWL_EV_DATA_SEND, offer->drag_id, token->token, mime_type);
        return;
    }
    source = find_source(offer->source);
    if (source == NULL) {
        close(fd);
        return;
    }
    if (source->host) {
        token = token_new(fd, client_id_for(client), source->id);
        if (token == NULL) {
            close(fd);
            return;
        }
        token->primary = source->primary;
        emit_mime_event(source->primary ? DXWL_EV_PRIMARY_SEND : DXWL_EV_DATA_SEND, source->id, token->token,
                        mime_type);
        return;
    }
    if (source->resource == NULL) {
        close(fd);
        return;
    }
    if (post_client_fd(fd, &sent) != 0) {
        close(fd);
        return;
    }
    close(fd);
    if (source->primary)
        wl_resource_post_event(source->resource, 0, mime_type, sent);
    else
        wl_data_source_send_send(source->resource, mime_type, sent);
    defer_close(sent);
}
void offer_destroy_request(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}
void offer_finish(struct wl_client *client, struct wl_resource *resource)
{
    struct dxwl_data_offer *offer = wl_resource_get_user_data(resource);
    struct dxwl_drag *drag;
    uint32_t action;
    UNUSED(client);
    if (offer == NULL || !offer->target)
        return;
    action = offer->action != 0 ? offer->action : offer->preferred_action;
    drag = find_drag(offer->drag_id);
    if (drag != NULL && drag->source_id > 0)
        emit_event4(DXWL_EV_DRAG_FINISH, drag->id, (int32_t)action, 0, 0);
    else
        emit_event4(DXWL_EV_DRAG_TARGET_FINISH, offer->drag_id, (int32_t)action, 0, 0);
}
void offer_set_actions(struct wl_client *client, struct wl_resource *resource, uint32_t dnd_actions,
                       uint32_t preferred_action)
{
    struct dxwl_data_offer *offer = wl_resource_get_user_data(resource);
    UNUSED(client);
    if (offer == NULL || !offer->target)
        return;
    offer->dnd_actions = dnd_actions;
    offer->preferred_action = preferred_action;
    offer->action = preferred_action;
    emit_event4(DXWL_EV_DRAG_TARGET_ACTIONS, offer->drag_id, (int32_t)dnd_actions, (int32_t)preferred_action, 0);
}
const struct wl_data_offer_interface offer_implementation = {
    .accept = offer_accept,
    .receive = offer_receive,
    .destroy = offer_destroy_request,
    .finish = offer_finish,
    .set_actions = offer_set_actions,
};
void send_selection_to_device(struct dxwl_data_device *device)
{
    struct dxwl_data_source *source = find_source(host.current_source);
    struct dxwl_data_offer *offer;
    int index;
    if (source == NULL) {
        wl_data_device_send_selection(device->resource, NULL);
        return;
    }
    offer = offer_new(device->client, device->resource, source->id);
    if (offer == NULL)
        return;
    offer->resource =
        wl_resource_create(device->client, &wl_data_offer_interface, wl_resource_get_version(device->resource), 0);
    if (offer->resource == NULL) {
        free_offer(offer);
        return;
    }
    wl_resource_set_implementation(offer->resource, &offer_implementation, offer, offer_destroyed);
    wl_data_device_send_data_offer(device->resource, offer->resource);
    for (index = 0; index < source->mime_count; index++)
        wl_data_offer_send_offer(offer->resource, source->mimes[index]);
    wl_data_device_send_selection(device->resource, offer->resource);
}
void broadcast_selection(void)
{
    struct dxwl_data_device *device;
    for (device = host.devices; device != NULL; device = device->next)
        send_selection_to_device(device);
}
