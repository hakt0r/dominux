#define _GNU_SOURCE

#include "audio_internal.h"

#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

int dxa_ring_open(dxa_ring *ring, uint32_t frame_bytes, uint32_t frames)
{
    if (ring == NULL || frame_bytes == 0 || frames == 0) return DXA_ERR;
    memset(ring, 0, sizeof(*ring));
    ring->fd = -1;
    size_t size = (size_t)frame_bytes * (size_t)frames;
    int fd = memfd_create("dominux-audio-ring", MFD_CLOEXEC);
    if (fd < 0) return DXA_ERR;
    if (ftruncate(fd, (off_t)size) != 0) {
        close(fd);
        return DXA_ERR;
    }
    void *map = mmap(NULL, size, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
    if (map == MAP_FAILED) {
        close(fd);
        return DXA_ERR;
    }
    ring->fd = fd;
    ring->map = map;
    ring->size = size;
    ring->frame_bytes = frame_bytes;
    ring->frames = frames;
    atomic_init(&ring->read_pos, 0);
    atomic_init(&ring->write_pos, 0);
    return DXA_OK;
}

int dxa_ring_attach(dxa_ring *ring, uint32_t frame_bytes, int fd, long long size)
{
    if (ring == NULL || frame_bytes == 0 || fd < 0 || size <= 0) return DXA_ERR;
    if ((unsigned long long)size > (unsigned long long)SIZE_MAX) return DXA_ERR;
    size_t bytes = (size_t)size;
    if ((long long)bytes != size) return DXA_ERR;
    size_t count = bytes / (size_t)frame_bytes;
    if (count == 0 || count > (size_t)UINT32_MAX) return DXA_ERR;

    int dupfd = fcntl(fd, F_DUPFD_CLOEXEC, 0);
    if (dupfd < 0) {
        dupfd = dup(fd);
        if (dupfd < 0) return DXA_ERR;
        if (fcntl(dupfd, F_SETFD, FD_CLOEXEC) != 0) {
            close(dupfd);
            return DXA_ERR;
        }
    }
    void *map = mmap(NULL, bytes, PROT_READ | PROT_WRITE, MAP_SHARED, dupfd, 0);
    if (map == MAP_FAILED) {
        close(dupfd);
        return DXA_ERR;
    }
    memset(ring, 0, sizeof(*ring));
    ring->fd = dupfd;
    ring->map = map;
    ring->size = bytes;
    ring->frame_bytes = frame_bytes;
    ring->frames = (uint32_t)count;
    atomic_init(&ring->read_pos, 0);
    atomic_init(&ring->write_pos, 0);
    return DXA_OK;
}

void dxa_ring_close(dxa_ring *ring)
{
    if (ring == NULL) return;
    if (ring->map != NULL) {
        munmap(ring->map, ring->size);
        ring->map = NULL;
    }
    if (ring->fd >= 0) {
        close(ring->fd);
        ring->fd = -1;
    }
    ring->size = 0;
    ring->frame_bytes = 0;
    ring->frames = 0;
    atomic_store_explicit(&ring->read_pos, 0, memory_order_relaxed);
    atomic_store_explicit(&ring->write_pos, 0, memory_order_relaxed);
}

void dxa_ring_flush(dxa_ring *ring)
{
    if (ring == NULL || ring->frames == 0) return;
    uint64_t write = atomic_load_explicit(&ring->write_pos, memory_order_acquire);
    atomic_store_explicit(&ring->read_pos, write, memory_order_release);
}

uint32_t dxa_ring_readable(const dxa_ring *ring)
{
    if (ring == NULL || ring->frames == 0) return 0;
    uint64_t write = atomic_load_explicit(&ring->write_pos, memory_order_acquire);
    uint64_t read = atomic_load_explicit(&ring->read_pos, memory_order_acquire);
    uint64_t used = write - read;
    if (used > ring->frames) used = ring->frames;
    return (uint32_t)used;
}

uint32_t dxa_ring_writable(const dxa_ring *ring)
{
    if (ring == NULL || ring->frames == 0) return 0;
    return ring->frames - dxa_ring_readable(ring);
}

int dxa_ring_push(dxa_ring *ring, const void *data, uint32_t frames)
{
    if (ring == NULL || data == NULL || frames == 0 || ring->map == NULL || ring->frames == 0) {
        return DXA_ERR;
    }
    uint32_t available = dxa_ring_writable(ring);
    if (available == 0) return 0;
    uint32_t count = frames < available ? frames : available;
    uint64_t write = atomic_load_explicit(&ring->write_pos, memory_order_relaxed);
    size_t offset = (size_t)(write % ring->frames);
    const uint8_t *src = data;
    uint32_t done = 0;
    while (done < count) {
        uint32_t chunk = ring->frames - (uint32_t)offset;
        if (chunk > count - done) chunk = count - done;
        memcpy(ring->map + offset * ring->frame_bytes,
               src + (size_t)done * ring->frame_bytes,
               (size_t)chunk * ring->frame_bytes);
        done += chunk;
        offset = 0;
    }
    atomic_store_explicit(&ring->write_pos, write + count, memory_order_release);
    return (int)count;
}

int dxa_ring_push_zeros(dxa_ring *ring, uint32_t frames)
{
    if (ring == NULL || frames == 0 || ring->map == NULL || ring->frames == 0) return DXA_ERR;
    uint32_t available = dxa_ring_writable(ring);
    if (available == 0) return 0;
    uint32_t count = frames < available ? frames : available;
    uint64_t write = atomic_load_explicit(&ring->write_pos, memory_order_relaxed);
    size_t offset = (size_t)(write % ring->frames);
    uint32_t done = 0;
    while (done < count) {
        uint32_t chunk = ring->frames - (uint32_t)offset;
        if (chunk > count - done) chunk = count - done;
        memset(ring->map + offset * ring->frame_bytes, 0,
               (size_t)chunk * ring->frame_bytes);
        done += chunk;
        offset = 0;
    }
    atomic_store_explicit(&ring->write_pos, write + count, memory_order_release);
    return (int)count;
}

int dxa_ring_pull(dxa_ring *ring, void *data, uint32_t frames)
{
    if (ring == NULL || data == NULL || frames == 0 || ring->map == NULL || ring->frames == 0) {
        return DXA_ERR;
    }
    uint32_t available = dxa_ring_readable(ring);
    if (available == 0) return 0;
    uint32_t count = frames < available ? frames : available;
    uint64_t read = atomic_load_explicit(&ring->read_pos, memory_order_relaxed);
    size_t offset = (size_t)(read % ring->frames);
    uint8_t *dst = data;
    uint32_t done = 0;
    while (done < count) {
        uint32_t chunk = ring->frames - (uint32_t)offset;
        if (chunk > count - done) chunk = count - done;
        memcpy(dst + (size_t)done * ring->frame_bytes,
               ring->map + offset * ring->frame_bytes,
               (size_t)chunk * ring->frame_bytes);
        done += chunk;
        offset = 0;
    }
    atomic_store_explicit(&ring->read_pos, read + count, memory_order_release);
    return (int)count;
}
