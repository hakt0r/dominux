#include "internal.h"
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
    UNLINK_NODE(host.surfaces, struct dxwl_surface, surface);
    surface->next = NULL;
}
void unlink_buffer(struct dxwl_buffer *buffer)
{
    UNLINK_NODE(host.buffers, struct dxwl_buffer, buffer);
    buffer->next = NULL;
}
void unlink_pool(struct dxwl_pool *pool)
{
    UNLINK_NODE(host.pools, struct dxwl_pool, pool);
    pool->next = NULL;
}
void unlink_callback(struct dxwl_callback *callback)
{
    UNLINK_NODE(host.callbacks, struct dxwl_callback, callback);
    callback->next = NULL;
}
void unlink_feedback(struct dxwl_presentation_feedback *feedback)
{
    UNLINK_NODE(host.feedbacks, struct dxwl_presentation_feedback, feedback);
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
void client_destroyed(struct wl_listener *listener, void *data)
{
    struct dxwl_client *entry = (struct dxwl_client *)((char *)listener - offsetof(struct dxwl_client, destroy));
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
    UNLINK_NODE(host.clients, struct dxwl_client, entry);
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
