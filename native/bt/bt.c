#define _GNU_SOURCE

#include "bt_internal.h"

#include <errno.h>
#include <stdarg.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>
#include <sys/epoll.h>
#include <unistd.h>

_Static_assert(sizeof(dxbt_event) == DXBT_EVENT_SIZE, "dxbt_event layout");
_Static_assert(offsetof(dxbt_event, kind) == 0, "dxbt_event.kind");
_Static_assert(offsetof(dxbt_event, fd) == 4, "dxbt_event.fd");
_Static_assert(offsetof(dxbt_event, token) == 8, "dxbt_event.token");
_Static_assert(offsetof(dxbt_event, error) == 12, "dxbt_event.error");
_Static_assert(offsetof(dxbt_event, len) == 16, "dxbt_event.len");
_Static_assert(offsetof(dxbt_event, reserved) == 20, "dxbt_event.reserved");
_Static_assert(offsetof(dxbt_event, data) == 24, "dxbt_event.data");

dxbt_state dxbt_global = {
    .started = 0,
    .epoll_fd = -1,
    .mgmt_fd = -1,
};

void dxbt_set_error(const char *fmt, ...)
{
    if (fmt == NULL) return;
    va_list args;
    va_start(args, fmt);
    vsnprintf(dxbt_global.error, sizeof(dxbt_global.error), fmt, args);
    va_end(args);
}

int dxbt_error_from_errno(const char *what, int err)
{
    const char *reason = strerror(err);
    dxbt_set_error("%s: %s", what == NULL ? "failed" : what, reason == NULL ? "error" : reason);
    switch (err) {
    case 0:
        return DXBT_OK;
    case EAGAIN:
#if defined(EWOULDBLOCK) && EWOULDBLOCK != EAGAIN
    case EWOULDBLOCK:
#endif
    case EINPROGRESS:
    case EALREADY:
        return DXBT_ERR_AGAIN;
    case EACCES:
    case EPERM:
        return DXBT_ERR_PERM;
    case EINVAL:
    case EFAULT:
    case ERANGE:
    case EBADF:
    case EISCONN:
        return DXBT_ERR_INVALID;
    case ENOSYS:
    case EOPNOTSUPP:
    case EPROTONOSUPPORT:
    case EAFNOSUPPORT:
        return DXBT_ERR_UNSUPPORTED;
    case ENODEV:
    case ENOENT:
    case ENXIO:
    case ENOTCONN:
        return DXBT_ERR_NO_DEVICE;
    default:
        return DXBT_ERR_IO;
    }
}

static void event_store(dxbt_event *slot, const dxbt_event *event)
{
    memset(slot, 0, sizeof(*slot));
    slot->kind = event->kind;
    slot->fd = event->fd;
    slot->token = event->token;
    slot->error = event->error;
    uint32_t len = event->len;
    if (len > DXBT_EVENT_DATA_MAX) len = DXBT_EVENT_DATA_MAX;
    slot->len = len;
    slot->reserved = 0;
    if (len > 0) memcpy(slot->data, event->data, len);
}

static int drop_oldest(void)
{
    dxbt_state *s = &dxbt_global;
    int was_overflow = s->events[s->event_head].kind == DXBT_EV_OVERFLOW;
    s->event_head = (s->event_head + 1) % DXBT_EVENT_RING;
    s->event_count--;
    s->event_dropped++;
    return was_overflow;
}

static void push_slot(const dxbt_event *event)
{
    dxbt_state *s = &dxbt_global;
    event_store(&s->events[s->event_tail], event);
    s->event_tail = (s->event_tail + 1) % DXBT_EVENT_RING;
    s->event_count++;
}

void dxbt_event_push(const dxbt_event *event)
{
    dxbt_state *s = &dxbt_global;
    if (event == NULL) return;
    if (s->event_count >= DXBT_EVENT_RING) {
        int was_overflow = drop_oldest();
        if (!was_overflow) {
            dxbt_event overflow;
            memset(&overflow, 0, sizeof(overflow));
            overflow.kind = DXBT_EV_OVERFLOW;
            overflow.fd = -1;
            overflow.error = (int32_t)s->event_dropped;
            push_slot(&overflow);
            if (s->event_count >= DXBT_EVENT_RING) (void)drop_oldest();
        }
    }
    push_slot(event);
    s->version++;
}

int dxbt_abi(void)
{
    return DXBT_ABI_VERSION;
}

