#include "internal.h"

/* --- xdg_toplevel_icon_v1 ------------------------------------------------- */

struct dxwl_icon_manager_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*create_icon)(struct wl_client *client, struct wl_resource *resource, uint32_t id);
    void (*set_icon)(struct wl_client *client, struct wl_resource *resource,
                     struct wl_resource *toplevel, struct wl_resource *icon);
};

struct dxwl_toplevel_icon_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*set_name)(struct wl_client *client, struct wl_resource *resource, const char *icon_name);
    void (*add_buffer)(struct wl_client *client, struct wl_resource *resource,
                       struct wl_resource *buffer, int32_t scale);
};

void icon_buffers_release(struct dxwl_icon_buffer *list)
{
    while (list != NULL) {
        struct dxwl_icon_buffer *next = list->next;
        struct dxwl_buffer *buffer = find_buffer(list->buffer);

        if (buffer != NULL)
            release_buffer_reference(buffer);
        free(list);
        list = next;
    }
}

struct dxwl_icon_buffer *icon_buffers_copy(struct dxwl_icon_buffer *src)
{
    struct dxwl_icon_buffer *head = NULL;
    struct dxwl_icon_buffer *tail = NULL;

    while (src != NULL) {
        struct dxwl_icon_buffer *node = calloc(1, sizeof(*node));
        struct dxwl_buffer *buffer;

        if (node == NULL)
            break;
        *node = *src;
        node->next = NULL;
        buffer = find_buffer(node->buffer);
        if (buffer != NULL)
            buffer->references++;
        if (tail == NULL)
            head = node;
        else
            tail->next = node;
        tail = node;
        src = src->next;
    }
    return head;
}

void icon_snapshot_clear(struct dxwl_icon_snapshot *snapshot)
{
    icon_buffers_release(snapshot->buffers);
    snapshot->buffers = NULL;
    snapshot->name[0] = '\0';
}

void surface_release_icon_state(struct dxwl_surface *surface)
{
    if (surface == NULL)
        return;
    icon_snapshot_clear(&surface->icon_pending);
    icon_snapshot_clear(&surface->icon_current);
    surface->icon_pending_set = 0;
}

void surface_commit_icon(struct dxwl_surface *surface)
{
    struct dxwl_icon_buffer *node;
    dxwl_event event;

    if (surface == NULL || !surface->icon_pending_set)
        return;
    icon_snapshot_clear(&surface->icon_current);
    surface->icon_current = surface->icon_pending;
    memset(&surface->icon_pending, 0, sizeof(surface->icon_pending));
    surface->icon_pending_set = 0;
    emit_text(DXWL_EV_TOPLEVEL_ICON_NAME, surface->id, surface->icon_current.name);
    if (surface->icon_current.buffers == NULL) {
        memset(&event, 0, sizeof(event));
        event.type = DXWL_EV_TOPLEVEL_ICON;
        event.a = surface->id;
        event.b = -1;
        event.fd = -1;
        emit_record(&event);
        return;
    }
    for (node = surface->icon_current.buffers; node != NULL; node = node->next) {
        memset(&event, 0, sizeof(event));
        event.type = DXWL_EV_TOPLEVEL_ICON;
        event.a = surface->id;
        event.b = node->buffer;
        event.c = node->scale;
        event.d = 0;
        event.width = (uint32_t)node->width;
        event.height = (uint32_t)node->height;
        event.stride = node->stride;
        event.format = node->format;
        event.fd = -1;
        emit_record(&event);
    }
}

void toplevel_icon_destroyed(struct wl_resource *resource)
{
    struct dxwl_toplevel_icon *icon = wl_resource_get_user_data(resource);
    struct dxwl_toplevel_icon **link = &host.toplevel_icons;

    if (icon == NULL)
        return;
    while (*link != NULL && *link != icon)
        link = &(*link)->next;
    if (*link != NULL)
        *link = icon->next;
    icon_buffers_release(icon->buffers);
    free(icon);
}

void toplevel_icon_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void toplevel_icon_set_name(struct wl_client *client, struct wl_resource *resource,
                                   const char *icon_name)
{
    struct dxwl_toplevel_icon *icon = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (icon == NULL)
        return;
    if (icon->immutable) {
        post_error(resource, 2, "icon is immutable");
        return;
    }
    snprintf(icon->name, sizeof(icon->name), "%s", icon_name == NULL ? "" : icon_name);
}

