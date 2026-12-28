#include "internal.h"

/* --- linux-drm-syncobj-v1 ------------------------------------------------- */

struct dxwl_drm_syncobj_handle {
    uint32_t handle;
    uint32_t type;
    int32_t fd;
    uint32_t flags;
    uint32_t pad;
};

struct dxwl_drm_syncobj_timeline_array {
    uint64_t handles;
    uint64_t points;
    uint32_t count_handles;
    uint32_t flags;
};

struct dxwl_drm_syncobj_destroy {
    uint32_t handle;
    uint32_t pad;
};

void signal_syncobj_point(int timeline_fd, uint64_t point)
{
    struct dxwl_drm_syncobj_handle handle;
    struct dxwl_drm_syncobj_timeline_array array;
    struct dxwl_drm_syncobj_destroy destroy;
    uint64_t handles;
    uint64_t points;
    int device_fd = host.syncobj_device_fd;

    if (timeline_fd < 0 || device_fd < 0)
        return;
    memset(&handle, 0, sizeof(handle));
    handle.fd = timeline_fd;
    handle.flags = 2u;
    if (ioctl(device_fd, _IOWR(0x64, 0xC2, struct dxwl_drm_syncobj_handle), &handle) != 0 ||
        handle.handle == 0)
        return;
    handles = handle.handle;
    points = point;
    memset(&array, 0, sizeof(array));
    array.handles = (uint64_t)(uintptr_t)&handles;
    array.points = (uint64_t)(uintptr_t)&points;
    array.count_handles = 1;
    (void)ioctl(device_fd, _IOWR(0x64, 0xCD, struct dxwl_drm_syncobj_timeline_array), &array);
    destroy.handle = handle.handle;
    destroy.pad = 0;
    (void)ioctl(device_fd, _IOWR(0x64, 0xC0, struct dxwl_drm_syncobj_destroy), &destroy);
}

struct dxwl_syncobj_manager_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*get_surface)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                        struct wl_resource *surface);
    void (*import_timeline)(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                            int32_t fd);
};

struct dxwl_syncobj_timeline_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
};

struct dxwl_syncobj_surface_impl {
    void (*destroy)(struct wl_client *client, struct wl_resource *resource);
    void (*set_acquire_point)(struct wl_client *client, struct wl_resource *resource,
                              struct wl_resource *timeline, uint32_t point_hi, uint32_t point_lo);
    void (*set_release_point)(struct wl_client *client, struct wl_resource *resource,
                              struct wl_resource *timeline, uint32_t point_hi, uint32_t point_lo);
};


void syncobj_timeline_destroyed(struct wl_resource *resource)
{
    struct dxwl_syncobj_timeline *entry = wl_resource_get_user_data(resource);
    struct dxwl_syncobj_timeline **link = &host.syncobj_timelines;

    if (entry == NULL)
        return;
    while (*link != NULL && *link != entry)
        link = &(*link)->next;
    if (*link != NULL)
        *link = entry->next;
    if (entry->fd >= 0)
        close(entry->fd);
    free(entry);
}

void syncobj_timeline_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

static const struct dxwl_syncobj_timeline_impl syncobj_timeline_implementation = {
    .destroy = syncobj_timeline_destroy,
};

void syncobj_surface_close_pending(struct dxwl_syncobj_surface *entry)
{
    if (entry->pending_acquire_fd >= 0)
        close(entry->pending_acquire_fd);
    if (entry->pending_release_fd >= 0)
        close(entry->pending_release_fd);
    entry->pending_acquire_fd = -1;
    entry->pending_release_fd = -1;
    entry->pending_acquire_set = 0;
    entry->pending_release_set = 0;
}

void syncobj_surface_resource_destroyed(struct wl_resource *resource)
{
    struct dxwl_syncobj_surface *entry = wl_resource_get_user_data(resource);
    struct dxwl_syncobj_surface **link = &host.syncobj_surfaces;

    if (entry == NULL)
        return;
    while (*link != NULL && *link != entry)
        link = &(*link)->next;
    if (*link != NULL)
        *link = entry->next;
    syncobj_surface_close_pending(entry);
    free(entry);
}

void syncobj_surface_destroyed(int32_t surface_id)
{
    struct dxwl_syncobj_surface *entry;

    for (entry = host.syncobj_surfaces; entry != NULL; entry = entry->next) {
        if (entry->surface != surface_id)
            continue;
        entry->surface = -1;
        syncobj_surface_close_pending(entry);
    }
}

