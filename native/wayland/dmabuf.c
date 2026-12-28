#include "internal.h"
#include "internal.h"
void dmabuf_reset_formats(void)
{
    static const uint32_t formats[] = {
        DXWL_DRM_FORMAT_ARGB8888,    DXWL_DRM_FORMAT_XRGB8888,    DXWL_DRM_FORMAT_ABGR8888,
        DXWL_DRM_FORMAT_XBGR8888,    DXWL_DRM_FORMAT_XRGB2101010, DXWL_DRM_FORMAT_ABGR2101010,
        DXWL_DRM_FORMAT_XBGR2101010, DXWL_DRM_FORMAT_NV12,        DXWL_DRM_FORMAT_P010,
    };
    uint32_t index;
    host.dmabuf_format_count = (uint32_t)(sizeof(formats) / sizeof(formats[0]));
    for (index = 0; index < host.dmabuf_format_count; index++) {
        host.dmabuf_formats[index] = formats[index];
        host.dmabuf_format_planes[index] =
            formats[index] == DXWL_DRM_FORMAT_NV12 || formats[index] == DXWL_DRM_FORMAT_P010 ? 2u : 1u;
    }
    host.dmabuf_modifier_count = 2;
    host.dmabuf_modifiers[0] = DXWL_DRM_MOD_LINEAR;
    host.dmabuf_modifiers[1] = DXWL_DRM_MOD_INVALID;
}
struct dxwl_params *params_of(struct wl_resource *resource) { return wl_resource_get_user_data(resource); }
void params_destroyed(struct wl_resource *resource)
{
    struct dxwl_params *params = params_of(resource);
    uint32_t index;
    if (params == NULL)
        return;
    for (index = 0; index < DXWL_DMABUF_PLANES; index++)
        if (params->planes[index].fd >= 0)
            close(params->planes[index].fd);
    free(params);
}
void params_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}
void params_add(struct wl_client *client, struct wl_resource *resource, int32_t fd, uint32_t plane_idx, uint32_t offset,
                uint32_t stride, uint32_t modifier_hi, uint32_t modifier_lo)
{
    struct dxwl_params *params = params_of(resource);
    UNUSED(client);
    if (params == NULL) {
        close(fd);
        return;
    }
    if (params->consumed) {
        close(fd);
        post_error(resource, ZWP_LINUX_BUFFER_PARAMS_V1_ERROR_ALREADY_USED, "params already used");
        return;
    }
    if (plane_idx >= DXWL_DMABUF_PLANES) {
        close(fd);
        post_error(resource, ZWP_LINUX_BUFFER_PARAMS_V1_ERROR_PLANE_IDX, "plane index out of range");
        return;
    }
    if ((params->seen & (1u << plane_idx)) != 0) {
        close(fd);
        post_error(resource, ZWP_LINUX_BUFFER_PARAMS_V1_ERROR_PLANE_SET, "plane already set");
        return;
    }
    params->planes[plane_idx].fd = fd;
    params->planes[plane_idx].offset = offset;
    params->planes[plane_idx].stride = stride;
    params->planes[plane_idx].modifier = ((uint64_t)modifier_hi << 32) | modifier_lo;
    params->seen |= 1u << plane_idx;
}
uint32_t dmabuf_format_planes(uint32_t format)
{
    uint32_t index;
    for (index = 0; index < host.dmabuf_format_count; index++)
        if (host.dmabuf_formats[index] == format)
            return host.dmabuf_format_planes[index];
    return 0;
}
int dmabuf_modifier_supported(uint64_t modifier)
{
    uint32_t index;
    if (modifier == DXWL_DRM_MOD_INVALID || modifier == DXWL_DRM_MOD_LINEAR)
        return 1;
    for (index = 0; index < host.dmabuf_modifier_count; index++)
        if (host.dmabuf_modifiers[index] == modifier)
            return 1;
    return 0;
}
void close_dmabuf_planes(struct dxwl_buffer *buffer)
{
    int index;
    for (index = 0; index < buffer->plane_count; index++) {
        if (buffer->planes[index].fd >= 0) {
            close(buffer->planes[index].fd);
            buffer->planes[index].fd = -1;
        }
    }
}
void dmabuf_buffer_init_fds(struct dxwl_buffer *buffer)
{
    int index;
    for (index = 0; index < DXWL_DMABUF_PLANES; index++)
        buffer->planes[index].fd = -1;
    buffer->sync_release_fd = -1;
}
struct dxwl_buffer *dmabuf_buffer_new(struct wl_client *client, struct wl_resource *resource,
                                      struct dxwl_params *params, uint32_t id, int32_t width, int32_t height,
                                      uint32_t format)
{
    uint32_t planes_needed = dmabuf_format_planes(format);
    uint32_t expected_mask;
    uint64_t modifier;
    struct dxwl_buffer *buffer;
    uint32_t index;
    params->consumed = 1;
    if (width <= 0 || height <= 0 || planes_needed == 0 || planes_needed > DXWL_DMABUF_PLANES)
        return NULL;
    expected_mask = (1u << planes_needed) - 1u;
    if ((params->seen & expected_mask) != expected_mask || (params->seen & ~expected_mask) != 0)
        return NULL;
    modifier = params->planes[0].modifier;
    for (index = 0; index < planes_needed; index++) {
        if (params->planes[index].fd < 0 || params->planes[index].stride == 0)
            return NULL;
        if (params->planes[index].modifier != modifier)
            return NULL;
    }
    if (!dmabuf_modifier_supported(modifier))
        return NULL;
    buffer = calloc(1, sizeof(*buffer));
    if (buffer == NULL)
        return NULL;
    buffer->id = host.next_buffer++;
    buffer->pool = NULL;
    buffer->references = 1;
    dmabuf_buffer_init_fds(buffer);
    buffer->width = (uint32_t)width;
    buffer->height = (uint32_t)height;
    buffer->stride = params->planes[0].stride;
    buffer->offset = params->planes[0].offset;
    buffer->format = format;
    buffer->plane_count = (int)planes_needed;
    for (index = 0; index < planes_needed; index++) {
        buffer->planes[index] = params->planes[index];
        params->planes[index].fd = -1;
    }
    buffer->resource = wl_resource_create(client, &wl_buffer_interface, wl_resource_get_version(resource), id);
    if (buffer->resource == NULL) {
        close_dmabuf_planes(buffer);
        free(buffer);
        return NULL;
    }
    wl_resource_set_implementation(buffer->resource, &buffer_implementation, buffer, buffer_destroyed);
    buffer->next = host.buffers;
    host.buffers = buffer;
    return buffer;
}
struct dxwl_buffer *dmabuf_failed_buffer(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                         int32_t width, int32_t height, uint32_t format)
{
    struct dxwl_buffer *buffer = calloc(1, sizeof(*buffer));
    if (buffer == NULL)
        return NULL;
    buffer->id = host.next_buffer++;
    dmabuf_buffer_init_fds(buffer);
    buffer->references = 1;
    buffer->failed = 1;
    buffer->width = width > 0 ? (uint32_t)width : 0;
    buffer->height = height > 0 ? (uint32_t)height : 0;
    buffer->format = format;
    buffer->resource = wl_resource_create(client, &wl_buffer_interface, wl_resource_get_version(resource), id);
    if (buffer->resource == NULL) {
        free(buffer);
        return NULL;
    }
    wl_resource_set_implementation(buffer->resource, &buffer_implementation, buffer, buffer_destroyed);
    buffer->next = host.buffers;
    host.buffers = buffer;
    return buffer;
}
void params_create(struct wl_client *client, struct wl_resource *resource, int32_t width, int32_t height,
                   uint32_t format, uint32_t flags)
{
    struct dxwl_params *params = params_of(resource);
    struct dxwl_buffer *buffer;
    UNUSED(flags);
    if (params == NULL)
        return;
    if (params->consumed) {
        post_error(resource, ZWP_LINUX_BUFFER_PARAMS_V1_ERROR_ALREADY_USED, "params already used");
        return;
    }
    buffer = dmabuf_buffer_new(client, resource, params, 0, width, height, format);
    if (buffer == NULL) {
        zwp_linux_buffer_params_v1_send_failed(resource);
        return;
    }
    zwp_linux_buffer_params_v1_send_created(resource, buffer->resource);
}
void params_create_immed(struct wl_client *client, struct wl_resource *resource, uint32_t id, int32_t width,
                         int32_t height, uint32_t format, uint32_t flags)
{
    struct dxwl_params *params = params_of(resource);
    struct dxwl_buffer *buffer;
    UNUSED(flags);
    if (params == NULL)
        return;
    if (params->consumed) {
        post_error(resource, ZWP_LINUX_BUFFER_PARAMS_V1_ERROR_ALREADY_USED, "params already used");
        return;
    }
    buffer = dmabuf_buffer_new(client, resource, params, id, width, height, format);
    if (buffer == NULL) {
        dmabuf_failed_buffer(client, resource, id, width, height, format);
        zwp_linux_buffer_params_v1_send_failed(resource);
    }
}
static const struct zwp_linux_buffer_params_v1_interface params_implementation = {
    .destroy = params_destroy,
    .add = params_add,
    .create = params_create,
    .create_immed = params_create_immed,
};
void dmabuf_create_params(struct wl_client *client, struct wl_resource *resource, uint32_t id)
{
    struct dxwl_params *params = calloc(1, sizeof(*params));
    struct wl_resource *params_resource;
    uint32_t index;
    if (params == NULL)
        return;
    for (index = 0; index < DXWL_DMABUF_PLANES; index++)
        params->planes[index].fd = -1;
    params_resource =
        wl_resource_create(client, &zwp_linux_buffer_params_v1_interface, wl_resource_get_version(resource), id);
    if (params_resource == NULL) {
        free(params);
        return;
    }
    wl_resource_set_implementation(params_resource, &params_implementation, params, params_destroyed);
}
void dmabuf_feedback_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}
static const struct zwp_linux_dmabuf_feedback_v1_interface dmabuf_feedback_implementation = {
    .destroy = dmabuf_feedback_destroy,
};
void send_dmabuf_tranche(struct wl_resource *resource, struct wl_array *device_array, const uint16_t *indices,
                         size_t count, uint32_t flags)
{
    struct wl_array index_array;
    if (count == 0)
        return;
    zwp_linux_dmabuf_feedback_v1_send_tranche_target_device(resource, device_array);
    zwp_linux_dmabuf_feedback_v1_send_tranche_flags(resource, flags);
    wl_array_init(&index_array);
    wl_array_add(&index_array, count * sizeof(indices[0]));
    memcpy(index_array.data, indices, count * sizeof(indices[0]));
    zwp_linux_dmabuf_feedback_v1_send_tranche_formats(resource, &index_array);
    wl_array_release(&index_array);
    zwp_linux_dmabuf_feedback_v1_send_tranche_done(resource);
}
void send_dmabuf_feedback(struct wl_resource *resource)
{
    struct dxwl_dmabuf_format_entry entries[DXWL_DMABUF_FORMATS * DXWL_DMABUF_MODIFIERS];
    uint16_t all_indices[DXWL_DMABUF_FORMATS * DXWL_DMABUF_MODIFIERS];
    uint16_t linear_indices[DXWL_DMABUF_FORMATS * DXWL_DMABUF_MODIFIERS];
    uint64_t device = host.dmabuf_device;
    struct wl_array device_array;
    int fd;
    int sent;
    size_t count = 0;
    size_t linear_count = 0;
    uint32_t format_index;
    uint32_t modifier_index;
    for (format_index = 0; format_index < host.dmabuf_format_count; format_index++) {
        for (modifier_index = 0; modifier_index < host.dmabuf_modifier_count; modifier_index++) {
            uint64_t modifier = host.dmabuf_modifiers[modifier_index];
            entries[count].format = host.dmabuf_formats[format_index];
            entries[count].pad = 0;
            entries[count].modifier = modifier;
            all_indices[count] = (uint16_t)count;
            if (modifier == DXWL_DRM_MOD_LINEAR)
                linear_indices[linear_count++] = (uint16_t)count;
            count++;
        }
    }
    fd = memfd_create("dominux-dmabuf-formats", MFD_CLOEXEC);
    if (fd >= 0 && count > 0) {
        size_t bytes = count * sizeof(entries[0]);
        if (ftruncate(fd, (off_t)bytes) == 0) {
            void *map = mmap(NULL, bytes, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
            if (map != MAP_FAILED) {
                memcpy(map, entries, bytes);
                munmap(map, bytes);
                if (post_client_fd(fd, &sent) == 0) {
                    close(fd);
                    fd = -1;
                    zwp_linux_dmabuf_feedback_v1_send_format_table(resource, sent, (uint32_t)bytes);
                    defer_close(sent);
                }
            }
        }
    }
    if (fd >= 0)
        close(fd);
    wl_array_init(&device_array);
    wl_array_add(&device_array, sizeof(device));
    memcpy(device_array.data, &device, sizeof(device));
    zwp_linux_dmabuf_feedback_v1_send_main_device(resource, &device_array);
    send_dmabuf_tranche(resource, &device_array, linear_indices, linear_count,
                        ZWP_LINUX_DMABUF_FEEDBACK_V1_TRANCHE_FLAGS_SCANOUT);
    if (linear_count != count)
        send_dmabuf_tranche(resource, &device_array, all_indices, count, 0);
    zwp_linux_dmabuf_feedback_v1_send_done(resource);
    wl_array_release(&device_array);
}
void dmabuf_get_default_feedback(struct wl_client *client, struct wl_resource *resource, uint32_t id)
{
    struct wl_resource *feedback =
        wl_resource_create(client, &zwp_linux_dmabuf_feedback_v1_interface, wl_resource_get_version(resource), id);
    if (feedback == NULL)
        return;
    wl_resource_set_implementation(feedback, &dmabuf_feedback_implementation, NULL, NULL);
    send_dmabuf_feedback(feedback);
}
void dmabuf_get_surface_feedback(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                 struct wl_resource *surface_resource)
{
    struct wl_resource *feedback;
    UNUSED(surface_resource);
    feedback =
        wl_resource_create(client, &zwp_linux_dmabuf_feedback_v1_interface, wl_resource_get_version(resource), id);
    if (feedback == NULL)
        return;
    wl_resource_set_implementation(feedback, &dmabuf_feedback_implementation, NULL, NULL);
    send_dmabuf_feedback(feedback);
}
void dmabuf_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}
static const struct zwp_linux_dmabuf_v1_interface dmabuf_implementation = {
    .destroy = dmabuf_destroy,
    .create_params = dmabuf_create_params,
    .get_default_feedback = dmabuf_get_default_feedback,
    .get_surface_feedback = dmabuf_get_surface_feedback,
};
void bind_dmabuf(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource;
    uint32_t format_index;
    uint32_t modifier_index;
    UNUSED(data);
    if (version > 5)
        version = 5;
    resource = wl_resource_create(client, &zwp_linux_dmabuf_v1_interface, (int)version, id);
    if (resource == NULL)
        return;
    wl_resource_set_implementation(resource, &dmabuf_implementation, NULL, NULL);
    if (version >= 4)
        return;
    for (format_index = 0; format_index < host.dmabuf_format_count; format_index++) {
        zwp_linux_dmabuf_v1_send_format(resource, host.dmabuf_formats[format_index]);
        if (version < ZWP_LINUX_DMABUF_V1_MODIFIER_SINCE_VERSION)
            continue;
        for (modifier_index = 0; modifier_index < host.dmabuf_modifier_count; modifier_index++)
            zwp_linux_dmabuf_v1_send_modifier(resource, host.dmabuf_formats[format_index],
                                              (uint32_t)(host.dmabuf_modifiers[modifier_index] >> 32),
                                              (uint32_t)host.dmabuf_modifiers[modifier_index]);
    }
}
