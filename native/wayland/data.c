#include "internal.h"

void broadcast_primary_selection(void);
static struct dxwl_drag *find_drag(int32_t id);
static void drop_drag(int32_t id);
static void drag_source_destroyed(int32_t source_id);
static void emit_source_mime_chunks(int32_t type, int32_t offer, int32_t seat, struct dxwl_data_source *source);
static char *source_text_of(struct dxwl_data_source *source);

/* --- wl_data_device_manager / wl_data_source / wl_data_offer --------------- */

static const struct wl_data_source_interface source_implementation;
static const struct wl_data_offer_interface offer_implementation;
static const struct wl_data_device_interface device_implementation;
static const struct wl_data_device_manager_interface manager_implementation;

void broadcast_selection(void);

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
    struct dxwl_data_source **link = &host.sources;

    while (*link != NULL && *link != source)
        link = &(*link)->next;
    if (*link != NULL)
        *link = source->next;
    source->next = NULL;
}

void unlink_offer(struct dxwl_data_offer *offer)
{
    struct dxwl_data_offer **link = &host.offers;

    while (*link != NULL && *link != offer)
        link = &(*link)->next;
    if (*link != NULL)
        *link = offer->next;
    offer->next = NULL;
}

void unlink_device(struct dxwl_data_device *device)
{
    struct dxwl_data_device **link = &host.devices;

    while (*link != NULL && *link != device)
        link = &(*link)->next;
    if (*link != NULL)
        *link = device->next;
    device->next = NULL;
}