void syncobj_surface_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void syncobj_surface_set_acquire(struct wl_client *client, struct wl_resource *resource,
                                        struct wl_resource *timeline_resource, uint32_t point_hi,
                                        uint32_t point_lo)
{
    struct dxwl_syncobj_surface *entry = wl_resource_get_user_data(resource);
    struct dxwl_syncobj_timeline *timeline = timeline_resource == NULL ? NULL :
                                            wl_resource_get_user_data(timeline_resource);
    int fd;

    UNUSED(client);
    if (entry == NULL || entry->surface < 0) {
        post_error(resource, 1, "no surface");
        return;
    }
    if (timeline == NULL || timeline->client != wl_resource_get_client(resource) || timeline->fd < 0) {
        post_error(resource, 1, "invalid timeline");
        return;
    }
    fd = fcntl(timeline->fd, F_DUPFD_CLOEXEC, 0);
    if (fd < 0)
        return;
    if (entry->pending_acquire_fd >= 0)
        close(entry->pending_acquire_fd);
    entry->pending_acquire_fd = fd;
    entry->pending_acquire_timeline = timeline->id;
    entry->pending_acquire_point = ((uint64_t)point_hi << 32) | point_lo;
    entry->pending_acquire_set = 1;
}

void syncobj_surface_set_release(struct wl_client *client, struct wl_resource *resource,
                                        struct wl_resource *timeline_resource, uint32_t point_hi,
                                        uint32_t point_lo)
{
    struct dxwl_syncobj_surface *entry = wl_resource_get_user_data(resource);
    struct dxwl_syncobj_timeline *timeline = timeline_resource == NULL ? NULL :
                                            wl_resource_get_user_data(timeline_resource);
    int fd;

    UNUSED(client);
    if (entry == NULL || entry->surface < 0) {
        post_error(resource, 1, "no surface");
        return;
    }
    if (timeline == NULL || timeline->client != wl_resource_get_client(resource) || timeline->fd < 0) {
        post_error(resource, 1, "invalid timeline");
        return;
    }
    fd = fcntl(timeline->fd, F_DUPFD_CLOEXEC, 0);
    if (fd < 0)
        return;
    if (entry->pending_release_fd >= 0)
        close(entry->pending_release_fd);
    entry->pending_release_fd = fd;
    entry->pending_release_timeline = timeline->id;
    entry->pending_release_point = ((uint64_t)point_hi << 32) | point_lo;
    entry->pending_release_set = 1;
}

static const struct dxwl_syncobj_surface_impl syncobj_surface_implementation = {
    .destroy = syncobj_surface_destroy,
    .set_acquire_point = syncobj_surface_set_acquire,
    .set_release_point = syncobj_surface_set_release,
};

void syncobj_manager_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void syncobj_manager_get_surface(struct wl_client *client, struct wl_resource *resource,
                                        uint32_t id, struct wl_resource *surface_resource)
{
    struct dxwl_surface *surface = surface_resource == NULL ? NULL :
                                  wl_resource_get_user_data(surface_resource);
    struct dxwl_syncobj_surface *entry;

    if (surface == NULL || wl_resource_get_client(surface_resource) != client) {
        post_error(resource, 0, "invalid surface");
        return;
    }
    for (entry = host.syncobj_surfaces; entry != NULL; entry = entry->next) {
        if (entry->surface == surface->id) {
            post_error(resource, 0, "surface already has a syncobj object");
            return;
        }
    }
    entry = calloc(1, sizeof(*entry));
    if (entry == NULL)
        return;
    entry->id = host.next_syncobj_surface++;
    entry->client = client;
    entry->surface = surface->id;
    entry->pending_acquire_fd = -1;
    entry->pending_release_fd = -1;
    entry->resource = wl_resource_create(client, &dxwl_linux_drm_syncobj_surface_v1_interface, 1, id);
    if (entry->resource == NULL) {
        free(entry);
        return;
    }
    wl_resource_set_implementation(entry->resource, &syncobj_surface_implementation, entry,
                                   syncobj_surface_resource_destroyed);
    entry->next = host.syncobj_surfaces;
    host.syncobj_surfaces = entry;
}

