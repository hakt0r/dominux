#include "internal.h"

/* --- xdg_shell ------------------------------------------------------------ */

extern const struct xdg_toplevel_interface toplevel_implementation;
extern const struct xdg_popup_interface popup_implementation;
extern const struct xdg_positioner_interface positioner_implementation;
void popup_destroyed(struct wl_resource *resource);
void positioner_destroyed(struct wl_resource *resource);

void surface_remember_serial(struct dxwl_surface *surface, uint32_t serial)
{
    if (surface->configure_serial_count >= DXWL_SERIALS_MAX) {
        memmove(surface->configure_serials, surface->configure_serials + 1,
                (DXWL_SERIALS_MAX - 1) * sizeof(surface->configure_serials[0]));
        surface->configure_serial_count = DXWL_SERIALS_MAX - 1;
    }
    surface->configure_serials[surface->configure_serial_count++] = serial;
}

uint32_t send_xdg_configure(struct dxwl_surface *surface)
{
    uint32_t serial;

    if (surface->xdg_surface == NULL)
        return 0;
    serial = wl_display_next_serial(host.display);
    surface_remember_serial(surface, serial);
    xdg_surface_send_configure(surface->xdg_surface, serial);
    return serial;
}

void close_xdg_surface(struct wl_resource *resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    if (surface != NULL && surface->xdg_surface == resource)
        surface->xdg_surface = NULL;
}

void xdg_surface_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void close_toplevel(struct wl_resource *resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);

    if (surface != NULL && surface->toplevel == resource)
        surface->toplevel = NULL;
}

void xdg_surface_get_toplevel(struct wl_client *client, struct wl_resource *resource, uint32_t id)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    struct wl_resource *toplevel;

    if (surface == NULL)
        return;
    if (surface->toplevel != NULL || surface->popup != NULL) {
        post_error(resource, XDG_SURFACE_ERROR_ALREADY_CONSTRUCTED, "surface role already constructed");
        return;
    }
    toplevel = wl_resource_create(client, &xdg_toplevel_interface,
                                  wl_resource_get_version(resource), id);
    if (toplevel == NULL)
        return;
    surface->toplevel = toplevel;
    surface->popup_done = 0;
    surface->transient_parent = -1;
    wl_resource_set_implementation(toplevel, &toplevel_implementation, surface, close_toplevel);
    if (wl_resource_get_version(toplevel) >= XDG_TOPLEVEL_WM_CAPABILITIES_SINCE_VERSION) {
        struct wl_array caps;
        int32_t values[3] = { XDG_TOPLEVEL_WM_CAPABILITIES_MAXIMIZE,
                              XDG_TOPLEVEL_WM_CAPABILITIES_FULLSCREEN,
                              XDG_TOPLEVEL_WM_CAPABILITIES_MINIMIZE };

        wl_array_init(&caps);
        wl_array_add(&caps, sizeof(values));
        memcpy(caps.data, values, sizeof(values));
        xdg_toplevel_send_wm_capabilities(toplevel, &caps);
        wl_array_release(&caps);
    }
    emit_text(DXWL_EV_TOPLEVEL, surface->id, "");
}

void send_popup_configure(struct dxwl_surface *surface)
{
    if (surface->popup == NULL || surface->xdg_surface == NULL)
        return;
    xdg_popup_send_configure(surface->popup, surface->popup_x, surface->popup_y,
                             (int32_t)surface->popup_width, (int32_t)surface->popup_height);
    send_xdg_configure(surface);
}

int anchor_edge(uint32_t value, int horizontal, int default_value)
{
    if (value == XDG_POSITIONER_ANCHOR_NONE)
        return default_value;
    if (horizontal) {
        if (value == XDG_POSITIONER_ANCHOR_LEFT || value == XDG_POSITIONER_ANCHOR_TOP_LEFT ||
            value == XDG_POSITIONER_ANCHOR_BOTTOM_LEFT)
            return DXWL_POPUP_EDGE_LEFT;
        if (value == XDG_POSITIONER_ANCHOR_RIGHT || value == XDG_POSITIONER_ANCHOR_TOP_RIGHT ||
            value == XDG_POSITIONER_ANCHOR_BOTTOM_RIGHT)
            return DXWL_POPUP_EDGE_RIGHT;
        return DXWL_POPUP_EDGE_NONE;
    }
    if (value == XDG_POSITIONER_ANCHOR_TOP || value == XDG_POSITIONER_ANCHOR_TOP_LEFT ||
        value == XDG_POSITIONER_ANCHOR_TOP_RIGHT)
        return DXWL_POPUP_EDGE_TOP;
    if (value == XDG_POSITIONER_ANCHOR_BOTTOM || value == XDG_POSITIONER_ANCHOR_BOTTOM_LEFT ||
        value == XDG_POSITIONER_ANCHOR_BOTTOM_RIGHT)
        return DXWL_POPUP_EDGE_BOTTOM;
    return DXWL_POPUP_EDGE_NONE;
}