void unlink_token(struct dxwl_data_token *entry)
{
    struct dxwl_data_token **link = &host.tokens;

    while (*link != NULL && *link != entry)
        link = &(*link)->next;
    if (*link != NULL)
        *link = entry->next;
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

struct dxwl_data_offer *offer_new(struct wl_client *client, struct wl_resource *device,
                                         int32_t source_id)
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

struct dxwl_data_token *token_new(int fd, int32_t client_id, int32_t source_id)
{
    struct dxwl_data_token *entry = calloc(1, sizeof(*entry));
    int flags;

    if (entry == NULL)
        return NULL;
    flags = fcntl(fd, F_GETFL, 0);
    if (flags >= 0)
        fcntl(fd, F_SETFL, flags | O_NONBLOCK);
    entry->token = host.next_token++;
    entry->client_id = client_id;
    entry->source_id = source_id;
    entry->fd = fd;
    entry->next = host.tokens;
    host.tokens = entry;
    return entry;
}

void token_free(struct dxwl_data_token *entry)
{
    if (entry == NULL)
        return;
    unlink_token(entry);
    if (entry->fd >= 0)
        close(entry->fd);
    free(entry->data);
    free(entry);
}

void token_cleanup_client(int32_t client_id)
{
    struct dxwl_data_token *entry = host.tokens;

    while (entry != NULL) {
        struct dxwl_data_token *next = entry->next;

        if (client_id > 0 && entry->client_id == client_id)
            token_free(entry);
        entry = next;
    }
}

void token_cleanup_source(int32_t source_id)
{
    struct dxwl_data_token *entry = host.tokens;

    while (entry != NULL) {
        struct dxwl_data_token *next = entry->next;

        if (source_id > 0 && entry->source_id == source_id)
            token_free(entry);
        entry = next;
    }
}

void token_pump(struct dxwl_data_token *entry, size_t *budget)
{
    while (entry->offset < entry->length && *budget > 0) {
        size_t left = entry->length - entry->offset;
        size_t count = left < *budget ? left : *budget;
        ssize_t written = write(entry->fd, entry->data + entry->offset, count);

        if (written < 0) {
            if (errno == EINTR)
                continue;
            if (errno == EAGAIN || errno == EWOULDBLOCK)
                return;
            token_free(entry);
            return;
        }
        if (written == 0)
            return;
        entry->offset += (size_t)written;
        *budget -= (size_t)written;
    }
    if (entry->complete && entry->offset >= entry->length)
        token_free(entry);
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

void source_set_actions(struct wl_client *client, struct wl_resource *resource,
                               uint32_t dnd_actions)
{
    struct dxwl_data_source *source = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (source != NULL)
        source->dnd_actions = dnd_actions;
}

static const struct wl_data_source_interface source_implementation = {
    .offer = source_offer,
    .destroy = source_destroy,
    .set_actions = source_set_actions,
};

void offer_accept(struct wl_client *client, struct wl_resource *resource, uint32_t serial,
                         const char *mime_type)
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

void offer_receive(struct wl_client *client, struct wl_resource *resource,
                          const char *mime_type, int32_t fd)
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
        emit_mime_event(source->primary ? DXWL_EV_PRIMARY_SEND : DXWL_EV_DATA_SEND,
                        source->id, token->token, mime_type);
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

void offer_set_actions(struct wl_client *client, struct wl_resource *resource,
                              uint32_t dnd_actions, uint32_t preferred_action)
{
    struct dxwl_data_offer *offer = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (offer == NULL || !offer->target)
        return;
    offer->dnd_actions = dnd_actions;
    offer->preferred_action = preferred_action;
    offer->action = preferred_action;
    emit_event4(DXWL_EV_DRAG_TARGET_ACTIONS, offer->drag_id, (int32_t)dnd_actions,
                (int32_t)preferred_action, 0);
}

static const struct wl_data_offer_interface offer_implementation = {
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
    offer->resource = wl_resource_create(device->client, &wl_data_offer_interface,
                                         wl_resource_get_version(device->resource), 0);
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

void device_start_drag(struct wl_client *client, struct wl_resource *resource,
                              struct wl_resource *source_resource, struct wl_resource *origin_resource,
                              struct wl_resource *icon_resource, uint32_t serial)
{
    struct dxwl_data_source *source = source_resource == NULL ? NULL :
                                     wl_resource_get_user_data(source_resource);
    struct dxwl_surface *origin = origin_resource == NULL ? NULL :
                                  wl_resource_get_user_data(origin_resource);
    struct dxwl_surface *icon = icon_resource == NULL ? NULL :
                                wl_resource_get_user_data(icon_resource);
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
    drag->preferred = (drag->actions & 1u) != 0 ? 1u :
                      (drag->actions & 2u) != 0 ? 2u :
                      (drag->actions & 128u) != 0 ? 128u : 0u;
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

void device_set_selection(struct wl_client *client, struct wl_resource *resource,
                                 struct wl_resource *source_resource, uint32_t serial)
{
    struct dxwl_data_source *source = source_resource == NULL ? NULL :
                                     wl_resource_get_user_data(source_resource);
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

void manager_create_data_source(struct wl_client *client, struct wl_resource *resource,
                                       uint32_t id)
{
    struct dxwl_data_source *source = calloc(1, sizeof(*source));

    if (source == NULL) {
        wl_resource_post_no_memory(resource);
        return;
    }
    source->resource = wl_resource_create(client, &wl_data_source_interface,
                                          wl_resource_get_version(resource), id);
    if (source->resource == NULL) {
        free(source);
        wl_resource_post_no_memory(resource);
        return;
    }
    source->id = host.next_source++;
    source->seat = host.seat.id;
    source->host = 0;
    source->client = client;
    wl_resource_set_implementation(source->resource, &source_implementation, source,
                                   source_destroyed);
    source->next = host.sources;
    host.sources = source;
}

void manager_get_data_device(struct wl_client *client, struct wl_resource *resource,
                                    uint32_t id, struct wl_resource *seat_resource)
{
    struct dxwl_data_device *device = calloc(1, sizeof(*device));

    UNUSED(seat_resource);
    if (device == NULL) {
        wl_resource_post_no_memory(resource);
        return;
    }
    device->resource = wl_resource_create(client, &wl_data_device_interface,
                                          wl_resource_get_version(resource), id);
    if (device->resource == NULL) {
        free(device);
        wl_resource_post_no_memory(resource);
        return;
    }
    device->client = client;
    wl_resource_set_implementation(device->resource, &device_implementation, device,
                                   device_destroyed);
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

void bind_data_device_manager(struct wl_client *client, void *data, uint32_t version,
                                     uint32_t id)
{
    struct wl_resource *resource = wl_resource_create(client, &wl_data_device_manager_interface,
                                                      (int)version, id);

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
            } else {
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

static int token_append(struct dxwl_data_token *entry, const char *data, int32_t len)
{
    unsigned char *grown;

    if (len < 0 || (data == NULL && len > 0))
        return DXWL_ERR;
    if (len == 0)
        return DXWL_OK;
    if (entry->offset > 0) {
        size_t remaining = entry->length - entry->offset;

        if (remaining > 0)
            memmove(entry->data, entry->data + entry->offset, remaining);
        entry->length = remaining;
        entry->offset = 0;
    }
    grown = realloc(entry->data, entry->length + (size_t)len);
    if (grown == NULL)
        return DXWL_ERR;
    entry->data = grown;
    memcpy(entry->data + entry->length, data, (size_t)len);
    entry->length += (size_t)len;
    return DXWL_OK;
}

int dxwl_data_supply(int32_t token, const char *data, int32_t len)
{
    struct dxwl_data_token *entry = find_token(token);
    size_t budget = DXWL_DATA_PUMP_BYTES;

    if (entry == NULL)
        return DXWL_ERR;
    if (token_append(entry, data, len) != DXWL_OK) {
        token_free(entry);
        return DXWL_ERR;
    }
    entry->complete = 1;
    token_pump(entry, &budget);
    return DXWL_OK;
}

int dxwl_data_supply_begin(int32_t token)
{
    struct dxwl_data_token *entry = find_token(token);

    if (entry == NULL)
        return DXWL_ERR;
    entry->complete = 0;
    return DXWL_OK;
}

int dxwl_data_supply_chunk(int32_t token, const char *data, int32_t len)
{
    struct dxwl_data_token *entry = find_token(token);
    size_t budget = DXWL_DATA_PUMP_BYTES;

    if (entry == NULL)
        return DXWL_ERR;
    if (token_append(entry, data, len) != DXWL_OK) {
        token_free(entry);
        return DXWL_ERR;
    }
    token_pump(entry, &budget);
    return DXWL_OK;
}

int dxwl_data_supply_end(int32_t token)
{
    struct dxwl_data_token *entry = find_token(token);
    size_t budget = DXWL_DATA_PUMP_BYTES;

    if (entry == NULL)
        return DXWL_ERR;
    entry->complete = 1;
    token_pump(entry, &budget);
    return DXWL_OK;
}

int dxwl_data_pump(void)
{
    struct dxwl_data_token *entry;
    size_t budget = DXWL_DATA_PUMP_BYTES;

    if (host.display == NULL)
        return DXWL_ERR;
    for (entry = host.tokens; entry != NULL && budget > 0;) {
        struct dxwl_data_token *next = entry->next;

        token_pump(entry, &budget);
        entry = next;
    }
    return DXWL_OK;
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



/* --- mime streaming and primary selection --------------------------------- */

static char *source_text_of(struct dxwl_data_source *source)
{
    size_t total = 1;
    size_t used = 0;
    char *text;
    int index;

    if (source == NULL)
        return NULL;
    for (index = 0; index < source->mime_count; index++)
        total += strlen(source->mimes[index]) + 1;
    text = malloc(total);
    if (text == NULL)
        return NULL;
    for (index = 0; index < source->mime_count; index++) {
        size_t length = strlen(source->mimes[index]);

        if (index > 0)
            text[used++] = '\n';
        memcpy(text + used, source->mimes[index], length);
        used += length;
    }
    text[used] = '\0';
    return text;
}

static void emit_source_mime_chunks(int32_t type, int32_t offer, int32_t seat,
                                    struct dxwl_data_source *source)
{
    char *text = source_text_of(source);
    size_t length;
    size_t at = 0;

    if (text == NULL)
        return;
    length = strlen(text);
    while (at < length) {
        char chunk[DXWL_TEXT];
        size_t count = length - at;

        if (count > DXWL_TEXT - 1)
            count = DXWL_TEXT - 1;
        memcpy(chunk, text + at, count);
        chunk[count] = '\0';
        emit_mime_event(type, offer, seat, chunk);
        at += count;
    }
    free(text);
}

struct dxwl_primary_offer_impl {
    void (*receive)(struct wl_client *client, struct wl_resource *resource,
                    const char *mime_type, int32_t fd);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};

struct dxwl_primary_source_impl {
    void (*offer)(struct wl_client *client, struct wl_resource *resource, const char *mime_type);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};

struct dxwl_primary_device_impl {
    void (*set_selection)(struct wl_client *client, struct wl_resource *resource,
                          struct wl_resource *source, uint32_t serial);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};

struct dxwl_primary_manager_impl {
    void (*create_source)(struct wl_client *client, struct wl_resource *resource, uint32_t id);
    void (*get_device)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                       struct wl_resource *seat);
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
    struct dxwl_primary_device **link = &host.primary_devices;
    struct dxwl_data_offer *offer;

    if (device == NULL)
        return;
    while (*link != NULL && *link != device)
        link = &(*link)->next;
    if (*link != NULL)
        *link = device->next;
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
    struct dxwl_data_source *source = source_resource == NULL ? NULL :
                                     wl_resource_get_user_data(source_resource);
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
    iface = device->gtk ? &dxwl_gtk_primary_selection_offer_interface :
                          &dxwl_primary_selection_offer_interface;
    offer->resource = wl_resource_create(device->client, iface, 1, 0);
    if (offer->resource == NULL) {
        free_offer(offer);
        return;
    }
    wl_resource_set_implementation(offer->resource, &primary_offer_implementation, offer,
                                   primary_offer_destroyed);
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

static void primary_manager_create_source(struct wl_client *client, struct wl_resource *resource,
                                          uint32_t id)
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
    source->resource = wl_resource_create(client,
                                          gtk ? &dxwl_gtk_primary_selection_source_interface :
                                                &dxwl_primary_selection_source_interface,
                                          1, id);
    if (source->resource == NULL) {
        free(source);
        wl_resource_post_no_memory(resource);
        return;
    }
    wl_resource_set_implementation(source->resource, &primary_source_implementation, source,
                                   source_destroyed);
    source->next = host.sources;
    host.sources = source;
}

static void primary_manager_get_device(struct wl_client *client, struct wl_resource *resource,
                                       uint32_t id, struct wl_resource *seat)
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
    device->resource = wl_resource_create(client,
                                          gtk ? &dxwl_gtk_primary_selection_device_interface :
                                                &dxwl_primary_selection_device_interface,
                                          1, id);
    if (device->resource == NULL) {
        free(device);
        wl_resource_post_no_memory(resource);
        return;
    }
    wl_resource_set_implementation(device->resource, &primary_device_implementation, device,
                                   primary_device_destroyed);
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

void bind_primary_selection_manager(struct wl_client *client, void *data, uint32_t version,
                                    uint32_t id)
{
    struct wl_resource *resource;

    UNUSED(data);
    if (version > 1)
        version = 1;
    resource = wl_resource_create(client, &dxwl_primary_selection_device_manager_interface,
                                  (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &primary_manager_implementation, NULL, NULL);
}

void bind_gtk_primary_selection_manager(struct wl_client *client, void *data, uint32_t version,
                                        uint32_t id)
{
    struct wl_resource *resource;

    UNUSED(data);
    if (version > 1)
        version = 1;
    resource = wl_resource_create(client, &dxwl_gtk_primary_selection_device_manager_interface,
                                  (int)version, id);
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

int dxwl_primary_supply(int32_t token, const char *data, int32_t len)
{
    return dxwl_data_supply(token, data, len);
}

int dxwl_primary_supply_begin(int32_t token)
{
    return dxwl_data_supply_begin(token);
}

int dxwl_primary_supply_chunk(int32_t token, const char *data, int32_t len)
{
    return dxwl_data_supply_chunk(token, data, len);
}

int dxwl_primary_supply_end(int32_t token)
{
    return dxwl_data_supply_end(token);
}

int dxwl_primary_pump(void)
{
    return dxwl_data_pump();
}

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

/* --- drag and drop -------------------------------------------------------- */

static struct dxwl_drag *find_drag(int32_t id)
{
    struct dxwl_drag *drag;

    for (drag = host.drags; drag != NULL; drag = drag->next)
        if (drag->id == id)
            return drag;
    return NULL;
}

static void drop_drag(int32_t id)
{
    struct dxwl_drag **link = &host.drags;

    while (*link != NULL && (*link)->id != id)
        link = &(*link)->next;
    if (*link == NULL)
        return;
    {
        struct dxwl_drag *drag = *link;

        *link = drag->next;
        free(drag);
    }
}

static void drag_source_destroyed(int32_t source_id)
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

static struct dxwl_data_offer *create_target_offer(struct dxwl_drag *drag,
                                                   struct dxwl_surface *surface)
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
    offer->resource = wl_resource_create(device->client, &wl_data_offer_interface,
                                         wl_resource_get_version(device->resource), 0);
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
    if (source != NULL && source->resource != NULL &&
        wl_resource_get_version(source->resource) >= 3)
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
    if (source != NULL && source->resource != NULL &&
        wl_resource_get_version(source->resource) >= 3)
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
    if (source != NULL && source->resource != NULL &&
        wl_resource_get_version(source->resource) >= 3) {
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
    wl_data_device_send_enter(offer->device, serial, surface->resource,
                              wl_fixed_from_int(x), wl_fixed_from_int(y), offer->resource);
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
    wl_data_device_send_motion(offer->device, (uint32_t)now_ms(), wl_fixed_from_int(x),
                               wl_fixed_from_int(y));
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
