#include "internal.h"

/* --- zxdg_output_v1 ------------------------------------------------------- */

struct dxwl_xdg_output_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};

struct dxwl_xdg_output_manager_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*get_xdg_output)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                           struct wl_resource *output);
};

void xdg_output_destroyed(struct wl_resource *resource)
{
    struct dxwl_xdg_output *entry = wl_resource_get_user_data(resource);
    struct dxwl_xdg_output **link;

    if (entry == NULL)
        return;
    link = &host.xdg_outputs;
    while (*link != NULL && *link != entry)
        link = &(*link)->next;
    if (*link != NULL)
        *link = entry->next;
    free(entry);
}

void xdg_output_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct dxwl_xdg_output_impl dxwl_xdg_output_implementation = {
    .destroy = xdg_output_destroy,
};

void xdg_output_manager_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void xdg_output_manager_get(struct wl_client *client, struct wl_resource *resource,
                                   uint32_t id, struct wl_resource *output_resource)
{
    struct dxwl_output_resource *output_entry =
        output_resource == NULL ? NULL : wl_resource_get_user_data(output_resource);
    struct dxwl_output *output = output_entry == NULL ? NULL : output_entry->output;
    struct dxwl_xdg_output *entry;
    int version = wl_resource_get_version(resource);

    if (output == NULL || wl_resource_get_client(output_resource) != client) {
        post_error(resource, 0, "invalid wl_output");
        return;
    }
    entry = calloc(1, sizeof(*entry));
    if (entry == NULL)
        return;
    if (version > 3)
        version = 3;
    entry->client = client;
    entry->output = output;
    entry->resource = wl_resource_create(client, &dxwl_xdg_output_interface, version, id);
    if (entry->resource == NULL) {
        free(entry);
        return;
    }
    wl_resource_set_implementation(entry->resource, &dxwl_xdg_output_implementation, entry,
                                   xdg_output_destroyed);
    entry->next = host.xdg_outputs;
    host.xdg_outputs = entry;
    send_xdg_output_info(entry);
    send_output_done(output);
}

static const struct dxwl_xdg_output_manager_impl dxwl_xdg_output_manager_implementation = {
    .destroy = xdg_output_manager_destroy,
    .get_xdg_output = xdg_output_manager_get,
};

