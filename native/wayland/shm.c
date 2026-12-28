#include "internal.h"

/* --- wl_shm pool and buffers ---------------------------------------------- */

void pool_destroyed(struct wl_resource *resource)
{
    struct dxwl_pool *pool = wl_resource_get_user_data(resource);

    if (pool == NULL)
        return;
    pool->resource = NULL;
    drop_pool_reference(pool);
}

int shm_format_supported(uint32_t format)
{
    return format == WL_SHM_FORMAT_ARGB8888 || format == WL_SHM_FORMAT_XRGB8888 ||
           format == WL_SHM_FORMAT_ABGR8888 || format == WL_SHM_FORMAT_XBGR8888;
}

void pool_create_buffer(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                               int32_t offset, int32_t width, int32_t height, int32_t stride,
                               uint32_t format)
{
    struct dxwl_pool *pool = wl_resource_get_user_data(resource);
    struct dxwl_buffer *buffer;
    size_t row_bytes;

    if (pool == NULL)
        return;
    if (!shm_format_supported(format)) {
        post_error(resource, WL_SHM_ERROR_INVALID_FORMAT, "unsupported shm format");
        return;
    }
    if (width <= 0 || height <= 0 || offset < 0)
        goto invalid;
    row_bytes = (size_t)width * 4u;
    if ((uint32_t)stride < row_bytes)
        goto invalid;
    if ((size_t)offset > pool->size || (size_t)stride > (pool->size - (size_t)offset) ||
        (size_t)height > (pool->size - (size_t)offset) / (size_t)stride)
        goto invalid;
    buffer = calloc(1, sizeof(*buffer));
    if (buffer == NULL)
        return;
    buffer->id = host.next_buffer++;
    buffer->pool = pool;
    dmabuf_buffer_init_fds(buffer);
    buffer->references = 1;
    pool->references++;
    buffer->offset = (size_t)offset;
    buffer->width = (uint32_t)width;
    buffer->height = (uint32_t)height;
    buffer->stride = (uint32_t)stride;
    buffer->format = format;
    buffer->resource = wl_resource_create(client, &wl_buffer_interface,
                                          wl_resource_get_version(resource), id);
    if (buffer->resource == NULL) {
        drop_pool_reference(pool);
        free(buffer);
        return;
    }
    wl_resource_set_implementation(buffer->resource, &buffer_implementation, buffer,
                                   buffer_destroyed);
    buffer->next = host.buffers;
    host.buffers = buffer;
    return;

invalid:
    post_error(resource, WL_SHM_ERROR_INVALID_STRIDE, "bad shm buffer");
}

void pool_destroy(struct wl_client *client, struct wl_resource *resource)
{
    UNUSED(client);
    wl_resource_destroy(resource);
}

void pool_resize(struct wl_client *client, struct wl_resource *resource, int32_t size)
{
    struct dxwl_pool *pool = wl_resource_get_user_data(resource);
    struct stat info;
    void *data;

    UNUSED(client);
    if (pool == NULL)
        return;
    if (size <= 0 || (size_t)size < pool->size) {
        post_error(resource, WL_SHM_ERROR_INVALID_STRIDE, "invalid shm pool size");
        return;
    }
    if ((size_t)size == pool->size)
        return;
    if (fstat(pool->fd, &info) != 0 || (off_t)size > info.st_size) {
        post_error(resource, WL_SHM_ERROR_INVALID_FD, "shm pool file is too small");
        return;
    }
    data = mmap(NULL, (size_t)size, PROT_READ, MAP_SHARED, pool->fd, 0);
    if (data == MAP_FAILED) {
        post_error(resource, WL_SHM_ERROR_INVALID_FD, "shm pool resize failed");
        return;
    }
    if (pool->data != NULL)
        munmap(pool->data, pool->size);
    pool->data = data;
    pool->size = (size_t)size;
}

static const struct wl_shm_pool_interface pool_implementation = {
    .create_buffer = pool_create_buffer,
    .destroy = pool_destroy,
    .resize = pool_resize,
};

void shm_create_pool(struct wl_client *client, struct wl_resource *resource, uint32_t id,
                            int32_t fd, int32_t size)
{
    struct dxwl_pool *pool;
    struct stat info;
    void *data;

    if (size <= 0) {
        close(fd);
        post_error(resource, WL_SHM_ERROR_INVALID_STRIDE, "empty shm pool");
        return;
    }
    if (fstat(fd, &info) != 0 || (off_t)size > info.st_size) {
        close(fd);
        post_error(resource, WL_SHM_ERROR_INVALID_FD, "shm pool file is too small");
        return;
    }
    data = mmap(NULL, (size_t)size, PROT_READ, MAP_SHARED, fd, 0);
    if (data == MAP_FAILED) {
        close(fd);
        post_error(resource, WL_SHM_ERROR_INVALID_FD, "shm pool mmap failed");
        return;
    }
    pool = calloc(1, sizeof(*pool));
    if (pool == NULL) {
        close(fd);
        munmap(data, (size_t)size);
        return;
    }
    pool->data = data;
    pool->size = (size_t)size;
    pool->fd = fd;
    pool->references = 1;
    pool->resource = wl_resource_create(client, &wl_shm_pool_interface,
                                        wl_resource_get_version(resource), id);
    if (pool->resource == NULL) {
        close(fd);
        munmap(data, (size_t)size);
        free(pool);
        return;
    }
    wl_resource_set_implementation(pool->resource, &pool_implementation, pool, pool_destroyed);
    pool->next = host.pools;
    host.pools = pool;
}

static const struct wl_shm_interface shm_implementation = {
    .create_pool = shm_create_pool,
};

void bind_shm(struct wl_client *client, void *data, uint32_t version, uint32_t id)
{
    static const uint32_t formats[DXWL_FORMATS] = {
        WL_SHM_FORMAT_ARGB8888, WL_SHM_FORMAT_XRGB8888,
        WL_SHM_FORMAT_ABGR8888, WL_SHM_FORMAT_XBGR8888,
    };
    struct wl_resource *resource = wl_resource_create(client, &wl_shm_interface, (int)version, id);
    int index;

    UNUSED(data);
    if (resource == NULL)
        return;
    wl_resource_set_implementation(resource, &shm_implementation, NULL, NULL);
    for (index = 0; index < DXWL_FORMATS; index++)
        wl_shm_send_format(resource, formats[index]);
}

