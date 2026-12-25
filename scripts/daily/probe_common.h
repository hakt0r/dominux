/* probe_common — wire helpers shared by the daily-driver C probes.
 *
 * These are the same little-endian request helpers presentprobe.c uses: Xlib
 * opens the display and creates drawables, then extension requests and event
 * replies are read/written on the same connection so the probes stay free of
 * libXpresent/libXfixes dependencies.
 */

#ifndef DOMINUX_PROBE_COMMON_H
#define DOMINUX_PROBE_COMMON_H

#ifndef _POSIX_C_SOURCE
#define _POSIX_C_SOURCE 200809L
#endif

#include <errno.h>
#include <poll.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

#define PROBE_REQUEST_BUF 512
#define PROBE_MAX_PACKET (1024 * 1024)

typedef struct {
    uint8_t b[PROBE_REQUEST_BUF];
    size_t n;
} probe_request;

static inline uint64_t probe_now_us(void)
{
    struct timespec ts;
    clock_gettime(CLOCK_MONOTONIC, &ts);
    return (uint64_t)ts.tv_sec * 1000000u + (uint64_t)ts.tv_nsec / 1000u;
}

static inline uint64_t probe_now_ms(void)
{
    return probe_now_us() / 1000u;
}

static inline void probe_sleep_us(uint64_t us)
{
    struct timespec ts;
    ts.tv_sec = (time_t)(us / 1000000u);
    ts.tv_nsec = (long)(us % 1000000u) * 1000L;
    nanosleep(&ts, NULL);
}

static inline uint16_t probe_rd16(const uint8_t *p)
{
    return (uint16_t)(p[0] | (p[1] << 8));
}

static inline uint32_t probe_rd32(const uint8_t *p)
{
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static inline int16_t probe_rdi16(const uint8_t *p)
{
    return (int16_t)probe_rd16(p);
}

static inline uint64_t probe_rd64(const uint8_t *p)
{
    return (uint64_t)probe_rd32(p) | ((uint64_t)probe_rd32(p + 4) << 32);
}

static inline void probe_put16(probe_request *q, uint16_t v)
{
    q->b[q->n++] = (uint8_t)(v & 0xff);
    q->b[q->n++] = (uint8_t)(v >> 8);
}

static inline void probe_put32(probe_request *q, uint32_t v)
{
    q->b[q->n++] = (uint8_t)(v & 0xff);
    q->b[q->n++] = (uint8_t)((v >> 8) & 0xff);
    q->b[q->n++] = (uint8_t)((v >> 16) & 0xff);
    q->b[q->n++] = (uint8_t)((v >> 24) & 0xff);
}

static inline void probe_put64(probe_request *q, uint64_t v)
{
    probe_put32(q, (uint32_t)v);
    probe_put32(q, (uint32_t)(v >> 32));
}

static inline void probe_req_begin(probe_request *q, int major, int minor)
{
    memset(q, 0, sizeof(*q));
    q->b[0] = (uint8_t)major;
    q->b[1] = (uint8_t)minor;
    q->n = 4;
}

static inline void probe_req_done(probe_request *q)
{
    uint16_t words = (uint16_t)(q->n / 4);
    q->b[2] = (uint8_t)(words & 0xff);
    q->b[3] = (uint8_t)(words >> 8);
}

static inline int probe_write_all(int fd, const void *data, size_t len)
{
    const uint8_t *p = data;
    size_t sent = 0;
    while (sent < len) {
        ssize_t n = write(fd, p + sent, len - sent);
        if (n < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        sent += (size_t)n;
    }
    return 0;
}

static inline int probe_send_request(int fd, probe_request *q)
{
    probe_req_done(q);
    return probe_write_all(fd, q->b, q->n);
}

static inline int probe_send_with_fd(int fd, probe_request *q, int pass_fd)
{
    probe_req_done(q);
    struct msghdr msg;
    struct iovec iov;
    char control[CMSG_SPACE(sizeof(int))];
    memset(&msg, 0, sizeof(msg));
    memset(control, 0, sizeof(control));
    iov.iov_base = q->b;
    iov.iov_len = q->n;
    msg.msg_iov = &iov;
    msg.msg_iovlen = 1;
    msg.msg_control = control;
    msg.msg_controllen = sizeof(control);
    struct cmsghdr *hdr = CMSG_FIRSTHDR(&msg);
    hdr->cmsg_level = SOL_SOCKET;
    hdr->cmsg_type = SCM_RIGHTS;
    hdr->cmsg_len = CMSG_LEN(sizeof(int));
    memcpy(CMSG_DATA(hdr), &pass_fd, sizeof(pass_fd));
    for (;;) {
        ssize_t n = sendmsg(fd, &msg, 0);
        if (n >= 0) return n == (ssize_t)q->n ? 0 : -1;
        if (errno != EINTR) return -1;
    }
}

static inline int probe_read_exact(int fd, void *data, size_t len)
{
    uint8_t *p = data;
    size_t got = 0;
    while (got < len) {
        ssize_t n = read(fd, p + got, len - got);
        if (n < 0) {
            if (errno == EINTR) continue;
            return -1;
        }
        if (n == 0) return -1;
        got += (size_t)n;
    }
    return 0;
}

/* Returns a malloc'd packet, or NULL on timeout/close. Non-generic extension
 * events are 32 bytes; only replies and GenericEvents carry a length word. */
static inline uint8_t *probe_read_packet(int fd, int timeout_ms, size_t *length)
{
    struct pollfd pfd;
    pfd.fd = fd;
    pfd.events = POLLIN;
    pfd.revents = 0;
    int ready = poll(&pfd, 1, timeout_ms);
    if (ready <= 0) return NULL;
    uint8_t head[32];
    if (probe_read_exact(fd, head, sizeof(head)) != 0) return NULL;
    uint8_t type = head[0];
    uint32_t extra = 0;
    if (type == 1 || type == 35) extra = probe_rd32(head + 4);
    if (extra > (PROBE_MAX_PACKET - 32) / 4) return NULL;
    size_t total = 32 + (size_t)extra * 4;
    uint8_t *packet = malloc(total);
    if (packet == NULL) return NULL;
    memcpy(packet, head, sizeof(head));
    if (extra > 0 && probe_read_exact(fd, packet + 32, total - 32) != 0) {
        free(packet);
        return NULL;
    }
    *length = total;
    return packet;
}

#endif
