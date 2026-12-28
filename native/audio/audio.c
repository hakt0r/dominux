#define _GNU_SOURCE

#include "audio_internal.h"

#include <stdarg.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>
#include <sys/eventfd.h>
#include <sys/mman.h>
#include <unistd.h>

dxa_state dxa_global;

_Static_assert(sizeof(dxa_event) == 32, "dxa_event must stay 32 bytes");
_Static_assert(offsetof(dxa_event, kind) == 0, "dxa_event.kind offset");
_Static_assert(offsetof(dxa_event, id) == 4, "dxa_event.id offset");
_Static_assert(offsetof(dxa_event, a) == 8, "dxa_event.a offset");
_Static_assert(offsetof(dxa_event, b) == 16, "dxa_event.b offset");
_Static_assert(offsetof(dxa_event, flags) == 24, "dxa_event.flags offset");
_Static_assert(offsetof(dxa_event, reserved) == 28, "dxa_event.reserved offset");

void dxa_copy_text(char *dest, size_t cap, const char *src)
{
    if (dest == NULL || cap == 0) return;
    if (src == NULL) src = "";
    snprintf(dest, cap, "%s", src);
}

void dxa_set_error_locked(dxa_state *s, const char *fmt, ...)
{
    if (s == NULL || fmt == NULL) return;
    va_list args;
    va_start(args, fmt);
    vsnprintf(s->error, sizeof(s->error), fmt, args);
    va_end(args);
}

void dxa_bump_version(dxa_state *s)
{
    if (s == NULL) return;
    s->version++;
    if (s->version == 0) s->version = 1;
}

void dxa_event_push(dxa_state *s, int32_t kind, uint32_t id, int64_t a, int64_t b, uint32_t flags)
{
    if (s == NULL) return;
    if (s->event_count == DXA_MAX_EVENTS) {
        s->event_head = (s->event_head + 1) % DXA_MAX_EVENTS;
        s->event_count--;
    }
    dxa_event *slot = &s->events[s->event_tail];
    slot->kind = kind;
    slot->id = id;
    slot->a = a;
    slot->b = b;
    slot->flags = flags;
    slot->reserved = 0;
    s->event_tail = (s->event_tail + 1) % DXA_MAX_EVENTS;
    s->event_count++;
    dxa_bump_version(s);
    if (s->event_fd >= 0) {
        uint64_t one = 1;
        ssize_t written = write(s->event_fd, &one, sizeof(one));
        (void)written;
    }
}

void dxa_signal_worker(dxa_state *s)
{
    if (s == NULL || !s->running || !s->cond_ready) return;
    s->dirty = 1;
    pthread_cond_signal(&s->cond);
}

dxa_stream *dxa_stream_find_locked(dxa_state *s, uint32_t id)
{
    if (s == NULL) return NULL;
    for (uint32_t i = 0; i < DXA_MAX_STREAMS; i++) {
        if (s->streams[i].used && s->streams[i].id == id) return &s->streams[i];
    }
    return NULL;
}

int dxa_valid_volume(const float *linear, int channels)
{
    if (linear == NULL || channels < 1 || channels > DXA_MAX_CHANNELS) return 0;
    for (int i = 0; i < channels; i++) {
        if (!(linear[i] >= 0.0f) || !(linear[i] <= 1000000.0f)) return 0;
    }
    return 1;
}

int dxa_abi(void) { return DXA_ABI_VERSION; }

static void destroy_sync(dxa_state *s)
{
    if (s->cond_ready) {
        pthread_cond_destroy(&s->cond);
        s->cond_ready = 0;
    }
    if (s->mutex_ready) {
        pthread_mutex_destroy(&s->lock);
        s->mutex_ready = 0;
    }
}

int dxa_init(const char *config_json)
{
    dxa_state *s = &dxa_global;

    if (s->initialized) return DXA_OK;
    if (s->mutex_ready) return DXA_ERR;
    memset(s, 0, sizeof(*s));
    s->event_fd = -1;
    if (pthread_mutex_init(&s->lock, NULL) != 0) return DXA_ERR;
    s->mutex_ready = 1;
    if (pthread_cond_init(&s->cond, NULL) != 0) {
        destroy_sync(s);
        return DXA_ERR;
    }
    s->cond_ready = 1;
    dxa_config config;
    char parse_err[DXA_TEXT] = "";
    if (dxa_json_config(config_json, &config, parse_err, sizeof(parse_err)) != DXA_OK) {
        dxa_set_error_locked(s, "%s", parse_err[0] != '\0' ? parse_err : "invalid audio config");
        destroy_sync(s);
        return DXA_ERR;
    }
    s->config = config;
    s->version = 1;
    s->last_snapshot = 0;
    s->next_stream_id = 1;
    s->event_fd = eventfd(0, EFD_NONBLOCK | EFD_CLOEXEC);
    if (s->event_fd < 0) {
        dxa_set_error_locked(s, "cannot create eventfd");
        destroy_sync(s);
        return DXA_ERR;
    }
    s->running = 1;
    if (s->config.mlock) {
        memset(s->raw, 0, sizeof(s->raw));
        memset(s->f32, 0, sizeof(s->f32));
        memset(s->stereo, 0, sizeof(s->stereo));
        memset(s->stream_stereo, 0, sizeof(s->stream_stereo));
        memset(s->resample_out, 0, sizeof(s->resample_out));
        size_t buffer_bytes = (size_t)((char *)&s->json + sizeof(s->json) - (char *)&s->raw[0]);
        if (mlock((const void *)s->raw, buffer_bytes) == 0)
            s->mlock_enabled = 1;
        else
            dxa_copy_text(s->status, sizeof(s->status), "mlock unavailable");
    }
    int loaded = dxa_alsa_load(s);
    s->alsa_loaded = loaded == DXA_OK ? 1 : 0;
    dxa_device_rescan_locked(s);
    if (dxa_worker_start(s) != DXA_OK) {
        dxa_engine_close(s);
        close(s->event_fd);
        s->event_fd = -1;
        s->running = 0;
        destroy_sync(s);
        return DXA_ERR;
    }
    s->initialized = 1;
    return loaded == DXA_OK ? DXA_OK : DXA_NO_LIB;
}

