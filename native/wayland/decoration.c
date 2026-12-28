#include "internal.h"

/* --- wp_viewporter -------------------------------------------------------- */

void viewport_destroyed(struct wl_resource *resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    if (surface == NULL || surface->viewport != resource)
        return;
    surface->viewport = NULL;
    surface->pending_view_src_set = 0;
    surface->pending_view_dst_set = 0;
    surface->view_dirty = 1;
}

void viewport_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void viewport_set_source(struct wl_client *client, struct wl_resource *resource, wl_fixed_t x,
                                wl_fixed_t y, wl_fixed_t width, wl_fixed_t height)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (surface == NULL)
        return;
    if (x == wl_fixed_from_int(-1) && y == wl_fixed_from_int(-1) &&
        width == wl_fixed_from_int(-1) && height == wl_fixed_from_int(-1)) {
        surface->pending_view_src_set = 0;
        surface->pending_view_src_x = 0;
        surface->pending_view_src_y = 0;
        surface->pending_view_src_width = 0;
        surface->pending_view_src_height = 0;
        surface->view_dirty = 1;
        return;
    }
    if (x < 0 || y < 0 || width <= 0 || height <= 0) {
        post_error(resource, WP_VIEWPORT_ERROR_BAD_VALUE, "invalid viewport source rectangle");
        return;
    }
    surface->pending_view_src_x = x;
    surface->pending_view_src_y = y;
    surface->pending_view_src_width = width;
    surface->pending_view_src_height = height;
    surface->pending_view_src_set = 1;
    surface->view_dirty = 1;
}

void viewport_set_destination(struct wl_client *client, struct wl_resource *resource, int32_t width,
                                     int32_t height)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (surface == NULL)
        return;
    if (width == -1 && height == -1) {
        surface->pending_view_dst_set = 0;
        surface->pending_view_dst_width = 0;
        surface->pending_view_dst_height = 0;
        surface->view_dirty = 1;
        return;
    }
    if (width <= 0 || height <= 0) {
        post_error(resource, WP_VIEWPORT_ERROR_BAD_VALUE, "invalid viewport destination size");
        return;
    }
    surface->pending_view_dst_width = width;
    surface->pending_view_dst_height = height;
    surface->pending_view_dst_set = 1;
    surface->view_dirty = 1;
}

static const struct wp_viewport_interface viewport_implementation = {
    .destroy = viewport_destroy,
    .set_source = viewport_set_source,
    .set_destination = viewport_set_destination,
};

void viewporter_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void viewporter_get_viewport(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                    struct wl_resource *surface_resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(surface_resource);
    struct wl_resource *viewport;

    if (surface == NULL)
        return;
    if (surface->viewport != NULL) {
        post_error(resource, WP_VIEWPORTER_ERROR_VIEWPORT_EXISTS, "surface already has a viewport");
        return;
    }
    viewport = wl_resource_create(client, &wp_viewport_interface, wl_resource_get_version(resource), id);
    if (viewport == NULL)
        return;
    surface->viewport = viewport;
    wl_resource_set_implementation(viewport, &viewport_implementation, surface, viewport_destroyed);
}

static const struct wp_viewporter_interface viewporter_implementation = {
    .destroy = viewporter_destroy,
    .get_viewport = viewporter_get_viewport,
};

void bind_viewporter(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource = wl_resource_create(client, &wp_viewporter_interface, (int)version, id);

    UNUSED(data);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &viewporter_implementation, NULL, NULL);
}

/* --- wp_fractional_scale_v1 ----------------------------------------------- */

void fractional_scale_destroyed(struct wl_resource *resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    if (surface != NULL && surface->fractional_scale == resource)
        surface->fractional_scale = NULL;
}

void fractional_scale_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct wp_fractional_scale_v1_interface fractional_scale_implementation = {
    .destroy = fractional_scale_destroy,
};

