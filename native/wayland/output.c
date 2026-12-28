#include "internal.h"
struct dxwl_output *find_output(int32_t id)
{
    struct dxwl_output *output;
    for (output = host.outputs; output != NULL; output = output->next)
        if (output->id == id)
            return output;
    return NULL;
}
struct dxwl_output *first_primary_output(void)
{
    struct dxwl_output *output;
    for (output = host.outputs; output != NULL; output = output->next)
        if (output->active && output->id == 0)
            return output;
    for (output = host.outputs; output != NULL; output = output->next)
        if (output->active && output->pristine == 0)
            return output;
    for (output = host.outputs; output != NULL; output = output->next)
        if (output->active)
            return output;
    return host.outputs;
}
void output_screen_bounds(int32_t *width, int32_t *height)
{
    struct dxwl_output *output;
    int32_t max_x = 0;
    int32_t max_y = 0;
    for (output = host.outputs; output != NULL; output = output->next) {
        if (!output->active)
            continue;
        if (output->x + output->width > max_x)
            max_x = output->x + output->width;
        if (output->y + output->height > max_y)
            max_y = output->y + output->height;
    }
    *width = max_x > 0 ? max_x : host.screen_width;
    *height = max_y > 0 ? max_y : host.screen_height;
}
struct dxwl_output *new_output_record(int32_t id)
{
    struct dxwl_output *output = calloc(1, sizeof(*output));
    if (output == NULL)
        return NULL;
    output->id = id;
    output->width = 1920;
    output->height = 1080;
    output->refresh_mhz = DXWL_REFRESH_MHZ;
    output->scale = 1;
    output->transform = WL_OUTPUT_TRANSFORM_NORMAL;
    output->active = 1;
    output->pristine = 1;
    snprintf(output->name, sizeof(output->name), "%s", "dominux");
    snprintf(output->make, sizeof(output->make), "%s", "dominux");
    snprintf(output->model, sizeof(output->model), "%s", "waylandX");
    snprintf(output->description, sizeof(output->description), "%s", "dominux waylandX output");
    output->next = host.outputs;
    host.outputs = output;
    return output;
}
void register_output_global(struct dxwl_output *output)
{
    if (host.display == NULL || output == NULL || output->global != NULL)
        return;
    output->global = wl_global_create(host.display, &wl_output_interface, 4, output, bind_output);
}
struct dxwl_output *ensure_output(int32_t id)
{
    struct dxwl_output *output = find_output(id);
    struct dxwl_output *pristine;
    if (output != NULL)
        return output;
    pristine = find_output(0);
    if (pristine != NULL && pristine->pristine) {
        pristine->id = id;
        pristine->pristine = 0;
        return pristine;
    }
    output = new_output_record(id);
    if (output != NULL)
        register_output_global(output);
    return output;
}
void output_logical_geometry(struct dxwl_output *output, int32_t *x, int32_t *y, int32_t *width, int32_t *height)
{
    int rotated = output->transform == WL_OUTPUT_TRANSFORM_90 || output->transform == WL_OUTPUT_TRANSFORM_270 ||
                  output->transform == WL_OUTPUT_TRANSFORM_FLIPPED_90 ||
                  output->transform == WL_OUTPUT_TRANSFORM_FLIPPED_270;
    int32_t scale = output->scale > 0 ? output->scale : 1;
    if (output->logical_set) {
        *x = output->logical_x;
        *y = output->logical_y;
        *width = output->logical_width;
        *height = output->logical_height;
        return;
    }
    *x = output->x / scale;
    *y = output->y / scale;
    *width = (rotated ? output->height : output->width) / scale;
    *height = (rotated ? output->width : output->height) / scale;
    if (*width < 1)
        *width = 1;
    if (*height < 1)
        *height = 1;
}
void send_output_fields(struct dxwl_output_resource *entry, int with_done)
{
    struct dxwl_output *output;
    struct wl_resource *resource;
    int version;
    if (entry == NULL || entry->resource == NULL || entry->output == NULL)
        return;
    output = entry->output;
    resource = entry->resource;
    version = wl_resource_get_version(resource);
    wl_output_send_geometry(resource, output->x, output->y, output->physical_width, output->physical_height,
                            WL_OUTPUT_SUBPIXEL_UNKNOWN, output->make, output->model, (int32_t)output->transform);
    wl_output_send_mode(resource, WL_OUTPUT_MODE_CURRENT | WL_OUTPUT_MODE_PREFERRED, output->width, output->height,
                        output->refresh_mhz);
    if (version >= WL_OUTPUT_SCALE_SINCE_VERSION)
        wl_output_send_scale(resource, output->scale);
    if (version >= WL_OUTPUT_NAME_SINCE_VERSION)
        wl_output_send_name(resource, output->name);
    if (version >= WL_OUTPUT_DESCRIPTION_SINCE_VERSION)
        wl_output_send_description(resource, output->description);
    if (with_done && version >= WL_OUTPUT_DONE_SINCE_VERSION)
        wl_output_send_done(resource);
}
void send_output_info(struct dxwl_output_resource *entry) { send_output_fields(entry, 1); }
void send_output_done(struct dxwl_output *output)
{
    struct dxwl_output_resource *entry;
    for (entry = output->resources; entry != NULL; entry = entry->next) {
        if (wl_resource_get_version(entry->resource) >= WL_OUTPUT_DONE_SINCE_VERSION)
            wl_output_send_done(entry->resource);
    }
}
void send_xdg_output_info(struct dxwl_xdg_output *entry)
{
    struct dxwl_output *output;
    int32_t x, y, width, height;
    int version;
    if (entry == NULL || entry->resource == NULL || entry->output == NULL)
        return;
    output = entry->output;
    version = wl_resource_get_version(entry->resource);
    output_logical_geometry(output, &x, &y, &width, &height);
    wl_resource_post_event(entry->resource, 0, (int)x, (int)y);
    wl_resource_post_event(entry->resource, 1, (int)width, (int)height);
    if (version >= 2) {
        wl_resource_post_event(entry->resource, 3, output->name);
        wl_resource_post_event(entry->resource, 4, output->description);
    }
    if (version < 3)
        wl_resource_post_event(entry->resource, 2);
}
void send_xdg_output_update(struct dxwl_output *output)
{
    struct dxwl_xdg_output *entry;
    if (output == NULL || !output->active)
        return;
    for (entry = host.xdg_outputs; entry != NULL; entry = entry->next) {
        if (entry->output == output)
            send_xdg_output_info(entry);
    }
}
void send_output_update(struct dxwl_output *output)
{
    struct dxwl_output_resource *entry;
    if (output == NULL || output->pristine)
        return;
    output->pristine = 0;
    for (entry = output->resources; entry != NULL; entry = entry->next)
        send_output_fields(entry, 0);
    send_xdg_output_update(output);
    send_output_done(output);
}
void output_release(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}
static const struct wl_output_interface output_implementation = {
    .release = output_release,
};
void output_destroyed(struct wl_resource *resource)
{
    struct dxwl_output_resource *entry = wl_resource_get_user_data(resource);
    struct dxwl_output *output;
    struct dxwl_output_resource **link;
    if (entry == NULL)
        return;
    output = entry->output;
    if (output != NULL) {
        link = &output->resources;
        while (*link != NULL && *link != entry)
            link = &(*link)->next;
        if (*link != NULL)
            *link = entry->next;
    }
    free(entry);
}
void bind_output(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct dxwl_output *output = data;
    struct dxwl_output_resource *entry = calloc(1, sizeof(*entry));
    struct dxwl_surface *surface;
    if (entry == NULL || output == NULL)
        goto fail;
    entry->output = output;
    entry->resource = wl_resource_create(client, &wl_output_interface, (int)version, id);
    if (entry->resource == NULL)
        goto fail;
    wl_resource_set_implementation(entry->resource, &output_implementation, entry, output_destroyed);
    entry->next = output->resources;
    output->resources = entry;
    output->pristine = 0;
    send_output_info(entry);
    for (surface = host.surfaces; surface != NULL; surface = surface->next) {
        int index;
        if (surface->client != client)
            continue;
        for (index = 0; index < surface->entered_output_count; index++) {
            if (surface->entered_outputs[index] != output->id)
                continue;
            wl_surface_send_enter(surface->resource, entry->resource);
            break;
        }
    }
    return;
fail:
    free(entry);
}
int32_t output_id_of_resource(struct wl_resource *resource)
{
    struct dxwl_output_resource *entry = resource == NULL ? NULL : wl_resource_get_user_data(resource);
    if (entry == NULL || entry->output == NULL)
        return -1;
    return entry->output->id;
}
