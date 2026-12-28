#include "internal.h"

void toplevel_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void emit_window_action(struct dxwl_surface *surface, int action, int arg, int arg2)
{
    if (surface == NULL)
        return;
    emit_event4(DXWL_EV_WINDOW_ACTION, surface->id, action, arg, arg2);
}

void emit_size_event(struct dxwl_surface *surface, int type, int32_t width, int32_t height)
{
    if (surface == NULL)
        return;
    emit_event4(type, surface->id, width, height, 0);
}

void toplevel_set_parent(struct wl_client *client, struct wl_resource *resource,
                                struct wl_resource *parent)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    struct dxwl_surface *parent_surface = parent == NULL ? NULL : wl_resource_get_user_data(parent);

    UNUSED(client);
    if (surface == NULL)
        return;
    if (parent != NULL) {
        if (parent_surface == NULL || parent_surface == surface || parent_surface->toplevel == NULL ||
            wl_resource_get_client(parent) != wl_resource_get_client(resource)) {
            post_error(resource, XDG_TOPLEVEL_ERROR_INVALID_PARENT, "invalid toplevel parent");
            return;
        }
    }
    surface->transient_parent = parent_surface == NULL ? -1 : parent_surface->id;
    emit_event(DXWL_EV_SET_PARENT, surface->id, surface->transient_parent);
}

void toplevel_set_title(struct wl_client *client, struct wl_resource *resource, const char *title)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (surface != NULL)
        emit_text(DXWL_EV_TITLE, surface->id, title);
}

void toplevel_set_app_id(struct wl_client *client, struct wl_resource *resource, const char *app_id)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (surface != NULL)
        emit_text(DXWL_EV_TOPLEVEL, surface->id, app_id);
}

void toplevel_show_window_menu(struct wl_client *client, struct wl_resource *resource,
                                      struct wl_resource *seat, uint32_t serial, int32_t x, int32_t y)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    UNUSED(client);
    UNUSED(seat);
    UNUSED(serial);
    if (surface == NULL)
        return;
    emit_event4(DXWL_EV_WINDOW_ACTION, surface->id, DXWL_ACTION_SHOW_MENU, x, y);
}

void toplevel_move(struct wl_client *client, struct wl_resource *resource,
                          struct wl_resource *seat, uint32_t serial)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    UNUSED(client);
    UNUSED(seat);
    if (surface == NULL)
        return;
    emit_event4(DXWL_EV_WINDOW_ACTION, surface->id, DXWL_ACTION_MOVE, 0, (int32_t)serial);
}

void toplevel_resize(struct wl_client *client, struct wl_resource *resource,
                            struct wl_resource *seat, uint32_t serial, uint32_t edges)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    UNUSED(client);
    UNUSED(seat);
    if (surface == NULL)
        return;
    if (edges != XDG_TOPLEVEL_RESIZE_EDGE_NONE && edges != XDG_TOPLEVEL_RESIZE_EDGE_TOP &&
        edges != XDG_TOPLEVEL_RESIZE_EDGE_BOTTOM && edges != XDG_TOPLEVEL_RESIZE_EDGE_LEFT &&
        edges != XDG_TOPLEVEL_RESIZE_EDGE_RIGHT && edges != XDG_TOPLEVEL_RESIZE_EDGE_TOP_LEFT &&
        edges != XDG_TOPLEVEL_RESIZE_EDGE_BOTTOM_LEFT && edges != XDG_TOPLEVEL_RESIZE_EDGE_TOP_RIGHT &&
        edges != XDG_TOPLEVEL_RESIZE_EDGE_BOTTOM_RIGHT) {
        post_error(resource, XDG_TOPLEVEL_ERROR_INVALID_RESIZE_EDGE, "invalid resize edge");
        return;
    }
    emit_event4(DXWL_EV_WINDOW_ACTION, surface->id, DXWL_ACTION_RESIZE, (int32_t)edges,
                (int32_t)serial);
}

void toplevel_set_max_size(struct wl_client *client, struct wl_resource *resource,
                                  int32_t width, int32_t height)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (surface == NULL)
        return;
    if (width < 0 || height < 0) {
        post_error(resource, XDG_TOPLEVEL_ERROR_INVALID_SIZE, "invalid max size");
        return;
    }
    emit_size_event(surface, DXWL_EV_MAX_SIZE, width, height);
}