void fractional_scale_manager_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void fractional_scale_get(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                 struct wl_resource *surface_resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(surface_resource);
    struct wl_resource *fractional_scale;

    if (surface == NULL)
        return;
    if (surface->fractional_scale != NULL) {
        post_error(resource, WP_FRACTIONAL_SCALE_MANAGER_V1_ERROR_FRACTIONAL_SCALE_EXISTS,
                   "surface already has a fractional scale object");
        return;
    }
    fractional_scale = wl_resource_create(client, &wp_fractional_scale_v1_interface,
                                          wl_resource_get_version(resource), id);
    if (fractional_scale == NULL)
        return;
    surface->fractional_scale = fractional_scale;
    wl_resource_set_implementation(fractional_scale, &fractional_scale_implementation, surface,
                                   fractional_scale_destroyed);
    wp_fractional_scale_v1_send_preferred_scale(fractional_scale, (uint32_t)surface->scale);
}

static const struct wp_fractional_scale_manager_v1_interface fractional_scale_manager_implementation = {
    .destroy = fractional_scale_manager_destroy,
    .get_fractional_scale = fractional_scale_get,
};

void bind_fractional_scale(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource = wl_resource_create(client, &wp_fractional_scale_manager_v1_interface,
                                                      (int)version, id);

    UNUSED(data);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &fractional_scale_manager_implementation, NULL, NULL);
}

/* --- zxdg_decoration_manager_v1 ------------------------------------------- */

uint32_t decoration_protocol_mode(int32_t mode)
{
    if (mode == DXWL_DECORATION_SERVER)
        return ZXDG_TOPLEVEL_DECORATION_V1_MODE_SERVER_SIDE;
    return ZXDG_TOPLEVEL_DECORATION_V1_MODE_CLIENT_SIDE;
}

void send_decoration_configure(struct dxwl_surface *surface)
{
    if (surface->decoration == NULL)
        return;
    zxdg_toplevel_decoration_v1_send_configure(surface->decoration,
                                               decoration_protocol_mode(surface->decoration_mode));
    if (surface->xdg_surface == NULL)
        return;
    send_xdg_configure(surface);
}

void decoration_destroyed(struct wl_resource *resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    if (surface != NULL && surface->decoration == resource)
        surface->decoration = NULL;
}

void decoration_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void decoration_set_mode(struct wl_client *client, struct wl_resource *resource, uint32_t mode)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (surface == NULL)
        return;
    if (mode != ZXDG_TOPLEVEL_DECORATION_V1_MODE_CLIENT_SIDE &&
        mode != ZXDG_TOPLEVEL_DECORATION_V1_MODE_SERVER_SIDE) {
        post_error(resource, ZXDG_TOPLEVEL_DECORATION_V1_ERROR_INVALID_MODE, "invalid decoration mode");
        return;
    }
    send_decoration_configure(surface);
}

void decoration_unset_mode(struct wl_client *client, struct wl_resource *resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (surface != NULL)
        send_decoration_configure(surface);
}

static const struct zxdg_toplevel_decoration_v1_interface decoration_implementation = {
    .destroy = decoration_destroy,
    .set_mode = decoration_set_mode,
    .unset_mode = decoration_unset_mode,
};

void decoration_manager_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void decoration_manager_get(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                   struct wl_resource *toplevel)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(toplevel);
    struct wl_resource *decoration;

    if (surface == NULL)
        return;
    if (surface->decoration != NULL) {
        post_error(resource, ZXDG_TOPLEVEL_DECORATION_V1_ERROR_ALREADY_CONSTRUCTED,
                   "surface already has a decoration");
        return;
    }
    decoration = wl_resource_create(client, &zxdg_toplevel_decoration_v1_interface,
                                    wl_resource_get_version(resource), id);
    if (decoration == NULL)
        return;
    surface->decoration = decoration;
    wl_resource_set_implementation(decoration, &decoration_implementation, surface,
                                   decoration_destroyed);
    send_decoration_configure(surface);
}

static const struct zxdg_decoration_manager_v1_interface decoration_manager_implementation = {
    .destroy = decoration_manager_destroy,
    .get_toplevel_decoration = decoration_manager_get,
};

void bind_decoration(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource = wl_resource_create(client, &zxdg_decoration_manager_v1_interface,
                                                      (int)version, id);

    UNUSED(data);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &decoration_manager_implementation, NULL, NULL);
}

