#include "internal.h"

/* --- event sink ----------------------------------------------------------- */

void set_text(dxwl_event *event, const char *text)
{
    size_t index = 0;

    if (text == NULL)
        return;
    while (index + 1 < DXWL_TEXT && text[index] != '\0') {
        char letter = text[index];

        event->text[index] = letter == '\n' || letter == '\r' ? ' ' : letter;
        index++;
    }
    event->text[index] = '\0';
}

void queue_event_ack(int32_t count)
{
    while (host.event_head != NULL && host.event_pending > 0 && count > 0) {
        struct dxwl_event_chunk *head = host.event_head;

        host.event_head_index++;
        host.event_pending--;
        count--;
        if (host.event_head_index < DXWL_EVENT_CHUNK && host.event_pending > 0)
            continue;
        if (host.event_head == host.event_tail && head->next == NULL && host.event_pending == 0) {
            host.event_head = NULL;
            host.event_tail = NULL;
            host.event_head_index = 0;
            host.event_tail_index = 0;
            free(head);
            continue;
        }
        if (host.event_head_index >= DXWL_EVENT_CHUNK || host.event_pending == 0) {
            host.event_head = head->next;
            host.event_head_index = 0;
            free(head);
        }
    }
}

void free_event_queue(void)
{
    struct dxwl_event_chunk *chunk = host.event_head;

    while (chunk != NULL) {
        struct dxwl_event_chunk *next = chunk->next;

        free(chunk);
        chunk = next;
    }
    host.event_head = NULL;
    host.event_tail = NULL;
    host.event_head_index = 0;
    host.event_tail_index = 0;
    host.event_pending = 0;
}

/* rt:ffi delivers callbacks after the native call returns, so an event must
 * outlive the emitting stack frame. Chunked growth keeps every pointer the
 * trampoline recorded valid until dxwl_event_ack() or dxwl_stop(). */
dxwl_event *next_event_slot(void)
{
    struct dxwl_event_chunk *chunk;

    if (host.event_pending >= DXWL_EVENT_MAX) {
        host.events_dropped++;
        return NULL;
    }
    if (host.event_tail == NULL || host.event_tail_index >= DXWL_EVENT_CHUNK) {
        chunk = calloc(1, sizeof(*chunk));
        if (chunk == NULL) {
            host.events_dropped++;
            return NULL;
        }
        if (host.event_tail != NULL)
            host.event_tail->next = chunk;
        else {
            host.event_head = chunk;
            host.event_head_index = 0;
        }
        host.event_tail = chunk;
        host.event_tail_index = 0;
    }
    return &host.event_tail->events[host.event_tail_index++];
}

void emit_record(dxwl_event *event)
{
    dxwl_event *stored;

    if (host.sink.cb == NULL)
        return;
    stored = next_event_slot();
    if (stored == NULL)
        return;
    *stored = *event;
    host.event_pending++;
    host.sink.cb(host.sink.user, stored);
}

void emit_event(int32_t type, int32_t a, int32_t b)
{
    dxwl_event event;

    memset(&event, 0, sizeof(event));
    event.type = type;
    event.a = a;
    event.b = b;
    event.fd = -1;
    emit_record(&event);
}

void emit_event4(int32_t type, int32_t a, int32_t b, int32_t c, int32_t d)
{
    dxwl_event event;

    memset(&event, 0, sizeof(event));
    event.type = type;
    event.a = a;
    event.b = b;
    event.c = c;
    event.d = d;
    event.fd = -1;
    emit_record(&event);
}

void emit_text(int32_t type, int32_t a, const char *text)
{
    dxwl_event event;

    memset(&event, 0, sizeof(event));
    event.type = type;
    event.a = a;
    event.fd = -1;
    set_text(&event, text);
    emit_record(&event);
}

/* Mime lists are newline separated on the wire, so they bypass set_text(). */
void emit_mime_event(int32_t type, int32_t a, int32_t b, const char *text)
{
    dxwl_event event;
    size_t index = 0;

    memset(&event, 0, sizeof(event));
    event.type = type;
    event.a = a;
    event.b = b;
    event.fd = -1;
    if (text != NULL)
        while (index + 1 < DXWL_TEXT && text[index] != '\0') {
            event.text[index] = text[index];
            index++;
        }
    event.text[index] = '\0';
    emit_record(&event);
}

void emit_buffer(int32_t type, int32_t surface, struct dxwl_buffer *buffer,
                        int32_t offset_x, int32_t offset_y)
{
    dxwl_event event;

    memset(&event, 0, sizeof(event));
    event.type = type;
    event.a = surface;
    event.b = buffer == NULL ? -1 : buffer->id;
    event.c = offset_x;
    event.d = offset_y;
    event.fd = -1;
    if (buffer != NULL) {
        event.width = buffer->width;
        event.height = buffer->height;
        event.stride = buffer->stride;
        event.format = buffer->format;
    }
    emit_record(&event);
}