void dxa_close(void)
{
    dxa_state *s = &dxa_global;

    if (!s->mutex_ready) return;
    pthread_mutex_lock(&s->lock);
    s->running = 0;
    s->dirty = 1;
    if (s->cond_ready) pthread_cond_signal(&s->cond);
    int join = s->worker_started;
    pthread_mutex_unlock(&s->lock);
    if (join) pthread_join(s->worker, NULL);
    s->worker_started = 0;
    pthread_mutex_lock(&s->lock);
    dxa_engine_close(s);
    if (s->event_fd >= 0) {
        close(s->event_fd);
        s->event_fd = -1;
    }
    s->initialized = 0;
    s->alsa_loaded = 0;
    pthread_mutex_unlock(&s->lock);
    destroy_sync(s);
}

int dxa_error(char *out, int capacity)
{
    dxa_state *s = &dxa_global;

    if (out == NULL || capacity <= 0) return DXA_ERR;
    if (s->mutex_ready && s->cond_ready) {
        pthread_mutex_lock(&s->lock);
        dxa_copy_text(out, (size_t)capacity, s->error);
        pthread_mutex_unlock(&s->lock);
    } else
        dxa_copy_text(out, (size_t)capacity, s->error);
    return (int)strlen(out);
}

int dxa_event_fd(void)
{
    dxa_state *s = &dxa_global;

    if (!s->mutex_ready) return -1;
    pthread_mutex_lock(&s->lock);
    int fd = s->initialized ? s->event_fd : -1;
    pthread_mutex_unlock(&s->lock);
    return fd;
}

int dxa_events(void *out, int capacity)
{
    dxa_state *s = &dxa_global;

    if (out == NULL || capacity <= 0) return DXA_ERR;
    if (!s->mutex_ready) return DXA_ERR;
    pthread_mutex_lock(&s->lock);
    if (!s->initialized) {
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    dxa_event *dst = out;
    int copied = 0;
    while (copied < capacity && s->event_count > 0) {
        dst[copied] = s->events[s->event_head];
        s->event_head = (s->event_head + 1) % DXA_MAX_EVENTS;
        s->event_count--;
        copied++;
    }
    if (s->event_count == 0 && s->event_fd >= 0) {
        uint64_t value = 0;
        while (read(s->event_fd, &value, sizeof(value)) > 0) {
            value = 0;
        }
    }
    pthread_mutex_unlock(&s->lock);
    return copied;
}

int dxa_snapshot(char *out, int capacity)
{
    dxa_state *s = &dxa_global;

    if (out == NULL || capacity <= 0) return DXA_ERR;
    if (!s->mutex_ready) return DXA_ERR;
    pthread_mutex_lock(&s->lock);
    if (!s->initialized) {
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    if (s->version == s->last_snapshot) {
        pthread_mutex_unlock(&s->lock);
        return 0;
    }
    int length = dxa_json_snapshot(s, s->json, sizeof(s->json));
    if (length < 0) {
        dxa_set_error_locked(s, "snapshot buffer overflow");
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    if ((size_t)capacity <= (size_t)length) {
        dxa_set_error_locked(s, "snapshot buffer too small");
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    memcpy(out, s->json, (size_t)length);
    out[length] = '\0';
    s->last_snapshot = s->version;
    pthread_mutex_unlock(&s->lock);
    return length;
}

int dxa_levels(float *out, int capacity)
{
    dxa_state *s = &dxa_global;

    if (out == NULL || capacity < 4) return 0;
    if (!s->mutex_ready) return 0;
    pthread_mutex_lock(&s->lock);
    if (!s->initialized) {
        pthread_mutex_unlock(&s->lock);
        return 0;
    }
    for (int i = 0; i < 4; i++)
        out[i] = s->levels[i];
    pthread_mutex_unlock(&s->lock);
    return 4;
}