const char *dxbt_error(void)
{
    return dxbt_global.error;
}

int dxbt_start(void)
{
    dxbt_state *s = &dxbt_global;
    if (s->started) return DXBT_OK;
    int fd = epoll_create1(EPOLL_CLOEXEC);
    if (fd < 0) return dxbt_error_from_errno("epoll_create1", errno);
    s->epoll_fd = fd;
    s->mgmt_fd = -1;
    s->event_head = 0;
    s->event_tail = 0;
    s->event_count = 0;
    s->event_dropped = 0;
    s->version = 1;
    s->snapshot_version = 0;
    memset(s->watches, 0, sizeof(s->watches));
    snprintf(s->snapshot, sizeof(s->snapshot), "{\"abi\":%d,\"profiles\":[\"hid\"]}", DXBT_ABI_VERSION);
    s->started = 1;
    s->error[0] = '\0';
    return DXBT_OK;
}

void dxbt_stop(void)
{
    dxbt_state *s = &dxbt_global;
    if (!s->started && s->epoll_fd < 0 && s->mgmt_fd < 0) return;
    if (s->mgmt_fd >= 0) {
        close(s->mgmt_fd);
        s->mgmt_fd = -1;
    }
    if (s->epoll_fd >= 0) {
        close(s->epoll_fd);
        s->epoll_fd = -1;
    }
    memset(s->watches, 0, sizeof(s->watches));
    s->event_head = 0;
    s->event_tail = 0;
    s->event_count = 0;
    s->event_dropped = 0;
    s->callback = NULL;
    s->user = NULL;
    s->started = 0;
}

int dxbt_fd(void)
{
    return dxbt_global.started ? dxbt_global.epoll_fd : -1;
}

int dxbt_subscribe(dxbt_event_cb cb, void *user)
{
    dxbt_global.callback = cb;
    dxbt_global.user = user;
    return DXBT_OK;
}

int dxbt_events(void *out, int capacity)
{
    dxbt_state *s = &dxbt_global;
    if (out == NULL || capacity <= 0) {
        dxbt_set_error("events: invalid buffer");
        return DXBT_ERR_INVALID;
    }
    dxbt_event *dst = out;
    int copied = 0;
    while (copied < capacity && s->event_count > 0) {
        dst[copied] = s->events[s->event_head];
        s->event_head = (s->event_head + 1) % DXBT_EVENT_RING;
        s->event_count--;
        copied++;
    }
    return copied;
}

static dxbt_watch_slot *find_watch_by_fd(int fd)
{
    dxbt_state *s = &dxbt_global;
    for (int i = 0; i < DXBT_MAX_WATCHES; i++) {
        if (s->watches[i].used && s->watches[i].fd == fd) return &s->watches[i];
    }
    return NULL;
}

static dxbt_watch_slot *find_watch_by_token(int token)
{
    dxbt_state *s = &dxbt_global;
    for (int i = 0; i < DXBT_MAX_WATCHES; i++) {
        if (s->watches[i].used && s->watches[i].token == token) return &s->watches[i];
    }
    return NULL;
}

static dxbt_watch_slot *free_watch(void)
{
    dxbt_state *s = &dxbt_global;
    for (int i = 0; i < DXBT_MAX_WATCHES; i++) {
        if (!s->watches[i].used) return &s->watches[i];
    }
    return NULL;
}

int dxbt_watch(int fd, int token, int kind)
{
    dxbt_state *s = &dxbt_global;
    if (!s->started) {
        dxbt_set_error("watch: not started");
        return DXBT_ERR;
    }
    if (fd < 0 || token < 0) {
        dxbt_set_error("watch: invalid fd or token");
        return DXBT_ERR_INVALID;
    }
    int mask = 0;
    switch (kind == 0 ? DXBT_WATCH_READ : kind) {
    case DXBT_WATCH_READ:
        mask = EPOLLIN;
        break;
    case DXBT_WATCH_WRITE:
        mask = EPOLLOUT;
        break;
    case DXBT_WATCH_BOTH:
        mask = EPOLLIN | EPOLLOUT;
        break;
    default:
        dxbt_set_error("watch: invalid kind");
        return DXBT_ERR_INVALID;
    }
    dxbt_watch_slot *slot = find_watch_by_token(token);
    if (slot != NULL) {
        if (slot->fd == fd && slot->kind == kind) return DXBT_OK;
        epoll_ctl(s->epoll_fd, EPOLL_CTL_DEL, slot->fd, NULL);
        slot->used = 0;
    }
    slot = find_watch_by_fd(fd);
    if (slot != NULL) {
        dxbt_set_error("watch: fd already watched");
        return DXBT_ERR_INVALID;
    }
    slot = free_watch();
    if (slot == NULL) {
        dxbt_set_error("watch: table full");
        return DXBT_ERR;
    }
    struct epoll_event ev;
    memset(&ev, 0, sizeof(ev));
    ev.events = (uint32_t)mask;
    ev.data.fd = fd;
    if (epoll_ctl(s->epoll_fd, EPOLL_CTL_ADD, fd, &ev) != 0) {
        return dxbt_error_from_errno("watch: epoll_ctl", errno);
    }
    slot->used = 1;
    slot->fd = fd;
    slot->token = token;
    slot->kind = kind == 0 ? DXBT_WATCH_READ : kind;
    return DXBT_OK;
}