void toplevel_icon_add_buffer(struct wl_client *client, struct wl_resource *resource,
                                     struct wl_resource *buffer_resource, int32_t scale)
{
    struct dxwl_toplevel_icon *icon = wl_resource_get_user_data(resource);
    struct dxwl_buffer *buffer = buffer_resource == NULL ? NULL :
                                 wl_resource_get_user_data(buffer_resource);
    struct dxwl_icon_buffer *node;

    UNUSED(client);
    if (icon == NULL || buffer == NULL)
        return;
    if (icon->immutable) {
        post_error(resource, 2, "icon is immutable");
        return;
    }
    if (buffer->failed || buffer->pool == NULL || buffer->width == 0 ||
        buffer->width != buffer->height || scale <= 0) {
        post_error(resource, 1, "invalid icon buffer");
        return;
    }
    for (node = icon->buffers; node != NULL; node = node->next) {
        if (node->width != (int32_t)buffer->width || node->height != (int32_t)buffer->height ||
            node->scale != scale)
            continue;
        if (node->buffer != buffer->id) {
            struct dxwl_buffer *old = find_buffer(node->buffer);

            if (old != NULL)
                release_buffer_reference(old);
            buffer->references++;
            node->buffer = buffer->id;
        }
        node->stride = buffer->stride;
        node->format = buffer->format;
        return;
    }
    node = calloc(1, sizeof(*node));
    if (node == NULL)
        return;
    node->buffer = buffer->id;
    node->width = (int32_t)buffer->width;
    node->height = (int32_t)buffer->height;
    node->scale = scale;
    node->stride = buffer->stride;
    node->format = buffer->format;
    buffer->references++;
    node->next = icon->buffers;
    icon->buffers = node;
}

static const struct dxwl_toplevel_icon_impl toplevel_icon_implementation = {
    .destroy = toplevel_icon_destroy,
    .set_name = toplevel_icon_set_name,
    .add_buffer = toplevel_icon_add_buffer,
};

void icon_manager_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void icon_manager_create_icon(struct wl_client *client, struct wl_resource *resource,
                                     uint32_t id)
{
    struct dxwl_toplevel_icon *icon = calloc(1, sizeof(*icon));

    if (icon == NULL)
        return;
    icon->id = host.next_toplevel_icon++;
    icon->client = client;
    icon->resource = wl_resource_create(client, &dxwl_toplevel_icon_v1_interface,
                                        wl_resource_get_version(resource), id);
    if (icon->resource == NULL) {
        free(icon);
        return;
    }
    wl_resource_set_implementation(icon->resource, &toplevel_icon_implementation, icon,
                                   toplevel_icon_destroyed);
    icon->next = host.toplevel_icons;
    host.toplevel_icons = icon;
}

void icon_manager_set_icon(struct wl_client *client, struct wl_resource *resource,
                                  struct wl_resource *toplevel, struct wl_resource *icon_resource)
{
    struct dxwl_surface *surface = toplevel == NULL ? NULL : wl_resource_get_user_data(toplevel);
    struct dxwl_toplevel_icon *icon = icon_resource == NULL ? NULL :
                                      wl_resource_get_user_data(icon_resource);

    UNUSED(client);
    UNUSED(resource);
    if (surface == NULL || surface->toplevel != toplevel)
        return;
    if (icon_resource != NULL && icon == NULL)
        return;
    if (icon != NULL)
        icon->immutable = 1;
    icon_snapshot_clear(&surface->icon_pending);
    if (icon != NULL) {
        snprintf(surface->icon_pending.name, sizeof(surface->icon_pending.name), "%s", icon->name);
        surface->icon_pending.buffers = icon_buffers_copy(icon->buffers);
    }
    surface->icon_pending_set = 1;
}

static const struct dxwl_icon_manager_impl icon_manager_implementation = {
    .destroy = icon_manager_destroy,
    .create_icon = icon_manager_create_icon,
    .set_icon = icon_manager_set_icon,
};

void bind_toplevel_icon_manager(struct wl_client *client, void *data, uint32_t version,
                                       uint32_t id)
{
    struct wl_resource *resource;

    UNUSED(data);
    if (version > 1)
        version = 1;
    resource = wl_resource_create(client, &dxwl_toplevel_icon_manager_v1_interface, (int)version,
                                  id);
    if (resource == NULL)
        return;
    wl_resource_set_implementation(resource, &icon_manager_implementation, NULL, NULL);
    wl_resource_post_event(resource, 0, 64);
    wl_resource_post_event(resource, 1);
}

