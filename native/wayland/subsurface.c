#include "internal.h"

/* --- wl_subcompositor / wl_subsurface ------------------------------------- */

static const struct wl_subsurface_interface subsurface_implementation;

void subsurface_destroyed(struct wl_resource *resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    if (surface == NULL || surface->subsurface != resource)
        return;
    surface->subsurface = NULL;
    surface->parent = -1;
    surface->sub_x = 0;
    surface->sub_y = 0;
}

void subsurface_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void subsurface_set_position(struct wl_client *client, struct wl_resource *resource, int32_t x,
                                    int32_t y)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (surface == NULL)
        return;
    surface->sub_x = x;
    surface->sub_y = y;
    emit_event4(DXWL_EV_SUBSURFACE_PLACE, surface->id, 0, x, y);
}

void subsurface_place(struct wl_client *client, struct wl_resource *resource,
                             struct wl_resource *sibling)
{
    UNUSED(client);
    UNUSED(resource);
    UNUSED(sibling);
}

void subsurface_sync(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    UNUSED(resource);
}

void subsurface_desync(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    UNUSED(resource);
}

static const struct wl_subsurface_interface subsurface_implementation = {
    .destroy = subsurface_destroy,
    .set_position = subsurface_set_position,
    .place_above = subsurface_place,
    .place_below = subsurface_place,
    .set_sync = subsurface_sync,
    .set_desync = subsurface_desync,
};

void subcompositor_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void subcompositor_get_subsurface(struct wl_client *client, struct wl_resource *resource,
                                         uint32_t id, struct wl_resource *surface_resource,
                                         struct wl_resource *parent_resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(surface_resource);
    struct dxwl_surface *parent = wl_resource_get_user_data(parent_resource);
    struct wl_resource *subsurface;

    if (surface == NULL || parent == NULL || surface == parent || surface->xdg_surface != NULL ||
        surface->toplevel != NULL || surface->subsurface != NULL || surface->parent >= 0 ||
        surface->popup != NULL || surface->cursor_role || parent->cursor_role) {
        post_error(resource, WL_SUBCOMPOSITOR_ERROR_BAD_SURFACE, "surface cannot become a subsurface");
        return;
    }
    subsurface = wl_resource_create(client, &wl_subsurface_interface, wl_resource_get_version(resource), id);
    if (subsurface == NULL)
        return;
    surface->parent = parent->id;
    surface->subsurface = subsurface;
    wl_resource_set_implementation(subsurface, &subsurface_implementation, surface, subsurface_destroyed);
    emit_event(DXWL_EV_SUBSURFACE, surface->id, parent->id);
}

static const struct wl_subcompositor_interface subcompositor_implementation = {
    .destroy = subcompositor_destroy,
    .get_subsurface = subcompositor_get_subsurface,
};

void bind_subcompositor(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource = wl_resource_create(client, &wl_subcompositor_interface, (int)version, id);

    UNUSED(data);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &subcompositor_implementation, NULL, NULL);
}

