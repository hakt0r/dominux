#include "internal.h"

/* --- wl_surface ----------------------------------------------------------- */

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

void surface_attach(struct wl_client *client, struct wl_resource *resource,
                           struct wl_resource *buffer, int32_t x, int32_t y)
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


void surface_damage(struct wl_client *client, struct wl_resource *resource,
                           int32_t x, int32_t y, int32_t width, int32_t height)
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

void surface_damage_buffer(struct wl_client *client, struct wl_resource *resource,
                                  int32_t x, int32_t y, int32_t width, int32_t height)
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

void add_region_rect(struct dxwl_region *region, int32_t x, int32_t y, int32_t width,
                            int32_t height)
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

void region_add(struct wl_client *client, struct wl_resource *resource, int32_t x, int32_t y,
                       int32_t width, int32_t height)
{
    struct dxwl_region *region = wl_resource_get_user_data(resource);

    UNUSED(client);
    add_region_rect(region, x, y, width, height);
}

void region_subtract(struct wl_client *client, struct wl_resource *resource, int32_t x,
                            int32_t y, int32_t width, int32_t height)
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
            kept[count++] = (struct dxwl_rect){ left, top, cut_left - left, bottom - top };
        if (cut_right < right)
            kept[count++] = (struct dxwl_rect){ cut_right, top, right - cut_right, bottom - top };
        if (cut_top > top && cut_left < cut_right && cut_right > left && cut_left < right) {
            int32_t inner_left = cut_left > left ? cut_left : left;
            int32_t inner_right = cut_right < right ? cut_right : right;
            kept[count++] = (struct dxwl_rect){ inner_left, top, inner_right - inner_left, cut_top - top };
        }
        if (cut_bottom < bottom) {
            int32_t inner_left = cut_left > left ? cut_left : left;
            int32_t inner_right = cut_right < right ? cut_right : right;
            kept[count++] = (struct dxwl_rect){ inner_left, cut_bottom, inner_right - inner_left, bottom - cut_bottom };
        }
    }
    free(region->rects);
    region->rects = kept;
    region->count = count;
    region->capacity = capacity;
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
    callback->resource = wl_resource_create(client, &wl_callback_interface,
                                            wl_resource_get_version(resource), id);
    if (callback->resource == NULL) {
        free(callback);
        return;
    }
    wl_resource_set_implementation(callback->resource, NULL, callback, callback_destroyed);
    callback->next = host.callbacks;
    host.callbacks = callback;
    emit_event(DXWL_EV_FRAME, surface->id, callback->id);
}

void surface_set_buffer_scale(struct wl_client *client, struct wl_resource *resource,
                                     int32_t scale)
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

void surface_set_buffer_transform(struct wl_client *client, struct wl_resource *resource,
                                         int32_t transform)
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
            emit_event4(DXWL_EV_SURFACE_OFFSET, surface->id, surface->pending_offset_x,
                        surface->pending_offset_y, 0);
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
        region_state_copy(&surface->current_input, surface->pending_input.rects,
                          surface->pending_input.count);
        surface->pending_input.present = 0;
        emit_region_state(surface, DXWL_REGION_INPUT, &surface->current_input);
    }
    if (surface->pending_opaque.present) {
        region_state_copy(&surface->current_opaque, surface->pending_opaque.rects,
                          surface->pending_opaque.count);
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

        if (pending != NULL &&
            (pending->width % (uint32_t)surface->pending_buffer_scale != 0 ||
             pending->height % (uint32_t)surface->pending_buffer_scale != 0)) {
            post_error(resource, WL_SURFACE_ERROR_INVALID_SIZE,
                       "buffer size is not a multiple of buffer scale");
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
    emit_buffer(DXWL_EV_COMMIT, surface->id, buffer, surface->current_offset_x,
                surface->current_offset_y);
}


static const struct wl_surface_interface surface_implementation = {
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

/* --- wl_region ------------------------------------------------------------ */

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

/* --- wl_compositor -------------------------------------------------------- */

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
    surface->resource = wl_resource_create(client, &wl_surface_interface,
                                           wl_resource_get_version(resource), id);
    if (surface->resource == NULL) {
        free(surface);
        return;
    }
    wl_resource_set_implementation(surface->resource, &surface_implementation, surface,
                                   surface_destroyed);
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
    region->resource = wl_resource_create(client, &wl_region_interface,
                                          wl_resource_get_version(resource), id);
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
    struct wl_resource *resource = wl_resource_create(client, &wl_compositor_interface,
                                                      (int)version, id);

    UNUSED(data);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &compositor_implementation, NULL, NULL);
}

/* --- wl_buffer ------------------------------------------------------------ */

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

