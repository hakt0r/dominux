#include "internal.h"
void add_region_rect(struct dxwl_region *region, int32_t x, int32_t y, int32_t width, int32_t height)
{
    struct dxwl_rect *grown;
    int capacity;
    if (region == NULL || width <= 0 || height <= 0)
        return;
    if (region->count >= region->capacity) {
        capacity = region->capacity == 0 ? 8 : region->capacity * 2;
        grown = realloc(region->rects, (size_t)capacity * sizeof(*grown));
        if (grown == NULL)
            return;
        region->rects = grown;
        region->capacity = capacity;
    }
    region->rects[region->count].x = x;
    region->rects[region->count].y = y;
    region->rects[region->count].width = width;
    region->rects[region->count].height = height;
    region->count++;
}
void region_add(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y, int32_t width,
                int32_t height)
{
    struct dxwl_region *region = wl_resource_get_user_data(resource);
    UNUSED(client);
    add_region_rect(region, x, y, width, height);
}
void region_subtract(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y, int32_t width,
                     int32_t height)
{
    struct dxwl_region *region = wl_resource_get_user_data(resource);
    struct dxwl_rect *kept;
    int capacity;
    int count = 0;
    int index;
    UNUSED(client);
    if (region == NULL || width <= 0 || height <= 0 || region->count == 0)
        return;
    capacity = region->count * 4 + 4;
    kept = malloc((size_t)capacity * sizeof(*kept));
    if (kept == NULL)
        return;
    for (index = 0; index < region->count; index++) {
        struct dxwl_rect source = region->rects[index];
        int32_t left = source.x;
        int32_t top = source.y;
        int32_t right = source.x + source.width;
        int32_t bottom = source.y + source.height;
        int32_t cut_left = x;
        int32_t cut_top = y;
        int32_t cut_right = x + width;
        int32_t cut_bottom = y + height;
        if (cut_right <= left || cut_left >= right || cut_bottom <= top || cut_top >= bottom) {
            if (count < capacity)
                kept[count++] = source;
            continue;
        }
        if (cut_left > left)
            kept[count++] = (struct dxwl_rect){left, top, cut_left - left, bottom - top};
        if (cut_right < right)
            kept[count++] = (struct dxwl_rect){cut_right, top, right - cut_right, bottom - top};
        if (cut_top > top && cut_left < cut_right && cut_right > left && cut_left < right) {
            int32_t inner_left = cut_left > left ? cut_left : left;
            int32_t inner_right = cut_right < right ? cut_right : right;
            kept[count++] = (struct dxwl_rect){inner_left, top, inner_right - inner_left, cut_top - top};
        }
        if (cut_bottom < bottom) {
            int32_t inner_left = cut_left > left ? cut_left : left;
            int32_t inner_right = cut_right < right ? cut_right : right;
            kept[count++] = (struct dxwl_rect){inner_left, cut_bottom, inner_right - inner_left, bottom - cut_bottom};
        }
    }
    free(region->rects);
    region->rects = kept;
    region->count = count;
    region->capacity = capacity;
}
void region_destroyed(struct wl_resource *resource)
{
    struct dxwl_region *region = wl_resource_get_user_data(resource);
    if (region == NULL)
        return;
    free(region->rects);
    free(region);
}
void region_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}
static const struct wl_region_interface region_implementation = {
    .destroy = region_destroy,
    .add = region_add,
    .subtract = region_subtract,
};
void compositor_create_surface(struct wl_client *client, struct wl_resource *resource, uint32_t id)
{
    struct dxwl_surface *surface = calloc(1, sizeof(*surface));
    if (surface == NULL)
        return;
    surface->id = host.next_surface++;
    surface->client = client;
    surface->client_id = client_id_for(client);
    surface->pending_buffer = DXWL_NO_PENDING;
    surface->current_buffer = -1;
    surface->parent = -1;
    surface->transient_parent = -1;
    surface->popup_parent = -1;
    surface->scale = DXWL_SCALE_DEFAULT;
    surface->decoration_mode = DXWL_DECORATION_SERVER;
    surface->pending_buffer_scale = 1;
    surface->current_buffer_scale = 1;
    surface->pending_buffer_transform = WL_OUTPUT_TRANSFORM_NORMAL;
    surface->current_buffer_transform = WL_OUTPUT_TRANSFORM_NORMAL;
    surface->resource = wl_resource_create(client, &wl_surface_interface, wl_resource_get_version(resource), id);
    if (surface->resource == NULL) {
        free(surface);
        return;
    }
    wl_resource_set_implementation(surface->resource, &surface_implementation, surface, surface_destroyed);
    surface->next = host.surfaces;
    host.surfaces = surface;
    emit_event(DXWL_EV_SURFACE_NEW, surface->id, surface->client_id);
    send_surface_preferred(surface);
}
void compositor_create_region(struct wl_client *client, struct wl_resource *resource, uint32_t id)
{
    struct dxwl_region *region = calloc(1, sizeof(*region));
    if (region == NULL)
        return;
    region->resource = wl_resource_create(client, &wl_region_interface, wl_resource_get_version(resource), id);
    if (region->resource == NULL) {
        free(region);
        return;
    }
    wl_resource_set_implementation(region->resource, &region_implementation, region, region_destroyed);
}
static const struct wl_compositor_interface compositor_implementation = {
    .create_surface = compositor_create_surface,
    .create_region = compositor_create_region,
};
void bind_compositor(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource = wl_resource_create(client, &wl_compositor_interface, (int)version, id);
    UNUSED(data);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &compositor_implementation, NULL, NULL);
}
void release_buffer_reference(struct dxwl_buffer *buffer)
{
    if (buffer == NULL || --buffer->references > 0)
        return;
    emit_event(DXWL_EV_BUFFER_GONE, buffer->id, 0);
    unlink_buffer(buffer);
    drop_pool_reference(buffer->pool);
    {
        int index;
        for (index = 0; index < buffer->plane_count; index++)
            if (buffer->planes[index].fd >= 0)
                close(buffer->planes[index].fd);
    }
    if (buffer->sync_release_fd >= 0)
        close(buffer->sync_release_fd);
    free(buffer);
}
void buffer_destroyed(struct wl_resource *resource)
{
    struct dxwl_buffer *buffer = wl_resource_get_user_data(resource);
    struct dxwl_surface *surface;
    if (buffer == NULL)
        return;
    buffer->resource = NULL;
    for (surface = host.surfaces; surface != NULL; surface = surface->next) {
        if (surface->pending_buffer == buffer->id)
            surface->pending_buffer = DXWL_NO_PENDING;
        if (surface->current_buffer == buffer->id)
            surface->current_buffer = -1;
    }
    release_buffer_reference(buffer);
}
void buffer_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}
const struct wl_buffer_interface buffer_implementation = {
    .destroy = buffer_destroy,
};