void toplevel_set_min_size(struct wl_client *client, struct wl_resource *resource,
                                  int32_t width, int32_t height)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (surface == NULL)
        return;
    if (width < 0 || height < 0) {
        post_error(resource, XDG_TOPLEVEL_ERROR_INVALID_SIZE, "invalid min size");
        return;
    }
    emit_size_event(surface, DXWL_EV_MIN_SIZE, width, height);
}

void toplevel_set_maximized(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    emit_window_action(wl_resource_get_user_data(resource), DXWL_ACTION_MAXIMIZE, 0, 0);
}

void toplevel_unset_maximized(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    emit_window_action(wl_resource_get_user_data(resource), DXWL_ACTION_UNSET_MAXIMIZE, 0, 0);
}

void toplevel_set_fullscreen(struct wl_client *client, struct wl_resource *resource,
                                    struct wl_resource *output)
{
    struct dxwl_output_resource *entry = output == NULL ? NULL : wl_resource_get_user_data(output);
    int output_id = entry == NULL || entry->output == NULL ? 0 : entry->output->id;

    UNUSED(client);
    emit_window_action(wl_resource_get_user_data(resource), DXWL_ACTION_FULLSCREEN, output_id, 0);
}

void toplevel_unset_fullscreen(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    emit_window_action(wl_resource_get_user_data(resource), DXWL_ACTION_UNSET_FULLSCREEN, 0, 0);
}

void toplevel_set_minimized(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    emit_window_action(wl_resource_get_user_data(resource), DXWL_ACTION_MINIMIZE, 0, 0);
}

const struct xdg_toplevel_interface toplevel_implementation = {
    .destroy = toplevel_destroy,
    .set_parent = toplevel_set_parent,
    .set_title = toplevel_set_title,
    .set_app_id = toplevel_set_app_id,
    .show_window_menu = toplevel_show_window_menu,
    .move = toplevel_move,
    .resize = toplevel_resize,
    .set_max_size = toplevel_set_max_size,
    .set_min_size = toplevel_set_min_size,
    .set_maximized = toplevel_set_maximized,
    .unset_maximized = toplevel_unset_maximized,
    .set_fullscreen = toplevel_set_fullscreen,
    .unset_fullscreen = toplevel_unset_fullscreen,
    .set_minimized = toplevel_set_minimized,
};

void popup_closed(struct dxwl_surface *surface)
{
    if (surface == NULL || surface->popup == NULL)
        return;
    surface->popup = NULL;
    surface->popup_parent = -1;
    surface->popup_grabbed = 0;
    surface->popup_grab_seat = 0;
    if (surface->popup_done)
        return;
    surface->popup_done = 1;
    emit_event(DXWL_EV_POPUP_DONE, surface->id, 0);
}

void popup_destroyed(struct wl_resource *resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    if (surface != NULL && surface->popup == resource)
        popup_closed(surface);
}

void popup_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void popup_grab(struct wl_client *client, struct wl_resource *resource, struct wl_resource *seat,
                       uint32_t serial)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    struct dxwl_surface *parent;

    UNUSED(client);
    UNUSED(serial);
    if (surface == NULL)
        return;
    if (surface->popup == NULL) {
        post_error(resource, XDG_POPUP_ERROR_INVALID_GRAB, "popup is not mapped");
        return;
    }
    parent = surface->popup_parent < 0 ? NULL : find_surface(surface->popup_parent);
    if (parent != NULL && parent->toplevel == NULL && !parent->popup_grabbed) {
        post_error(resource, XDG_POPUP_ERROR_INVALID_GRAB, "popup parent is not grabbing");
        return;
    }
    surface->popup_grabbed = 1;
    surface->popup_grab_seat = host.seat.id;
    UNUSED(seat);
    emit_event(DXWL_EV_POPUP_GRAB, surface->id, host.seat.id);
}

void popup_reposition(struct wl_client *client, struct wl_resource *resource,
                             struct wl_resource *positioner, uint32_t token)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    struct dxwl_positioner *positioner_data = positioner == NULL ? NULL : wl_resource_get_user_data(positioner);

    UNUSED(client);
    if (surface == NULL || positioner_data == NULL || positioner_data->width <= 0 ||
        positioner_data->height <= 0)
        return;
    place_popup(surface, positioner_data);
    if (wl_resource_get_version(resource) >= XDG_POPUP_REPOSITIONED_SINCE_VERSION)
        xdg_popup_send_repositioned(resource, token);
    emit_event4(DXWL_EV_POPUP_REPOSITION, surface->id, (int32_t)token, surface->popup_x,
                surface->popup_y);
    send_popup_configure(surface);
}

