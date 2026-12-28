#include "internal.h"
struct dxwl_layer_shell_impl {
    void (*get_layer_surface)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                              struct wl_resource *surface, struct wl_resource *output, uint32_t layer,
                              const char *namespace);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};
struct dxwl_layer_surface_impl {
    void (*set_size)(struct wl_client *client, struct wl_resource *resource, uint32_t width, uint32_t height);
    void (*set_anchor)(struct wl_client *client, struct wl_resource *resource, uint32_t anchor);
    void (*set_exclusive_zone)(struct wl_client *client, struct wl_resource *resource, int32_t zone);
    void (*set_margin)(struct wl_client *client, struct wl_resource *resource, int32_t top, int32_t right,
                       int32_t bottom, int32_t left);
    void (*set_keyboard_interactivity)(struct wl_client *client, struct wl_resource *resource,
                                       uint32_t keyboard_interactivity);
    void (*get_popup)(struct wl_client *client, struct wl_resource *resource, struct wl_resource *popup);
    void (*ack_configure)(struct wl_client *client, struct wl_resource *resource, uint32_t serial);
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*set_layer)(struct wl_client *client, struct wl_resource *resource, uint32_t layer);
    void (*set_exclusive_edge)(struct wl_client *client, struct wl_resource *resource, uint32_t edge);
};
static void layer_surface_destroyed(struct wl_resource *resource)
{
    struct dxwl_layer_surface *layer = wl_resource_get_user_data(resource);
    if (layer == NULL)
        return;
    if (layer->surface_ref != NULL && layer->surface_ref->layer_surface == resource)
        layer->surface_ref->layer_surface = NULL;
    UNLINK_NODE(host.layer_surfaces, struct dxwl_layer_surface, layer);
    if (layer->mapped)
        emit_event(DXWL_EV_LAYER_UNMAP, layer->surface_id, 0);
    free(layer);
}
static void layer_surface_set_size(struct wl_client *client, struct wl_resource *resource, uint32_t width,
                                   uint32_t height)
{
    struct dxwl_layer_surface *layer = wl_resource_get_user_data(resource);
    UNUSED(client);
    if (layer == NULL)
        return;
    layer->width = width;
    layer->height = height;
    emit_event4(DXWL_EV_LAYER_SIZE, layer->surface_id, (int32_t)width, (int32_t)height, 0);
}
static void layer_surface_set_anchor(struct wl_client *client, struct wl_resource *resource, uint32_t anchor)
{
    struct dxwl_layer_surface *layer = wl_resource_get_user_data(resource);
    UNUSED(client);
    if (layer == NULL)
        return;
    layer->anchor = anchor;
    emit_event4(DXWL_EV_LAYER_ANCHOR, layer->surface_id, (int32_t)anchor, 0, 0);
}
static void layer_surface_set_exclusive_zone(struct wl_client *client, struct wl_resource *resource, int32_t zone)
{
    struct dxwl_layer_surface *layer = wl_resource_get_user_data(resource);
    UNUSED(client);
    if (layer == NULL)
        return;
    layer->exclusive_zone = zone;
    emit_event4(DXWL_EV_LAYER_EXCLUSIVE, layer->surface_id, zone, 0, 0);
}
static void layer_surface_set_margin(struct wl_client *client, struct wl_resource *resource, int32_t top, int32_t right,
                                     int32_t bottom, int32_t left)
{
    struct dxwl_layer_surface *layer = wl_resource_get_user_data(resource);
    dxwl_event event;
    UNUSED(client);
    if (layer == NULL)
        return;
    layer->margin_top = top;
    layer->margin_right = right;
    layer->margin_bottom = bottom;
    layer->margin_left = left;
    memset(&event, 0, sizeof(event));
    event.type = DXWL_EV_LAYER_MARGIN;
    event.a = layer->surface_id;
    event.b = top;
    event.c = right;
    event.d = bottom;
    event.width = (uint32_t)left;
    event.fd = -1;
    emit_record(&event);
}
static void layer_surface_set_keyboard(struct wl_client *client, struct wl_resource *resource, uint32_t keyboard)
{
    struct dxwl_layer_surface *layer = wl_resource_get_user_data(resource);
    UNUSED(client);
    if (layer == NULL)
        return;
    layer->keyboard = keyboard;
    emit_event4(DXWL_EV_LAYER_KEYBOARD, layer->surface_id, (int32_t)keyboard, 0, 0);
}
static void layer_surface_get_popup(struct wl_client *client, struct wl_resource *resource, struct wl_resource *popup)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(popup);
}
static void layer_surface_ack_configure(struct wl_client *client, struct wl_resource *resource, uint32_t serial)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(serial);
}
static void layer_surface_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}
static void layer_surface_set_layer(struct wl_client *client, struct wl_resource *resource, uint32_t layer_value)
{
    struct dxwl_layer_surface *layer = wl_resource_get_user_data(resource);
    UNUSED(client);
    if (layer == NULL)
        return;
    layer->layer = (int32_t)layer_value;
    emit_event4(DXWL_EV_LAYER_LAYER, layer->surface_id, (int32_t)layer_value, 0, 0);
}
static void layer_surface_set_exclusive_edge(struct wl_client *client, struct wl_resource *resource, uint32_t edge)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(edge);
}
static const struct dxwl_layer_surface_impl layer_surface_implementation = {
    .set_size = layer_surface_set_size,
    .set_anchor = layer_surface_set_anchor,
    .set_exclusive_zone = layer_surface_set_exclusive_zone,
    .set_margin = layer_surface_set_margin,
    .set_keyboard_interactivity = layer_surface_set_keyboard,
    .get_popup = layer_surface_get_popup,
    .ack_configure = layer_surface_ack_configure,
    .destroy = layer_surface_destroy,
    .set_layer = layer_surface_set_layer,
    .set_exclusive_edge = layer_surface_set_exclusive_edge,
};
static void layer_shell_get_layer_surface(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                          struct wl_resource *surface_resource, struct wl_resource *output_resource,
                                          uint32_t layer_value, const char *namespace)
{
    struct dxwl_surface *surface = surface_resource == NULL ? NULL : wl_resource_get_user_data(surface_resource);
    struct dxwl_layer_surface *layer;
    uint32_t version = wl_resource_get_version(resource);
    UNUSED(namespace);
    if (surface == NULL || wl_resource_get_client(surface_resource) != client) {
        post_error(resource, 0u, "invalid layer surface");
        return;
    }
    if (layer_value > 3u) {
        post_error(resource, 1u, "invalid layer");
        return;
    }
    if (surface->layer_surface != NULL || surface->xdg_surface != NULL || surface->popup != NULL) {
        post_error(resource, 0u, "surface already has a role");
        return;
    }
    layer = calloc(1, sizeof(*layer));
    if (layer == NULL) {
        wl_resource_post_no_memory(resource);
        return;
    }
    if (version > 5)
        version = 5;
    layer->id = host.next_layer_surface++;
    layer->surface_id = surface->id;
    layer->client_id = surface_client_id(surface);
    layer->layer = (int32_t)layer_value;
    layer->output_id = output_id_of_resource(output_resource);
    layer->surface_ref = surface;
    layer->resource = wl_resource_create(client, &dxwl_layer_surface_interface, (int)version, id);
    if (layer->resource == NULL) {
        free(layer);
        wl_resource_post_no_memory(resource);
        return;
    }
    wl_resource_set_implementation(layer->resource, &layer_surface_implementation, layer, layer_surface_destroyed);
    layer->next = host.layer_surfaces;
    host.layer_surfaces = layer;
    surface->layer_surface = layer->resource;
    emit_event4(DXWL_EV_LAYER_CREATE, layer->surface_id, layer->client_id, layer->layer, layer->output_id);
}
static void layer_shell_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}
static const struct dxwl_layer_shell_impl layer_shell_implementation = {
    .get_layer_surface = layer_shell_get_layer_surface,
    .destroy = layer_shell_destroy,
};
void bind_layer_shell(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource;
    UNUSED(data);
    if (version > 5)
        version = 5;
    resource = wl_resource_create(client, &dxwl_layer_shell_interface, (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &layer_shell_implementation, NULL, NULL);
}
void layer_surface_commit(struct dxwl_surface *surface, int32_t attached)
{
    struct dxwl_layer_surface *layer =
        surface == NULL || surface->layer_surface == NULL ? NULL : wl_resource_get_user_data(surface->layer_surface);
    if (layer == NULL)
        return;
    if (attached == -1) {
        if (layer->mapped)
            emit_event(DXWL_EV_LAYER_UNMAP, surface->id, 0);
        layer->mapped = 0;
        return;
    }
    if (!layer->mapped) {
        layer->mapped = 1;
        emit_event(DXWL_EV_LAYER_MAP, surface->id, 0);
    }
}
void layer_surface_surface_destroyed(struct dxwl_surface *surface)
{
    if (surface == NULL || surface->layer_surface == NULL)
        return;
    {
        struct wl_resource *resource = surface->layer_surface;
        surface->layer_surface = NULL;
        wl_resource_destroy(resource);
    }
}
int dxwl_layer_configure(int32_t surface_id, int32_t width, int32_t height)
{
    struct dxwl_surface *surface = find_surface(surface_id);
    struct dxwl_layer_surface *layer =
        surface == NULL || surface->layer_surface == NULL ? NULL : wl_resource_get_user_data(surface->layer_surface);
    uint32_t serial;
    if (layer == NULL || layer->resource == NULL || width < 0 || height < 0)
        return DXWL_ERR;
    serial = wl_display_next_serial(host.display);
    wl_resource_post_event(layer->resource, 0, serial, (uint32_t)width, (uint32_t)height);
    return DXWL_OK;
}
