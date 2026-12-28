#include "internal.h"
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
void emit_buffer(int32_t type, int32_t surface, struct dxwl_buffer *buffer, int32_t offset_x, int32_t offset_y)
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
