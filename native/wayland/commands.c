#include "internal.h"
void push_state(struct wl_array *states, int32_t *slots, size_t *used, int32_t state)
{
    if (*used >= DXWL_STATES_MAX)
        return;
    slots[*used] = state;
    *used += 1;
    states->data = slots;
    states->size = *used * sizeof(*slots);
    states->alloc = DXWL_STATES_MAX * sizeof(*slots);
}
int dxwl_configure_states(int32_t surface_id, int32_t width, int32_t height, int32_t states_mask, int32_t bounds_width,
                          int32_t bounds_height)
{
    struct dxwl_surface *surface = find_surface(surface_id);
    int32_t slots[DXWL_STATES_MAX];
    struct wl_array states;
    size_t used = 0;
    int state;
    if (surface == NULL || surface->xdg_surface == NULL || surface->toplevel == NULL)
        return DXWL_ERR;
    if (width <= 0 || height <= 0)
        return DXWL_ERR;
    if (bounds_width > 0 && bounds_height > 0 &&
        wl_resource_get_version(surface->toplevel) >= XDG_TOPLEVEL_CONFIGURE_BOUNDS_SINCE_VERSION)
        xdg_toplevel_send_configure_bounds(surface->toplevel, bounds_width, bounds_height);
    memset(&states, 0, sizeof(states));
    for (state = XDG_TOPLEVEL_STATE_MAXIMIZED; state <= XDG_TOPLEVEL_STATE_SUSPENDED; state++)
        if ((states_mask & (1 << state)) != 0)
            push_state(&states, slots, &used, state);
    xdg_toplevel_send_configure(surface->toplevel, width, height, &states);
    send_xdg_configure(surface);
    return DXWL_OK;
}
int dxwl_configure(int32_t surface_id, int32_t width, int32_t height, int32_t maximized, int32_t fullscreen)
{
    int states = 0;
    if (maximized)
        states |= 1 << XDG_TOPLEVEL_STATE_MAXIMIZED;
    if (fullscreen)
        states |= 1 << XDG_TOPLEVEL_STATE_FULLSCREEN;
    return dxwl_configure_states(surface_id, width, height, states, 0, 0);
}
int dxwl_frame_done(int32_t surface_id, int32_t callback_id, uint32_t ms)
{
    struct dxwl_callback *callback = find_callback(callback_id);
    struct wl_resource *resource;
    if (callback == NULL || callback->surface != surface_id)
        return DXWL_ERR;
    resource = callback->resource;
    wl_callback_send_done(resource, ms);
    wl_resource_destroy(resource);
    return DXWL_OK;
}
int dxwl_release_buffer(int32_t buffer_id)
{
    struct dxwl_buffer *buffer = find_buffer(buffer_id);
    if (buffer == NULL || buffer->resource == NULL)
        return DXWL_ERR;
    if (buffer->sync_release_fd >= 0) {
        signal_syncobj_point(buffer->sync_release_fd, buffer->sync_release_point);
        close(buffer->sync_release_fd);
        buffer->sync_release_fd = -1;
    }
    wl_buffer_send_release(buffer->resource);
    return DXWL_OK;
}
int dxwl_close_surface(int32_t surface_id)
{
    struct dxwl_surface *surface = find_surface(surface_id);
    if (surface == NULL)
        return DXWL_ERR;
    if (surface->toplevel != NULL)
        xdg_toplevel_send_close(surface->toplevel);
    surface->closing = 1;
    surface->close_deadline_ms = now_ms() + DXWL_CLOSE_TIMEOUT_MS;
    return DXWL_OK;
}
int dxwl_popup_done(int32_t surface_id)
{
    struct dxwl_surface *surface = find_surface(surface_id);
    if (surface == NULL || surface->popup == NULL)
        return DXWL_ERR;
    xdg_popup_send_popup_done(surface->popup);
    popup_closed(surface);
    return DXWL_OK;
}
int dxwl_decoration(int32_t surface_id, int32_t mode)
{
    struct dxwl_surface *surface = find_surface(surface_id);
    if (surface == NULL || (mode != DXWL_DECORATION_SERVER && mode != DXWL_DECORATION_CLIENT))
        return DXWL_ERR;
    surface->decoration_mode = mode;
    send_decoration_configure(surface);
    return DXWL_OK;
}
int dxwl_surface_scale(int32_t surface_id, int32_t scale)
{
    struct dxwl_surface *surface = find_surface(surface_id);
    if (surface == NULL || scale <= 0)
        return DXWL_ERR;
    surface->scale = scale;
    if (surface->fractional_scale != NULL)
        wp_fractional_scale_v1_send_preferred_scale(surface->fractional_scale, (uint32_t)scale);
    return DXWL_OK;
}
int dxwl_output(int32_t width, int32_t height, int32_t scale, const char *name, const char *make, const char *model)
{
    struct dxwl_output *output;
    if (width <= 0 || height <= 0 || scale <= 0)
        return DXWL_ERR;
    output = find_output(0);
    if (output == NULL) {
        output = new_output_record(0);
        if (output == NULL)
            return DXWL_ERR;
        register_output_global(output);
    }
    output->width = width;
    output->height = height;
    output->scale = scale;
    output->pristine = 0;
    output->logical_set = 0;
    if (name != NULL)
        snprintf(output->name, sizeof(output->name), "%s", name);
    if (make != NULL)
        snprintf(output->make, sizeof(output->make), "%s", make);
    if (model != NULL)
        snprintf(output->model, sizeof(output->model), "%s", model);
    if (width > host.screen_width)
        host.screen_width = width;
    if (height > host.screen_height)
        host.screen_height = height;
    send_output_update(output);
    refresh_output_preferred(output);
    return DXWL_OK;
}