int dxbt_unwatch(int token)
{
    dxbt_state *s = &dxbt_global;
    if (!s->started) {
        dxbt_set_error("unwatch: not started");
        return DXBT_ERR;
    }
    dxbt_watch_slot *slot = find_watch_by_token(token);
    if (slot == NULL) {
        dxbt_set_error("unwatch: unknown token");
        return DXBT_ERR_NO_DEVICE;
    }
    epoll_ctl(s->epoll_fd, EPOLL_CTL_DEL, slot->fd, NULL);
    slot->used = 0;
    return DXBT_OK;
}

int dxbt_dispatch(int timeout_ms)
{
    dxbt_state *s = &dxbt_global;
    if (!s->started) {
        dxbt_set_error("dispatch: not started");
        return DXBT_ERR;
    }
    int timeout = timeout_ms;
    if (timeout < 0) timeout = 0;
    if (timeout > 1000) timeout = 1000;
    struct epoll_event ready[32];
    int count = epoll_wait(s->epoll_fd, ready, 32, timeout);
    if (count < 0) {
        if (errno == EINTR) return 0;
        return dxbt_error_from_errno("dispatch: epoll_wait", errno);
    }
    for (int i = 0; i < count; i++) {
        int fd = ready[i].data.fd;
        dxbt_watch_slot *slot = find_watch_by_fd(fd);
        int token = slot == NULL ? 0 : slot->token;
        dxbt_event event;
        memset(&event, 0, sizeof(event));
        event.kind = DXBT_EV_READY;
        event.fd = fd;
        event.token = token;
        event.error = (ready[i].events & EPOLLERR) ? DXBT_ERR_IO : 0;
        dxbt_event_push(&event);
        if (s->callback != NULL) s->callback(&event, s->user);
        if (ready[i].events & EPOLLHUP) {
            dxbt_event closed;
            memset(&closed, 0, sizeof(closed));
            closed.kind = DXBT_EV_STATE;
            closed.fd = fd;
            closed.token = token;
            closed.error = DXBT_ERR_NO_DEVICE;
            dxbt_event_push(&closed);
            if (s->callback != NULL) s->callback(&closed, s->user);
        }
    }
    return count;
}

int dxbt_snapshot(void)
{
    dxbt_state *s = &dxbt_global;
    if (!s->started) return DXBT_ERR;
    if (s->snapshot_version == s->version) return 0;
    s->snapshot_version = s->version;
    return (int)strlen(s->snapshot);
}

const void *dxbt_buffer(void)
{
    return dxbt_global.snapshot;
}

int dxbt_audio_caps(void)
{
    dxbt_set_error("audio: SBC codec is not built");
    return DXBT_ERR_UNSUPPORTED;
}

int dxbt_media_start(int token, int ring_fd, int direction, int rate, int channels)
{
    (void)token;
    (void)ring_fd;
    (void)direction;
    (void)rate;
    (void)channels;
    dxbt_set_error("media: not supported in this build");
    return DXBT_ERR_UNSUPPORTED;
}

int dxbt_media_stop(int token)
{
    (void)token;
    dxbt_set_error("media: not supported in this build");
    return DXBT_ERR_UNSUPPORTED;
}

int dxbt_media_set_volume(int token, int milli)
{
    (void)token;
    (void)milli;
    dxbt_set_error("media: not supported in this build");
    return DXBT_ERR_UNSUPPORTED;
}
