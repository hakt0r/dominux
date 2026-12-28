#include "internal.h"

/* --- zwp_linux_dmabuf_v1 -------------------------------------------------- */

void dmabuf_reset_formats(void)
{
    static const uint32_t formats[] = {
        DXWL_DRM_FORMAT_ARGB8888, DXWL_DRM_FORMAT_XRGB8888,
        DXWL_DRM_FORMAT_ABGR8888, DXWL_DRM_FORMAT_XBGR8888,
        DXWL_DRM_FORMAT_XRGB2101010, DXWL_DRM_FORMAT_ABGR2101010,
        DXWL_DRM_FORMAT_XBGR2101010, DXWL_DRM_FORMAT_NV12, DXWL_DRM_FORMAT_P010,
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

struct dxwl_params *params_of(struct wl_resource *resource)
{
    return wl_resource_get_user_data(resource);
}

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

void params_add(struct wl_client *client, struct wl_resource *resource, int32_t fd,
                       uint32_t plane_idx, uint32_t offset, uint32_t stride, uint32_t modifier_hi,
                       uint32_t modifier_lo)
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
                                             struct dxwl_params *params, uint32_t id, int32_t width,
                                             int32_t height, uint32_t format)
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

struct dxwl_buffer *dmabuf_failed_buffer(struct wl_client *client, struct wl_resource *resource,
                                                uint32_t id, int32_t width, int32_t height,
                                                uint32_t format)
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

void params_create(struct wl_client *client, struct wl_resource *resource, int32_t width,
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
    buffer = dmabuf_buffer_new(client, resource, params, 0, width, height, format);
    if (buffer == NULL) {
        zwp_linux_buffer_params_v1_send_failed(resource);
        return;
    }
    zwp_linux_buffer_params_v1_send_created(resource, buffer->resource);
}

void params_create_immed(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                int32_t width, int32_t height, uint32_t format, uint32_t flags)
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
    params_resource = wl_resource_create(client, &zwp_linux_buffer_params_v1_interface,
                                         wl_resource_get_version(resource), id);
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

void send_dmabuf_tranche(struct wl_resource *resource, struct wl_array *device_array,
                               const uint16_t *indices, size_t count, uint32_t flags)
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

void dmabuf_get_default_feedback(struct wl_client *client, struct wl_resource *resource,
                                        uint32_t id)
{
    struct wl_resource *feedback = wl_resource_create(client, &zwp_linux_dmabuf_feedback_v1_interface,
                                                      wl_resource_get_version(resource), id);

    if (feedback == NULL)
        return;
    wl_resource_set_implementation(feedback, &dmabuf_feedback_implementation, NULL, NULL);
    send_dmabuf_feedback(feedback);
}

void dmabuf_get_surface_feedback(struct wl_client *client, struct wl_resource *resource,
                                        uint32_t id, struct wl_resource *surface_resource)
{
    struct wl_resource *feedback;

    UNUSED(surface_resource);
    feedback = wl_resource_create(client, &zwp_linux_dmabuf_feedback_v1_interface,
                                  wl_resource_get_version(resource), id);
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

/* --- dmabuf configuration commands ---------------------------------------- */

uint32_t dmabuf_planes_for(uint32_t format)
{
    if (format == DXWL_DRM_FORMAT_NV12 || format == DXWL_DRM_FORMAT_P010)
        return 2;
    return 1;
}

int dmabuf_add_format_entry(uint32_t format)
{
    uint32_t index;

    for (index = 0; index < host.dmabuf_format_count; index++)
        if (host.dmabuf_formats[index] == format)
            return DXWL_OK;
    if (host.dmabuf_format_count >= DXWL_DMABUF_FORMATS)
        return DXWL_ERR;
    host.dmabuf_formats[host.dmabuf_format_count] = format;
    host.dmabuf_format_planes[host.dmabuf_format_count] = dmabuf_planes_for(format);
    host.dmabuf_format_count++;
    return DXWL_OK;
}

int dmabuf_add_modifier_entry(uint64_t modifier)
{
    uint32_t index;

    for (index = 0; index < host.dmabuf_modifier_count; index++)
        if (host.dmabuf_modifiers[index] == modifier)
            return DXWL_OK;
    if (host.dmabuf_modifier_count >= DXWL_DMABUF_MODIFIERS)
        return DXWL_ERR;
    host.dmabuf_modifiers[host.dmabuf_modifier_count++] = modifier;
    return DXWL_OK;
}

int dxwl_dmabuf_device(int32_t device_major, int32_t device_minor)
{
    if (device_major < 0 || device_minor < 0)
        return DXWL_OK;
    host.dmabuf_device = (uint64_t)makedev((unsigned int)device_major, (unsigned int)device_minor);
    return DXWL_OK;
}

int dxwl_dmabuf_reset(void)
{
    dmabuf_reset_formats();
    host.dmabuf_device = 0;
    return DXWL_OK;
}

int dxwl_dmabuf_format(uint32_t format, uint32_t modifier_hi, uint32_t modifier_lo)
{
    uint64_t modifier = ((uint64_t)modifier_hi << 32) | modifier_lo;
    int result = dmabuf_add_format_entry(format);

    if (result != DXWL_OK)
        return result;
    return dmabuf_add_modifier_entry(modifier);
}

uint64_t parse_u64_token(const char *text, int *ok)
{
    char *end = NULL;
    unsigned long long value;

    *ok = 0;
    if (text == NULL || text[0] == '\0')
        return 0;
    value = strtoull(text, &end, 0);
    if (end == text || *end != '\0')
        return 0;
    *ok = 1;
    return (uint64_t)value;
}

int dxwl_dmabuf_config(const char *spec, int32_t device_major, int32_t device_minor)
{
    const char *cursor = spec;

    if (device_major >= 0 && device_minor >= 0)
        (void)dxwl_dmabuf_device(device_major, device_minor);
    if (cursor == NULL)
        return DXWL_OK;
    while (*cursor != '\0') {
        const char *line_end = strchr(cursor, '\n');
        char line[DXWL_TEXT];
        size_t length = line_end == NULL ? strlen(cursor) : (size_t)(line_end - cursor);
        char *token;
        char *save = NULL;
        int ok = 0;
        uint64_t format;

        if (length >= sizeof(line))
            length = sizeof(line) - 1;
        memcpy(line, cursor, length);
        line[length] = '\0';
        cursor = line_end == NULL ? cursor + strlen(cursor) : line_end + 1;
        token = strtok_r(line, " \t\r", &save);
        if (token == NULL || token[0] == '#')
            continue;
        format = parse_u64_token(token, &ok);
        if (!ok || format > 0xffffffffULL)
            continue;
        if (dmabuf_add_format_entry((uint32_t)format) != DXWL_OK)
            continue;
        token = strtok_r(NULL, " \t\r", &save);
        if (token == NULL)
            continue;
        {
            char *second = strtok_r(NULL, " \t\r", &save);
            int ok_hi = 0;
            uint64_t modifier;

            if (second != NULL) {
                uint64_t hi = parse_u64_token(token, &ok);
                uint64_t lo = parse_u64_token(second, &ok_hi);

                if (!ok || !ok_hi)
                    continue;
                modifier = ((hi & 0xffffffffULL) << 32) | (lo & 0xffffffffULL);
            } else {
                modifier = parse_u64_token(token, &ok);
                if (!ok)
                    continue;
            }
            (void)dmabuf_add_modifier_entry(modifier);
        }
    }
    return DXWL_OK;
}