void post_error(struct wl_resource *resource, uint32_t code, const char *message)
{
    dxwl_event event;
    char combined[DXWL_TEXT];
    int32_t client = -1;
    int32_t object = 0;

    if (resource != NULL) {
        client = client_id_for(wl_resource_get_client(resource));
        object = (int32_t)wl_resource_get_id(resource);
    }
    snprintf(combined, sizeof(combined), "client %d object %d: %s", client, object,
             message == NULL ? "error" : message);
    snprintf(host.error_text, sizeof(host.error_text), "%s", combined);
    memset(&event, 0, sizeof(event));
    event.type = DXWL_EV_ERROR;
    event.a = (int32_t)code;
    event.b = client;
    event.c = object;
    event.fd = -1;
    set_text(&event, combined);
    emit_record(&event);
    wl_resource_post_error(resource, code, "%s", message == NULL ? "error" : message);
}

void defer_close(int fd)
{
    struct dxwl_pending_fd *entry;

    if (fd < 0)
        return;
    entry = calloc(1, sizeof(*entry));
    if (entry == NULL) {
        close(fd);
        return;
    }
    entry->fd = fd;
    if (host.pending_fds_tail != NULL)
        host.pending_fds_tail->next = entry;
    else
        host.pending_fds = entry;
    host.pending_fds_tail = entry;
}

void flush_pending_fds(void)
{
    while (host.pending_fds != NULL) {
        struct dxwl_pending_fd *entry = host.pending_fds;

        host.pending_fds = entry->next;
        if (host.pending_fds == NULL)
            host.pending_fds_tail = NULL;
        close(entry->fd);
        free(entry);
    }
}

/* Post an fd to a client: hand libwayland a duplicate and close it only after
 * the next flush, because the wire fd is written by sendmsg/flush. */
int post_client_fd(int fd, int *out)
{
    int copy = dup(fd);

    if (copy < 0)
        return -1;
    *out = copy;
    return 0;
}

/* --- object tables -------------------------------------------------------- */

struct dxwl_surface *find_surface(int32_t id)
{
    struct dxwl_surface *surface;

    for (surface = host.surfaces; surface != NULL; surface = surface->next)
        if (surface->id == id && !surface->dead)
            return surface;
    return NULL;
}

struct dxwl_buffer *find_buffer(int32_t id)
{
    struct dxwl_buffer *buffer;

    for (buffer = host.buffers; buffer != NULL; buffer = buffer->next)
        if (buffer->id == id)
            return buffer;
    return NULL;
}

struct dxwl_callback *find_callback(int32_t id)
{
    struct dxwl_callback *callback;

    for (callback = host.callbacks; callback != NULL; callback = callback->next)
        if (callback->id == id)
            return callback;
    return NULL;
}

struct dxwl_presentation_feedback *find_feedback(int32_t id)
{
    struct dxwl_presentation_feedback *feedback;

    for (feedback = host.feedbacks; feedback != NULL; feedback = feedback->next)
        if (feedback->id == id)
            return feedback;
    return NULL;
}

int32_t client_id_for(struct wl_client *client)
{
    struct dxwl_client *entry;

    for (entry = host.clients; entry != NULL; entry = entry->next)
        if (entry->client == client)
            return entry->id;
    return -1;
}

int32_t surface_client_id(struct dxwl_surface *surface)
{
    if (surface == NULL)
        return -1;
    if (surface->client_id > 0)
        return surface->client_id;
    surface->client_id = client_id_for(surface->client);
    return surface->client_id;
}

int resource_matches_focus(struct wl_resource *resource, int32_t focus_id)
{
    if (resource == NULL || focus_id <= 0)
        return 0;
    return client_id_for(wl_resource_get_client(resource)) == focus_id;
}

int64_t now_ms(void)
{
    struct timespec ts;

    if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0)
        return 0;
    return (int64_t)ts.tv_sec * 1000 + ts.tv_nsec / 1000000;
}

void clear_surface_focus(struct dxwl_surface *surface)
{
    if (surface == NULL)
        return;
    if (host.seat.keyboard_focus_surface == surface->id) {
        host.seat.keyboard_focus = 0;
        host.seat.keyboard_focus_surface = 0;
    }
    if (host.seat.pointer_focus_surface == surface->id) {
        host.seat.pointer_focus = 0;
        host.seat.pointer_focus_surface = 0;
    }
}

void unlink_surface(struct dxwl_surface *surface)
{
    struct dxwl_surface **link = &host.surfaces;

    while (*link != NULL && *link != surface)
        link = &(*link)->next;
    if (*link != NULL)
        *link = surface->next;
    surface->next = NULL;
}

