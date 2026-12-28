#include "internal.h"
int copy_shm_rect(struct dxwl_buffer *buffer, int32_t x, int32_t y, int32_t width, int32_t height, uint8_t *dst,
                  int32_t dst_stride)
{
    int swap_red_blue;
    int32_t row;
    if (buffer == NULL || dst == NULL)
        return -1;
    if (buffer->pool == NULL || buffer->pool->data == NULL)
        return 1;
    if (x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > (int32_t)buffer->width ||
        y + height > (int32_t)buffer->height)
        return -1;
    if (dst_stride < width * 4)
        return -1;
    swap_red_blue = buffer->format == WL_SHM_FORMAT_ABGR8888 || buffer->format == WL_SHM_FORMAT_XBGR8888;
    for (row = 0; row < height; row++) {
        size_t source = buffer->offset + (size_t)(y + row) * buffer->stride + (size_t)x * 4u;
        const uint8_t *in;
        uint8_t *out;
        int32_t column;
        if (source + (size_t)width * 4u > buffer->pool->size)
            return -1;
        in = (const uint8_t *)buffer->pool->data + source;
        out = dst + (size_t)row * (size_t)dst_stride;
        if (!swap_red_blue) {
            memcpy(out, in, (size_t)width * 4u);
            continue;
        }
        for (column = 0; column < width; column++) {
            uint8_t r = in[column * 4];
            uint8_t g = in[column * 4 + 1];
            uint8_t b = in[column * 4 + 2];
            uint8_t a = in[column * 4 + 3];
            out[column * 4] = b;
            out[column * 4 + 1] = g;
            out[column * 4 + 2] = r;
            out[column * 4 + 3] = a;
        }
    }
    return DXWL_OK;
}
int dxwl_buffer_copy(int32_t buffer_id, uint8_t *dst, int32_t dst_stride)
{
    struct dxwl_buffer *buffer = find_buffer(buffer_id);
    if (buffer == NULL || dst == NULL)
        return -1;
    if (buffer->pool == NULL || buffer->pool->data == NULL)
        return 1;
    return copy_shm_rect(buffer, 0, 0, (int32_t)buffer->width, (int32_t)buffer->height, dst, dst_stride);
}
int dxwl_buffer_copy_rect(int32_t buffer_id, int32_t x, int32_t y, int32_t width, int32_t height, uint8_t *dst,
                          int32_t dst_stride)
{
    struct dxwl_buffer *buffer = find_buffer(buffer_id);
    if (buffer == NULL || dst == NULL)
        return -1;
    if (buffer->pool == NULL || buffer->pool->data == NULL)
        return 1;
    return copy_shm_rect(buffer, x, y, width, height, dst, dst_stride);
}
int dxwl_buffer_fd(int32_t buffer_id, int32_t *width, int32_t *height, int32_t *stride, uint32_t *format, int32_t *fd)
{
    struct dxwl_buffer *buffer = find_buffer(buffer_id);
    int copy = -1;
    if (width != NULL)
        *width = 0;
    if (height != NULL)
        *height = 0;
    if (stride != NULL)
        *stride = 0;
    if (format != NULL)
        *format = 0;
    if (fd != NULL)
        *fd = -1;
    if (buffer == NULL || buffer->plane_count <= 0 || buffer->planes[0].fd < 0)
        return DXWL_ERR;
    if (fd != NULL) {
        copy = dup(buffer->planes[0].fd);
        if (copy < 0)
            return DXWL_ERR;
    }
    if (width != NULL)
        *width = (int32_t)buffer->width;
    if (height != NULL)
        *height = (int32_t)buffer->height;
    if (stride != NULL)
        *stride = (int32_t)buffer->planes[0].stride;
    if (format != NULL)
        *format = buffer->format;
    if (fd != NULL)
        *fd = copy;
    return DXWL_OK;
}
int dxwl_buffer_plane_count(int32_t buffer_id)
{
    struct dxwl_buffer *buffer = find_buffer(buffer_id);
    if (buffer == NULL)
        return DXWL_ERR;
    return buffer->plane_count;
}
void write_u32_le(uint8_t *dst, int32_t offset, uint32_t value)
{
    dst[offset] = (uint8_t)(value & 0xffu);
    dst[offset + 1] = (uint8_t)((value >> 8) & 0xffu);
    dst[offset + 2] = (uint8_t)((value >> 16) & 0xffu);
    dst[offset + 3] = (uint8_t)((value >> 24) & 0xffu);
}
int dxwl_buffer_plane_info(int32_t buffer_id, int32_t plane, uint8_t *dst, int32_t size)
{
    struct dxwl_buffer *buffer = find_buffer(buffer_id);
    int copy;
    if (buffer == NULL || dst == NULL || size < 28 || plane < 0 || plane >= buffer->plane_count)
        return DXWL_ERR;
    copy = dup(buffer->planes[plane].fd);
    if (copy < 0)
        return DXWL_ERR;
    write_u32_le(dst, 0, buffer->width);
    write_u32_le(dst, 4, buffer->height);
    write_u32_le(dst, 8, buffer->planes[plane].stride);
    write_u32_le(dst, 12, buffer->format);
    write_u32_le(dst, 16, (uint32_t)copy);
    write_u32_le(dst, 20, (uint32_t)(buffer->planes[plane].modifier >> 32));
    write_u32_le(dst, 24, (uint32_t)buffer->planes[plane].modifier);
    return DXWL_OK;
}
int write_buffer_rect(struct dxwl_buffer *buffer, const uint8_t *data, int32_t width, int32_t height,
                      int32_t src_stride)
{
    int fd = -1;
    size_t base = 0;
    uint32_t dst_stride = 0;
    size_t row_bytes;
    int32_t row;
    if (buffer == NULL || data == NULL || width <= 0 || height <= 0)
        return DXWL_ERR;
    row_bytes = (size_t)width * 4u;
    if ((size_t)src_stride < row_bytes)
        return DXWL_ERR;
    if (buffer->pool != NULL) {
        fd = buffer->pool->fd;
        base = buffer->offset;
        dst_stride = buffer->stride;
        if ((size_t)width > buffer->width || (size_t)height > buffer->height ||
            base + (size_t)(height - 1) * dst_stride + row_bytes > buffer->pool->size)
            return DXWL_ERR;
    }
    else if (buffer->plane_count > 0) {
        fd = buffer->planes[0].fd;
        base = buffer->planes[0].offset;
        dst_stride = buffer->planes[0].stride;
    }
    else {
        return DXWL_ERR;
    }
    if (fd < 0 || dst_stride < row_bytes)
        return DXWL_ERR;
    for (row = 0; row < height; row++) {
        const uint8_t *source = data + (size_t)row * (size_t)src_stride;
        size_t offset = base + (size_t)row * dst_stride;
        size_t written = 0;
        while (written < row_bytes) {
            ssize_t count = pwrite(fd, source + written, row_bytes - written, (off_t)(offset + written));
            if (count < 0) {
                if (errno == EINTR)
                    continue;
                return DXWL_ERR;
            }
            if (count == 0)
                return DXWL_ERR;
            written += (size_t)count;
        }
    }
    return DXWL_OK;
}