int gravity_edge(uint32_t value, int horizontal, int default_value)
{
    if (value == XDG_POSITIONER_GRAVITY_NONE)
        return default_value;
    if (horizontal) {
        if (value == XDG_POSITIONER_GRAVITY_LEFT || value == XDG_POSITIONER_GRAVITY_TOP_LEFT ||
            value == XDG_POSITIONER_GRAVITY_BOTTOM_LEFT)
            return DXWL_POPUP_EDGE_LEFT;
        if (value == XDG_POSITIONER_GRAVITY_RIGHT || value == XDG_POSITIONER_GRAVITY_TOP_RIGHT ||
            value == XDG_POSITIONER_GRAVITY_BOTTOM_RIGHT)
            return DXWL_POPUP_EDGE_RIGHT;
        return DXWL_POPUP_EDGE_NONE;
    }
    if (value == XDG_POSITIONER_GRAVITY_TOP || value == XDG_POSITIONER_GRAVITY_TOP_LEFT ||
        value == XDG_POSITIONER_GRAVITY_TOP_RIGHT)
        return DXWL_POPUP_EDGE_TOP;
    if (value == XDG_POSITIONER_GRAVITY_BOTTOM || value == XDG_POSITIONER_GRAVITY_BOTTOM_LEFT ||
        value == XDG_POSITIONER_GRAVITY_BOTTOM_RIGHT)
        return DXWL_POPUP_EDGE_BOTTOM;
    return DXWL_POPUP_EDGE_NONE;
}

int32_t anchor_point(int32_t start, int32_t length, uint32_t anchor, int horizontal)
{
    int edge = anchor_edge(anchor, horizontal, DXWL_POPUP_EDGE_NONE);

    if (edge == DXWL_POPUP_EDGE_LEFT || edge == DXWL_POPUP_EDGE_TOP)
        return start;
    if (edge == DXWL_POPUP_EDGE_RIGHT || edge == DXWL_POPUP_EDGE_BOTTOM)
        return start + length;
    return start + length / 2;
}

int32_t gravity_position(int32_t anchor, int32_t size, uint32_t gravity, int horizontal)
{
    int edge = gravity_edge(gravity, horizontal, DXWL_POPUP_EDGE_NONE);

    if (edge == DXWL_POPUP_EDGE_LEFT || edge == DXWL_POPUP_EDGE_TOP)
        return anchor - size;
    if (edge == DXWL_POPUP_EDGE_RIGHT || edge == DXWL_POPUP_EDGE_BOTTOM)
        return anchor;
    return anchor - size / 2;
}

int32_t adjust_axis(int32_t position, int32_t *size, int32_t anchor, uint32_t gravity,
                           uint32_t constraint, int horizontal, int32_t bounds)
{
    uint32_t flip = horizontal ? DXWL_POPUP_ADJUST_FLIP_X : DXWL_POPUP_ADJUST_FLIP_Y;
    uint32_t slide = horizontal ? DXWL_POPUP_ADJUST_SLIDE_X : DXWL_POPUP_ADJUST_SLIDE_Y;
    uint32_t resize = horizontal ? DXWL_POPUP_ADJUST_RESIZE_X : DXWL_POPUP_ADJUST_RESIZE_Y;

    if (position >= 0 && position + *size <= bounds)
        return position;
    if ((constraint & flip) != 0) {
        int edge = gravity_edge(gravity, horizontal, DXWL_POPUP_EDGE_NONE);
        int32_t flipped;

        if (edge == DXWL_POPUP_EDGE_LEFT || edge == DXWL_POPUP_EDGE_TOP)
            flipped = anchor;
        else if (edge == DXWL_POPUP_EDGE_RIGHT || edge == DXWL_POPUP_EDGE_BOTTOM)
            flipped = anchor - *size;
        else
            flipped = anchor - *size / 2;
        if (flipped >= 0 && flipped + *size <= bounds)
            position = flipped;
    }
    if ((constraint & slide) != 0) {
        if (position + *size > bounds)
            position = bounds - *size;
        if (position < 0)
            position = 0;
    }
    if ((constraint & resize) != 0 && *size > bounds) {
        *size = bounds;
        position = 0;
    }
    return position;
}

