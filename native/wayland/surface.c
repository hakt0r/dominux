#include "internal.h"
#include "internal.h"
void callback_destroyed(struct wl_resource *resource)
{
    struct dxwl_callback *callback = wl_resource_get_user_data(resource);
    if (callback == NULL)
        return;
    unlink_callback(callback);
    free(callback);
}
void feedback_destroyed(struct wl_resource *resource)
{
    struct dxwl_presentation_feedback *feedback = wl_resource_get_user_data(resource);
    if (feedback == NULL)
        return;
    unlink_feedback(feedback);
    free(feedback);
}
void detach_children(struct dxwl_surface *surface)
{
    struct dxwl_surface *child;
    for (child = host.surfaces; child != NULL; child = child->next) {
        if (child->parent != surface->id)
            continue;
        child->parent = -1;
        if (child->subsurface != NULL)
            wl_resource_set_user_data(child->subsurface, NULL);
        child->subsurface = NULL;
    }
}
void detach_popups(struct dxwl_surface *surface)
{
    struct dxwl_surface *popup;
    for (popup = host.surfaces; popup != NULL; popup = popup->next) {
        if (popup->popup_parent != surface->id || popup->popup == NULL)
            continue;
        xdg_popup_send_popup_done(popup->popup);
        wl_resource_destroy(popup->popup);
    }
}
void drop_surface_roles(struct dxwl_surface *surface)
{
    if (surface->subsurface != NULL)
        wl_resource_destroy(surface->subsurface);
    if (surface->popup != NULL)
        wl_resource_destroy(surface->popup);
    if (surface->decoration != NULL)
        wl_resource_destroy(surface->decoration);
    if (surface->fractional_scale != NULL)
        wl_resource_destroy(surface->fractional_scale);
    if (surface->viewport != NULL)
        wl_resource_destroy(surface->viewport);
}
void surface_destroyed(struct wl_resource *resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    struct dxwl_callback *callback;
    struct dxwl_callback *next;
    struct dxwl_presentation_feedback *feedback;
    struct dxwl_presentation_feedback *feedback_next;
    if (surface == NULL)
        return;
    if (!surface->dead)
        emit_event(DXWL_EV_SURFACE_DEL, surface->id, 0);
    text_input_surface_destroyed(surface->id);
    constraint_surface_destroyed(surface->id);
    syncobj_surface_destroyed(surface->id);
    layer_surface_surface_destroyed(surface);
    surface_release_icon_state(surface);
    surface_release_input_roles(surface);
    surface->dead = 1;
    surface->closing = 0;
    unlink_surface(surface);
    clear_surface_focus(surface);
    detach_children(surface);
    detach_popups(surface);
    surface_free_region_states(surface);
    drop_surface_roles(surface);
    if (surface->toplevel != NULL)
        wl_resource_set_user_data(surface->toplevel, NULL);
    if (surface->xdg_surface != NULL)
        wl_resource_set_user_data(surface->xdg_surface, NULL);
    for (callback = host.callbacks; callback != NULL; callback = next) {
        next = callback->next;
        if (callback->surface == surface->id)
            wl_resource_destroy(callback->resource);
    }
    for (feedback = host.feedbacks; feedback != NULL; feedback = feedback_next) {
        feedback_next = feedback->next;
        if (feedback->surface != surface->id)
            continue;
        if (feedback->resource != NULL) {
            wl_resource_post_event(feedback->resource, 2);
            wl_resource_destroy(feedback->resource);
        }
    }
    free(surface);
}
void destroy_surface_now(struct dxwl_surface *surface)
{
    struct wl_resource *toplevel;
    struct wl_resource *xdg_surface;
    struct wl_resource *resource;
    if (surface == NULL || surface->dead)
        return;
    toplevel = surface->toplevel;
    xdg_surface = surface->xdg_surface;
    resource = surface->resource;
    text_input_surface_destroyed(surface->id);
    layer_surface_surface_destroyed(surface);
    surface_release_icon_state(surface);
    surface_release_input_roles(surface);
    surface->dead = 1;
    surface->closing = 0;
    emit_event(DXWL_EV_SURFACE_DEL, surface->id, 0);
    constraint_surface_destroyed(surface->id);
    syncobj_surface_destroyed(surface->id);
    unlink_surface(surface);
    clear_surface_focus(surface);
    detach_children(surface);
    detach_popups(surface);
    surface->toplevel = NULL;
    surface->xdg_surface = NULL;
    surface_free_region_states(surface);
    drop_surface_roles(surface);
    if (toplevel != NULL)
        wl_resource_destroy(toplevel);
    if (xdg_surface != NULL)
        wl_resource_destroy(xdg_surface);
    if (resource != NULL)
        wl_resource_destroy(resource);
    else
        free(surface);
}
void surface_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}
void surface_attach(struct wl_client *client, struct wl_resource *resource, struct wl_resource *buffer, int32_t x,
                    int32_t y)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    struct dxwl_buffer *entry = buffer == NULL ? NULL : wl_resource_get_user_data(buffer);
    UNUSED(client);
    if (surface == NULL)
        return;
    if (wl_resource_get_version(resource) >= 5 && (x != 0 || y != 0)) {
        post_error(resource, WL_SURFACE_ERROR_INVALID_OFFSET, "attach offset is not allowed on v5");
        return;
    }
    if (entry != NULL && entry->failed)
        entry = NULL;
    surface->pending_buffer = entry == NULL ? -1 : entry->id;
    surface->pending_attach_x = entry == NULL ? 0 : x;
    surface->pending_attach_y = entry == NULL ? 0 : y;
    if (wl_resource_get_version(resource) < 5) {
        surface->pending_offset_x = surface->pending_attach_x;
        surface->pending_offset_y = surface->pending_attach_y;
        surface->pending_offset_set = 1;
    }
    if (entry != NULL)
        emit_buffer(DXWL_EV_BUFFER, surface->id, entry, x, y);
}
void surface_damage(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y, int32_t width,
                    int32_t height)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    UNUSED(client);
    if (surface == NULL || width <= 0 || height <= 0)
        return;
    if (surface->pending_damage_count >= DXWL_DAMAGE_MAX)
        return;
    surface->pending_damage[surface->pending_damage_count].x = x;
    surface->pending_damage[surface->pending_damage_count].y = y;
    surface->pending_damage[surface->pending_damage_count].width = width;
    surface->pending_damage[surface->pending_damage_count].height = height;
    surface->pending_damage_count++;
}
void surface_damage_buffer(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y, int32_t width,
                           int32_t height)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    UNUSED(client);
    if (surface == NULL || width <= 0 || height <= 0)
        return;
    if (surface->pending_damage_buffer_count >= DXWL_DAMAGE_MAX)
        return;
    surface->pending_damage_buffer[surface->pending_damage_buffer_count].x = x;
    surface->pending_damage_buffer[surface->pending_damage_buffer_count].y = y;
    surface->pending_damage_buffer[surface->pending_damage_buffer_count].width = width;
    surface->pending_damage_buffer[surface->pending_damage_buffer_count].height = height;
    surface->pending_damage_buffer_count++;
}
void surface_set_input_region(struct wl_client *client, struct wl_resource *resource,
                              struct wl_resource *region_resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    struct dxwl_region *region = region_resource == NULL ? NULL : wl_resource_get_user_data(region_resource);
    UNUSED(client);
    if (surface == NULL)
        return;
    region_state_copy(&surface->pending_input, region == NULL ? NULL : region->rects,
                      region == NULL ? 0 : region->count);
}
void surface_set_opaque_region(struct wl_client *client, struct wl_resource *resource,
                               struct wl_resource *region_resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    struct dxwl_region *region = region_resource == NULL ? NULL : wl_resource_get_user_data(region_resource);
    UNUSED(client);
    if (surface == NULL)
        return;
    region_state_copy(&surface->pending_opaque, region == NULL ? NULL : region->rects,
                      region == NULL ? 0 : region->count);
}
void surface_frame(struct wl_client *client, struct wl_resource *resource, uint32_t id)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    struct dxwl_callback *callback;
    if (surface == NULL)
        return;
    callback = calloc(1, sizeof(*callback));
    if (callback == NULL)
        return;
    callback->id = host.next_callback++;
    callback->surface = surface->id;
    callback->resource = wl_resource_create(client, &wl_callback_interface, wl_resource_get_version(resource), id);
    if (callback->resource == NULL) {
        free(callback);
        return;
    }
    wl_resource_set_implementation(callback->resource, NULL, callback, callback_destroyed);
    callback->next = host.callbacks;
    host.callbacks = callback;
    emit_event(DXWL_EV_FRAME, surface->id, callback->id);
}
void surface_set_buffer_scale(struct wl_client *client, struct wl_resource *resource, int32_t scale)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    UNUSED(client);
    if (surface == NULL)
        return;
    if (scale <= 0) {
        post_error(resource, WL_SURFACE_ERROR_INVALID_SCALE, "buffer scale must be positive");
        return;
    }
    surface->pending_buffer_scale = scale;
}
void surface_set_buffer_transform(struct wl_client *client, struct wl_resource *resource, int32_t transform)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    UNUSED(client);
    if (surface == NULL)
        return;
    if (transform < 0 || transform > 7) {
        post_error(resource, WL_SURFACE_ERROR_INVALID_TRANSFORM, "invalid buffer transform");
        return;
    }
    surface->pending_buffer_transform = (uint32_t)transform;
}
void surface_offset(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    UNUSED(client);
    if (surface == NULL)
        return;
    surface->pending_offset_x = x;
    surface->pending_offset_y = y;
    surface->pending_offset_set = 1;
}
void emit_damage_state(struct dxwl_surface *surface)
{
    int index;
    for (index = 0; index < surface->pending_damage_count; index++) {
        dxwl_event event;
        memset(&event, 0, sizeof(event));
        event.type = DXWL_EV_DAMAGE;
        event.a = surface->id;
        event.b = surface->pending_damage[index].x;
        event.c = surface->pending_damage[index].y;
        event.width = (uint32_t)surface->pending_damage[index].width;
        event.height = (uint32_t)surface->pending_damage[index].height;
        event.fd = -1;
        emit_record(&event);
    }
    for (index = 0; index < surface->pending_damage_buffer_count; index++) {
        dxwl_event event;
        memset(&event, 0, sizeof(event));
        event.type = DXWL_EV_DAMAGE_BUFFER;
        event.a = surface->id;
        event.b = surface->pending_damage_buffer[index].x;
        event.c = surface->pending_damage_buffer[index].y;
        event.width = (uint32_t)surface->pending_damage_buffer[index].width;
        event.height = (uint32_t)surface->pending_damage_buffer[index].height;
        event.fd = -1;
        emit_record(&event);
    }
    surface->pending_damage_count = 0;
    surface->pending_damage_buffer_count = 0;
}
void apply_pending_surface_state(struct dxwl_surface *surface)
{
    if (surface->pending_buffer_scale != surface->current_buffer_scale) {
        surface->current_buffer_scale = surface->pending_buffer_scale;
        emit_event(DXWL_EV_BUFFER_SCALE, surface->id, surface->current_buffer_scale);
    }
    if (surface->pending_buffer_transform != surface->current_buffer_transform) {
        surface->current_buffer_transform = surface->pending_buffer_transform;
        emit_event(DXWL_EV_BUFFER_TRANSFORM, surface->id, (int32_t)surface->current_buffer_transform);
    }
    if (surface->pending_offset_set) {
        if (surface->pending_offset_x != surface->current_offset_x ||
            surface->pending_offset_y != surface->current_offset_y)
            emit_event4(DXWL_EV_SURFACE_OFFSET, surface->id, surface->pending_offset_x, surface->pending_offset_y, 0);
        surface->current_offset_x = surface->pending_offset_x;
        surface->current_offset_y = surface->pending_offset_y;
        surface->pending_offset_set = 0;
    }
    if (surface->view_dirty) {
        dxwl_event event;
        memset(&event, 0, sizeof(event));
        event.type = DXWL_EV_VIEWPORT_SOURCE;
        event.a = surface->id;
        event.b = surface->pending_view_src_set ? surface->pending_view_src_x : -1;
        event.c = surface->pending_view_src_set ? surface->pending_view_src_y : -1;
        event.width = surface->pending_view_src_set ? (uint32_t)surface->pending_view_src_width : 0;
        event.height = surface->pending_view_src_set ? (uint32_t)surface->pending_view_src_height : 0;
        event.fd = -1;
        emit_record(&event);
        surface->current_view_src_x = surface->pending_view_src_x;
        surface->current_view_src_y = surface->pending_view_src_y;
        surface->current_view_src_width = surface->pending_view_src_width;
        surface->current_view_src_height = surface->pending_view_src_height;
        surface->current_view_src_set = surface->pending_view_src_set;
        memset(&event, 0, sizeof(event));
        event.type = DXWL_EV_VIEWPORT_DEST;
        event.a = surface->id;
        event.b = surface->pending_view_dst_set ? surface->pending_view_dst_width : -1;
        event.c = surface->pending_view_dst_set ? surface->pending_view_dst_height : -1;
        event.fd = -1;
        emit_record(&event);
        surface->current_view_dst_width = surface->pending_view_dst_width;
        surface->current_view_dst_height = surface->pending_view_dst_height;
        surface->current_view_dst_set = surface->pending_view_dst_set;
        surface->view_dirty = 0;
    }
    if (surface->pending_input.present) {
        region_state_copy(&surface->current_input, surface->pending_input.rects, surface->pending_input.count);
        surface->pending_input.present = 0;
        emit_region_state(surface, DXWL_REGION_INPUT, &surface->current_input);
    }
    if (surface->pending_opaque.present) {
        region_state_copy(&surface->current_opaque, surface->pending_opaque.rects, surface->pending_opaque.count);
        surface->pending_opaque.present = 0;
        emit_region_state(surface, DXWL_REGION_OPAQUE, &surface->current_opaque);
    }
}
void surface_commit(struct wl_client *client, struct wl_resource *resource)
{
    struct dxwl_surface *surface = wl_resource_get_user_data(resource);
    struct dxwl_buffer *buffer;
    int32_t attached;
    UNUSED(client);
    if (surface == NULL)
        return;
    if (syncobj_validate_commit(surface) != DXWL_OK)
        return;
    if (surface->pending_buffer_scale > 0 && surface->pending_buffer != DXWL_NO_PENDING &&
        surface->pending_buffer >= 0) {
        struct dxwl_buffer *pending = find_buffer(surface->pending_buffer);
        if (pending != NULL && (pending->width % (uint32_t)surface->pending_buffer_scale != 0 ||
                                pending->height % (uint32_t)surface->pending_buffer_scale != 0)) {
            post_error(resource, WL_SURFACE_ERROR_INVALID_SIZE, "buffer size is not a multiple of buffer scale");
            return;
        }
    }
    apply_pending_surface_state(surface);
    emit_damage_state(surface);
    surface_commit_icon(surface);
    text_input_surface_commit(surface);
    attached = surface->pending_buffer;
    if (attached != DXWL_NO_PENDING)
        surface->current_buffer = attached;
    surface->pending_buffer = DXWL_NO_PENDING;
    layer_surface_commit(surface, attached);
    buffer = find_buffer(surface->current_buffer);
    emit_buffer(DXWL_EV_COMMIT, surface->id, buffer, surface->current_offset_x, surface->current_offset_y);
}
const struct wl_surface_interface surface_implementation = {
    .destroy = surface_destroy,
    .attach = surface_attach,
    .damage = surface_damage,
    .frame = surface_frame,
    .set_opaque_region = surface_set_opaque_region,
    .set_input_region = surface_set_input_region,
    .commit = surface_commit,
    .set_buffer_transform = surface_set_buffer_transform,
    .set_buffer_scale = surface_set_buffer_scale,
    .damage_buffer = surface_damage_buffer,
    .offset = surface_offset,
};