void bind_xdg_output_manager(struct wl_client *client, void *data, uint32_t version,
                                    uint32_t id)
{
    struct wl_resource *resource;

    UNUSED(data);
    if (version > 3)
        version = 3;
    resource = wl_resource_create(client, &dxwl_xdg_output_manager_interface, (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &dxwl_xdg_output_manager_implementation, NULL, NULL);
}

void surface_leave_output(struct dxwl_surface *surface, struct dxwl_output *output)
{
    struct dxwl_output_resource *entry;
    int index;
    int found = 0;

    for (index = 0; index < surface->entered_output_count; index++) {
        if (surface->entered_outputs[index] != output->id)
            continue;
        surface->entered_outputs[index] = surface->entered_outputs[surface->entered_output_count - 1];
        surface->entered_output_count--;
        found = 1;
        break;
    }
    if (!found)
        return;
    for (entry = output->resources; entry != NULL; entry = entry->next) {
        if (wl_resource_get_client(entry->resource) != surface->client)
            continue;
        wl_surface_send_leave(surface->resource, entry->resource);
    }
    send_surface_preferred(surface);
}

void send_surface_preferred(struct dxwl_surface *surface)
{
    int scale = 1;
    uint32_t transform = WL_OUTPUT_TRANSFORM_NORMAL;
    int index;
    int found = 0;

    if (surface == NULL || surface->resource == NULL ||
        wl_resource_get_version(surface->resource) < WL_SURFACE_PREFERRED_BUFFER_SCALE_SINCE_VERSION)
        return;
    for (index = 0; index < surface->entered_output_count; index++) {
        struct dxwl_output *output = find_output(surface->entered_outputs[index]);

        if (output == NULL)
            continue;
        if (!found || output->scale > scale)
            scale = output->scale > 0 ? output->scale : 1;
        if (!found)
            transform = output->transform;
        found = 1;
    }
    if (!found) {
        struct dxwl_output *primary = first_primary_output();

        if (primary != NULL) {
            scale = primary->scale > 0 ? primary->scale : 1;
            transform = primary->transform;
        }
    }
    wl_surface_send_preferred_buffer_scale(surface->resource, scale);
    if (wl_resource_get_version(surface->resource) >= WL_SURFACE_PREFERRED_BUFFER_TRANSFORM_SINCE_VERSION)
        wl_surface_send_preferred_buffer_transform(surface->resource, transform);
}

void refresh_output_preferred(struct dxwl_output *output)
{
    struct dxwl_surface *surface;

    if (output == NULL || !output->active)
        return;
    for (surface = host.surfaces; surface != NULL; surface = surface->next) {
        int index;

        for (index = 0; index < surface->entered_output_count; index++) {
            if (surface->entered_outputs[index] != output->id)
                continue;
            send_surface_preferred(surface);
            break;
        }
    }
}

int dxwl_output_add(int32_t id, int32_t width, int32_t height, int32_t x, int32_t y,
                    int32_t refresh_mhz, int32_t scale, int32_t transform)
{
    struct dxwl_output *output;

    if (width <= 0 || height <= 0 || scale <= 0 || transform < 0 || transform > 7)
        return DXWL_ERR;
    output = ensure_output(id);
    if (output == NULL)
        return DXWL_ERR;
    output->width = width;
    output->height = height;
    output->x = x;
    output->y = y;
    output->refresh_mhz = refresh_mhz > 0 ? refresh_mhz : DXWL_REFRESH_MHZ;
    output->scale = scale;
    output->transform = (uint32_t)transform;
    output->active = 1;
    output->pristine = 0;
    output->logical_set = 0;
    if (x + width > host.screen_width)
        host.screen_width = x + width;
    if (y + height > host.screen_height)
        host.screen_height = y + height;
    send_output_update(output);
    refresh_output_preferred(output);
    return DXWL_OK;
}

int dxwl_output_meta(int32_t id, const char *name, const char *description, const char *make,
                     const char *model, int32_t physical_width, int32_t physical_height)
{
    struct dxwl_output *output = ensure_output(id);

    if (output == NULL)
        return DXWL_ERR;
    if (name != NULL)
        snprintf(output->name, sizeof(output->name), "%s", name);
    if (description != NULL)
        snprintf(output->description, sizeof(output->description), "%s", description);
    if (make != NULL)
        snprintf(output->make, sizeof(output->make), "%s", make);
    if (model != NULL)
        snprintf(output->model, sizeof(output->model), "%s", model);
    output->physical_width = physical_width > 0 ? physical_width : 0;
    output->physical_height = physical_height > 0 ? physical_height : 0;
    if (!output->pristine)
        send_output_update(output);
    return DXWL_OK;
}

int dxwl_output_logical(int32_t id, int32_t x, int32_t y, int32_t width, int32_t height)
{
    struct dxwl_output *output = find_output(id);

    if (output == NULL || width <= 0 || height <= 0)
        return DXWL_ERR;
    output->logical_x = x;
    output->logical_y = y;
    output->logical_width = width;
    output->logical_height = height;
    output->logical_set = 1;
    send_xdg_output_update(output);
    send_output_done(output);
    return DXWL_OK;
}

int dxwl_output_remove(int32_t id)
{
    struct dxwl_output **link = &host.outputs;
    struct dxwl_output *output;
    struct dxwl_surface *surface;

    while (*link != NULL && (*link)->id != id)
        link = &(*link)->next;
    output = *link;
    if (output == NULL)
        return DXWL_ERR;
    *link = output->next;
    output->next = host.retired_outputs;
    host.retired_outputs = output;
    output->active = 0;
    for (surface = host.surfaces; surface != NULL; surface = surface->next)
        surface_leave_output(surface, output);
    if (output->global != NULL) {
        wl_global_remove(output->global);
        wl_global_destroy(output->global);
        output->global = NULL;
    }
    return DXWL_OK;
}

int dxwl_output_enter(int32_t surface_id, int32_t output_id)
{
    struct dxwl_surface *surface = find_surface(surface_id);
    struct dxwl_output *output = find_output(output_id);
    struct dxwl_output_resource *entry;
    int index;

    if (surface == NULL || output == NULL)
        return DXWL_ERR;
    for (index = 0; index < surface->entered_output_count; index++)
        if (surface->entered_outputs[index] == output_id)
            return DXWL_OK;
    if (surface->entered_output_count < DXWL_OUTPUT_MAX)
        surface->entered_outputs[surface->entered_output_count++] = output_id;
    for (entry = output->resources; entry != NULL; entry = entry->next) {
        if (wl_resource_get_client(entry->resource) != surface->client)
            continue;
        wl_surface_send_enter(surface->resource, entry->resource);
    }
    send_surface_preferred(surface);
    return DXWL_OK;
}

int dxwl_output_leave(int32_t surface_id, int32_t output_id)
{
    struct dxwl_surface *surface = find_surface(surface_id);
    struct dxwl_output *output = find_output(output_id);
    struct dxwl_output_resource *entry;
    int index;
    int found = 0;

    if (surface == NULL || output == NULL)
        return DXWL_ERR;
    for (index = 0; index < surface->entered_output_count; index++) {
        if (surface->entered_outputs[index] != output_id)
            continue;
        surface->entered_outputs[index] = surface->entered_outputs[surface->entered_output_count - 1];
        surface->entered_output_count--;
        found = 1;
        break;
    }
    if (!found)
        return DXWL_OK;
    for (entry = output->resources; entry != NULL; entry = entry->next) {
        if (wl_resource_get_client(entry->resource) != surface->client)
            continue;
        wl_surface_send_leave(surface->resource, entry->resource);
    }
    send_surface_preferred(surface);
    return DXWL_OK;
}