const struct xdg_popup_interface popup_implementation = {
    .destroy = popup_destroy,
    .grab = popup_grab,
    .reposition = popup_reposition,
};

void positioner_destroyed(struct wl_resource *resource)
{
    free(wl_resource_get_user_data(resource));
}

void positioner_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void positioner_set_size(struct wl_client *client, struct wl_resource *resource, int32_t width,
                                int32_t height)
{
    struct dxwl_positioner *positioner = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (positioner == NULL)
        return;
    if (width <= 0 || height <= 0) {
        post_error(resource, XDG_POSITIONER_ERROR_INVALID_INPUT, "invalid positioner size");
        return;
    }
    positioner->width = width;
    positioner->height = height;
}

void positioner_set_anchor_rect(struct wl_client *client, struct wl_resource *resource, int32_t x,
                                       int32_t y, int32_t width, int32_t height)
{
    struct dxwl_positioner *positioner = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (positioner == NULL)
        return;
    if (width < 0 || height < 0) {
        post_error(resource, XDG_POSITIONER_ERROR_INVALID_INPUT, "invalid anchor rect");
        return;
    }
    positioner->anchor_x = x;
    positioner->anchor_y = y;
    positioner->anchor_width = width;
    positioner->anchor_height = height;
}

void positioner_set_anchor(struct wl_client *client, struct wl_resource *resource,
                                  uint32_t anchor)
{
    struct dxwl_positioner *positioner = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (positioner == NULL)
        return;
    if (anchor > XDG_POSITIONER_ANCHOR_BOTTOM_RIGHT) {
        post_error(resource, XDG_POSITIONER_ERROR_INVALID_INPUT, "invalid anchor");
        return;
    }
    positioner->anchor = anchor;
}

void positioner_set_gravity(struct wl_client *client, struct wl_resource *resource,
                                   uint32_t gravity)
{
    struct dxwl_positioner *positioner = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (positioner == NULL)
        return;
    if (gravity > XDG_POSITIONER_GRAVITY_BOTTOM_RIGHT) {
        post_error(resource, XDG_POSITIONER_ERROR_INVALID_INPUT, "invalid gravity");
        return;
    }
    positioner->gravity = gravity;
}

void positioner_set_constraint_adjustment(struct wl_client *client, struct wl_resource *resource,
                                                 uint32_t constraint_adjustment)
{
    struct dxwl_positioner *positioner = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (positioner == NULL)
        return;
    positioner->constraint = constraint_adjustment;
}

void positioner_set_offset(struct wl_client *client, struct wl_resource *resource, int32_t x,
                                  int32_t y)
{
    struct dxwl_positioner *positioner = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (positioner == NULL)
        return;
    positioner->offset_x = x;
    positioner->offset_y = y;
}

void positioner_set_reactive(struct wl_client *client, struct wl_resource *resource)
{
    struct dxwl_positioner *positioner = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (positioner != NULL)
        positioner->reactive = 1;
}

void positioner_set_parent_size(struct wl_client *client, struct wl_resource *resource,
                                       int32_t width, int32_t height)
{
    struct dxwl_positioner *positioner = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (positioner == NULL)
        return;
    positioner->parent_width = width;
    positioner->parent_height = height;
}

void positioner_set_parent_configure(struct wl_client *client, struct wl_resource *resource,
                                            uint32_t serial)
{
    struct dxwl_positioner *positioner = wl_resource_get_user_data(resource);

    UNUSED(client);
    if (positioner != NULL)
        positioner->parent_configure = serial;
}

const struct xdg_positioner_interface positioner_implementation = {
    .destroy = positioner_destroy,
    .set_size = positioner_set_size,
    .set_anchor_rect = positioner_set_anchor_rect,
    .set_anchor = positioner_set_anchor,
    .set_gravity = positioner_set_gravity,
    .set_constraint_adjustment = positioner_set_constraint_adjustment,
    .set_offset = positioner_set_offset,
    .set_reactive = positioner_set_reactive,
    .set_parent_size = positioner_set_parent_size,
    .set_parent_configure = positioner_set_parent_configure,
};