void unlink_buffer(struct dxwl_buffer *buffer)
{
    struct dxwl_buffer **link = &host.buffers;

    while (*link != NULL && *link != buffer)
        link = &(*link)->next;
    if (*link != NULL)
        *link = buffer->next;
    buffer->next = NULL;
}

void unlink_pool(struct dxwl_pool *pool)
{
    struct dxwl_pool **link = &host.pools;

    while (*link != NULL && *link != pool)
        link = &(*link)->next;
    if (*link != NULL)
        *link = pool->next;
    pool->next = NULL;
}

void unlink_callback(struct dxwl_callback *callback)
{
    struct dxwl_callback **link = &host.callbacks;

    while (*link != NULL && *link != callback)
        link = &(*link)->next;
    if (*link != NULL)
        *link = callback->next;
    callback->next = NULL;
}

void unlink_feedback(struct dxwl_presentation_feedback *feedback)
{
    struct dxwl_presentation_feedback **link = &host.feedbacks;

    while (*link != NULL && *link != feedback)
        link = &(*link)->next;
    if (*link != NULL)
        *link = feedback->next;
    feedback->next = NULL;
}

void drop_pool_reference(struct dxwl_pool *pool)
{
    if (pool == NULL || --pool->references > 0)
        return;
    unlink_pool(pool);
    if (pool->data != NULL)
        munmap(pool->data, pool->size);
    if (pool->fd >= 0)
        close(pool->fd);
    free(pool);
}

void region_state_clear(struct dxwl_region_state *state)
{
    if (state == NULL)
        return;
    free(state->rects);
    state->rects = NULL;
    state->count = 0;
    state->capacity = 0;
    state->present = 0;
}

void region_state_copy(struct dxwl_region_state *dst, const struct dxwl_rect *rects, int count)
{
    struct dxwl_rect *copy = NULL;

    if (dst == NULL)
        return;
    if (count > 0) {
        copy = malloc((size_t)count * sizeof(*copy));
        if (copy != NULL)
            memcpy(copy, rects, (size_t)count * sizeof(*copy));
        else
            count = 0;
    }
    free(dst->rects);
    dst->rects = copy;
    dst->count = copy == NULL ? 0 : count;
    dst->capacity = dst->count;
    dst->present = 1;
}

void emit_region_state(struct dxwl_surface *surface, int kind, const struct dxwl_region_state *state)
{
    int index;

    emit_event4(DXWL_EV_REGION_RESET, surface->id, kind, 0, 0);
    if (state == NULL)
        return;
    for (index = 0; index < state->count; index++) {
        dxwl_event event;

        memset(&event, 0, sizeof(event));
        event.type = DXWL_EV_REGION_RECT;
        event.a = surface->id;
        event.b = kind;
        event.c = state->rects[index].x;
        event.d = state->rects[index].y;
        event.width = (uint32_t)state->rects[index].width;
        event.height = (uint32_t)state->rects[index].height;
        event.fd = -1;
        emit_record(&event);
    }
}

void surface_free_region_states(struct dxwl_surface *surface)
{
    if (surface == NULL)
        return;
    region_state_clear(&surface->pending_input);
    region_state_clear(&surface->current_input);
    region_state_clear(&surface->pending_opaque);
    region_state_clear(&surface->current_opaque);
}

/* --- clients -------------------------------------------------------------- */

void client_destroyed(struct wl_listener *listener, void *data)
{
    struct dxwl_client *entry = (struct dxwl_client *)((char *)listener -
                                                       offsetof(struct dxwl_client, destroy));
    struct dxwl_client **link = &host.clients;

    UNUSED(data);
    if (host.seat.keyboard_focus == entry->id) {
        host.seat.keyboard_focus = 0;
        host.seat.keyboard_focus_surface = 0;
    }
    if (host.seat.pointer_focus == entry->id) {
        host.seat.pointer_focus = 0;
        host.seat.pointer_focus_surface = 0;
    }
    token_cleanup_client(entry->id);
    while (*link != NULL && *link != entry)
        link = &(*link)->next;
    if (*link != NULL)
        *link = entry->next;
    emit_event(DXWL_EV_CLIENT_DEL, entry->id, 0);
    free(entry);
}

void client_created(struct wl_listener *listener, void *data)
{
    struct dxwl_client *entry = calloc(1, sizeof(*entry));

    UNUSED(listener);
    if (entry == NULL)
        return;
    entry->id = host.next_client++;
    entry->client = data;
    entry->destroy.notify = client_destroyed;
    wl_client_add_destroy_listener(entry->client, &entry->destroy);
    entry->next = host.clients;
    host.clients = entry;
    emit_event(DXWL_EV_CLIENT_ADD, entry->id, 0);
}