void place_popup(struct dxwl_surface *surface, struct dxwl_positioner *positioner)
{
    struct dxwl_surface *parent = surface->popup_parent < 0 ? NULL : find_surface(surface->popup_parent);
    int32_t anchor_x;
    int32_t anchor_y;
    int32_t width;
    int32_t height;
    int32_t ax;
    int32_t ay;

    if (positioner == NULL)
        return;
    width = positioner->width > 0 ? positioner->width : 1;
    height = positioner->height > 0 ? positioner->height : 1;
    anchor_x = positioner->anchor_x;
    anchor_y = positioner->anchor_y;
    if (parent != NULL && parent->geometry_set) {
        anchor_x += parent->geometry_x;
        anchor_y += parent->geometry_y;
    }
    ax = anchor_point(anchor_x, positioner->anchor_width, positioner->anchor, 1);
    ay = anchor_point(anchor_y, positioner->anchor_height, positioner->anchor, 0);
    surface->popup_x = gravity_position(ax, width, positioner->gravity, 1) + positioner->offset_x;
    surface->popup_y = gravity_position(ay, height, positioner->gravity, 0) + positioner->offset_y;
    {
        int32_t screen_width;
        int32_t screen_height;

        int32_t scale = parent != NULL && parent->scale > 0 ? parent->scale : DXWL_SCALE_DEFAULT;

        output_screen_bounds(&screen_width, &screen_height);
        if (scale != DXWL_SCALE_DEFAULT) {
            screen_width = (screen_width * DXWL_SCALE_DEFAULT) / scale;
            screen_height = (screen_height * DXWL_SCALE_DEFAULT) / scale;
        }
        if (screen_width > 0 && screen_height > 0) {
            surface->popup_x = adjust_axis(surface->popup_x, &width, ax, positioner->gravity,
                                           positioner->constraint, 1, screen_width);
            surface->popup_y = adjust_axis(surface->popup_y, &height, ay, positioner->gravity,
                                           positioner->constraint, 0, screen_height);
        }
    }
    surface->popup_width = (uint32_t)width;
    surface->popup_height = (uint32_t)height;
}

void xdg_surface_get_popup(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                  struct wl_resource *parent, struct wl_resource *positioner)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    struct dxwl_surface *parent_surface = parent == NULL ? NULL : wl_resource_get_user_data(parent);
    struct dxwl_positioner *positioner_data = positioner == NULL ? NULL : wl_resource_get_user_data(positioner);
    struct wl_resource *popup;

    if (surface == NULL)
        return;
    if (surface->popup != NULL || surface->toplevel != NULL) {
        post_error(resource, XDG_SURFACE_ERROR_ALREADY_CONSTRUCTED, "popup already constructed");
        return;
    }
    if (parent_surface == NULL || parent_surface->xdg_surface == NULL ||
        (parent_surface->toplevel == NULL && parent_surface->popup == NULL)) {
        post_error(resource, XDG_WM_BASE_ERROR_INVALID_POPUP_PARENT, "invalid popup parent");
        return;
    }
    if (positioner_data == NULL || positioner_data->width <= 0 || positioner_data->height <= 0) {
        post_error(resource, XDG_WM_BASE_ERROR_INVALID_POSITIONER, "invalid popup positioner");
        return;
    }
    popup = wl_resource_create(client, &xdg_popup_interface, wl_resource_get_version(resource), id);
    if (popup == NULL)
        return;
    surface->popup = popup;
    surface->popup_parent = parent_surface == NULL ? -1 : parent_surface->id;
    surface->popup_done = 0;
    surface->popup_grabbed = 0;
    surface->popup_grab_seat = 0;
    place_popup(surface, positioner_data);
    wl_resource_set_implementation(popup, &popup_implementation, surface, popup_destroyed);
    send_popup_configure(surface);
    emit_event4(DXWL_EV_POPUP, surface->id, surface->popup_parent, surface->popup_x, surface->popup_y);
}