void syncobj_manager_import(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                                   int32_t fd)
{
    struct dxwl_syncobj_timeline *entry;

    if (fd < 0) {
        post_error(resource, 1, "invalid timeline fd");
        return;
    }
    entry = calloc(1, sizeof(*entry));
    if (entry == NULL) {
        close(fd);
        return;
    }
    entry->id = host.next_syncobj_timeline++;
    entry->client = client;
    entry->fd = fd;
    entry->resource = wl_resource_create(client, &dxwl_linux_drm_syncobj_timeline_v1_interface, 1, id);
    if (entry->resource == NULL) {
        close(fd);
        free(entry);
        return;
    }
    wl_resource_set_implementation(entry->resource, &syncobj_timeline_implementation, entry,
                                   syncobj_timeline_destroyed);
    entry->next = host.syncobj_timelines;
    host.syncobj_timelines = entry;
}

static const struct dxwl_syncobj_manager_impl syncobj_manager_implementation = {
    .destroy = syncobj_manager_destroy,
    .get_surface = syncobj_manager_get_surface,
    .import_timeline = syncobj_manager_import,
};

void bind_syncobj_manager(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    struct wl_resource *resource;

    UNUSED(data);
    if (version > 1)
        version = 1;
    resource = wl_resource_create(client, &dxwl_linux_drm_syncobj_manager_v1_interface, (int)version, id);
    if (resource != NULL)
        wl_resource_set_implementation(resource, &syncobj_manager_implementation, NULL, NULL);
}

int syncobj_validate_commit(struct dxwl_surface *surface)
{
    struct dxwl_syncobj_surface *entry = NULL;
    struct dxwl_buffer *buffer = NULL;
    int buffer_attached;
    int points_set;
    dxwl_event event;

    for (entry = host.syncobj_surfaces; entry != NULL; entry = entry->next)
        if (entry->surface == surface->id)
            break;
    if (entry == NULL)
        return DXWL_OK;
    buffer_attached = surface->pending_buffer >= 0;
    points_set = entry->pending_acquire_set || entry->pending_release_set;
    if (!buffer_attached) {
        if (points_set) {
            post_error(entry->resource, 3, "no buffer attached");
            return DXWL_ERR;
        }
        return DXWL_OK;
    }
    buffer = find_buffer(surface->pending_buffer);
    if (buffer == NULL || buffer->failed || buffer->pool != NULL || buffer->plane_count == 0) {
        post_error(entry->resource, 2, "unsupported buffer");
        return DXWL_ERR;
    }
    if (!entry->pending_acquire_set) {
        post_error(entry->resource, 4, "no acquire point");
        return DXWL_ERR;
    }
    if (!entry->pending_release_set) {
        post_error(entry->resource, 5, "no release point");
        return DXWL_ERR;
    }
    if (entry->pending_acquire_timeline == entry->pending_release_timeline &&
        entry->pending_acquire_point >= entry->pending_release_point) {
        post_error(entry->resource, 6, "conflicting points");
        return DXWL_ERR;
    }
    if (buffer->sync_release_fd >= 0)
        close(buffer->sync_release_fd);
    buffer->sync_release_fd = entry->pending_release_fd;
    buffer->sync_release_point = entry->pending_release_point;
    entry->pending_release_fd = -1;
    memset(&event, 0, sizeof(event));
    event.type = DXWL_EV_SYNC_ACQUIRE;
    event.a = surface->id;
    event.b = buffer->id;
    event.c = entry->pending_acquire_timeline;
    event.d = (int32_t)(uint32_t)entry->pending_acquire_point;
    event.width = (uint32_t)(entry->pending_acquire_point >> 32);
    event.fd = -1;
    emit_record(&event);
    memset(&event, 0, sizeof(event));
    event.type = DXWL_EV_SYNC_RELEASE;
    event.a = surface->id;
    event.b = buffer->id;
    event.c = entry->pending_release_timeline;
    event.d = (int32_t)(uint32_t)entry->pending_release_point;
    event.width = (uint32_t)(entry->pending_release_point >> 32);
    event.fd = -1;
    emit_record(&event);
    if (entry->pending_acquire_fd >= 0)
        close(entry->pending_acquire_fd);
    entry->pending_acquire_fd = -1;
    entry->pending_acquire_set = 0;
    entry->pending_release_set = 0;
    return DXWL_OK;
}

int dxwl_syncobj_device(int32_t fd)
{
    int copy = -1;

    if (fd >= 0) {
        copy = fcntl(fd, F_DUPFD_CLOEXEC, 0);
        if (copy < 0)
            return DXWL_ERR;
    }
    if (host.syncobj_device_fd >= 0)
        close(host.syncobj_device_fd);
    host.syncobj_device_fd = copy;
    return DXWL_OK;
}