void xdg_surface_set_window_geometry(struct wl_client *client, struct wl_resource *resource,
                                            int32_t x, int32_t y, int32_t width, int32_t height)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    dxwl_event event;

    UNUSED(client);
    if (surface == NULL)
        return;
    if (width <= 0 || height <= 0) {
        post_error(resource, XDG_SURFACE_ERROR_INVALID_SIZE, "window geometry must be positive");
        return;
    }
    surface->geometry_x = x;
    surface->geometry_y = y;
    surface->geometry_width = width;
    surface->geometry_height = height;
    surface->geometry_set = 1;
    surface->geometry_pending = 1;
    memset(&event, 0, sizeof(event));
    event.type = DXWL_EV_WINDOW_GEOMETRY;
    event.a = surface->id;
    event.b = x;
    event.c = y;
    event.width = (uint32_t)width;
    event.height = (uint32_t)height;
    event.fd = -1;
    emit_record(&event);
}

void xdg_surface_ack_configure(struct wl_client *client, struct wl_resource *resource,
                                      uint32_t serial)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    int index;
    int found = -1;

    UNUSED(client);
    if (surface == NULL)
        return;
    for (index = 0; index < surface->configure_serial_count; index++) {
        if (surface->configure_serials[index] != serial)
            continue;
        found = index;
        break;
    }
    if (found < 0) {
        post_error(resource, XDG_SURFACE_ERROR_INVALID_SERIAL, "unknown configure serial");
        return;
    }
    surface->configure_serial_count -= found + 1;
    if (surface->configure_serial_count > 0)
        memmove(surface->configure_serials, surface->configure_serials + found + 1,
                (size_t)surface->configure_serial_count * sizeof(surface->configure_serials[0]));
    emit_event(DXWL_EV_ACK_CONFIGURE, surface->id, (int32_t)serial);
}

static const struct xdg_surface_interface xdg_surface_implementation = {
    .destroy = xdg_surface_destroy,
    .get_toplevel = xdg_surface_get_toplevel,
    .get_popup = xdg_surface_get_popup,
    .set_window_geometry = xdg_surface_set_window_geometry,
    .ack_configure = xdg_surface_ack_configure,
};

void xdg_wm_base_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void xdg_wm_base_create_positioner(struct wl_client *client, struct wl_resource *resource,
                                          uint32_t id)
{
    struct dxwl_positioner *positioner = calloc(1, sizeof(*positioner));
    struct wl_resource *positioner_resource;

    if (positioner == NULL)
        return;
    positioner_resource = wl_resource_create(client, &xdg_positioner_interface,
                                             wl_resource_get_version(resource), id);
    if (positioner_resource == NULL) {
        free(positioner);
        return;
    }
    wl_resource_set_implementation(positioner_resource, &positioner_implementation, positioner,
                                   positioner_destroyed);
}

void xdg_wm_base_get_xdg_surface(struct wl_client *client, struct wl_resource *resource,
                                        uint32_t id, struct wl_resource *surface_resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(surface_resource);
    struct wl_resource *xdg_surface;

    if (surface == NULL)
        return;
    if (surface->xdg_surface != NULL || surface->toplevel != NULL || surface->subsurface != NULL ||
        surface->cursor_role || surface->parent >= 0 || surface->popup != NULL) {
        post_error(resource, XDG_WM_BASE_ERROR_ROLE, "surface already has a role");
        return;
    }
    xdg_surface = wl_resource_create(client, &xdg_surface_interface,
                                     wl_resource_get_version(resource), id);
    if (xdg_surface == NULL)
        return;
    surface->xdg_surface = xdg_surface;
    wl_resource_set_implementation(xdg_surface, &xdg_surface_implementation, surface,
                                   close_xdg_surface);
}

void xdg_wm_base_pong(struct wl_client *client, struct wl_resource *resource, uint32_t serial)
{
    UNUSED(client);
    UNUSED(resource);
    emit_event(DXWL_EV_PING, 0, (int32_t)serial);
}

static const struct xdg_wm_base_interface wm_base_implementation = {
    .destroy = xdg_wm_base_destroy,
    .create_positioner = xdg_wm_base_create_positioner,
    .get_xdg_surface = xdg_wm_base_get_xdg_surface,
    .pong = xdg_wm_base_pong,
};

void bind_wm_base(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource;

    UNUSED(data);
    if (version > 6)
        version = 6;
    resource = wl_resource_create(client, &xdg_wm_base_interface, (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &wm_base_implementation, NULL, NULL);
}

