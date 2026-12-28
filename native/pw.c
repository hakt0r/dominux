#include "pw.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <pipewire/pipewire.h>

dxpw dxpw_global;
static void on_core_error(void *data, uint32_t id, int seq, int res, const char *message);
static void on_core_done(void *data, uint32_t id, int seq);
static const struct pw_core_events CORE_EVENTS = {
    PW_VERSION_CORE_EVENTS,
    .done = on_core_done,
    .error = on_core_error,
};

void dxpw_text(char *dest, const char *value) { snprintf(dest, DXPW_TEXT, "%s", value == NULL ? "" : value); }

void dxpw_dirty(dxpw *self) { self->version += 1; }

static dxpw *owner_of(void *data) { return data; }

static void on_core_error(void *data, uint32_t id, int seq, int res, const char *message)
{
    dxpw *self = owner_of(data);

    (void)id;
    (void)seq;
    (void)res;
    pthread_mutex_lock(&self->lock);
    snprintf(self->error, DXPW_TEXT, "%s", message == NULL ? "pipewire error" : message);
    self->dead = 1;
    self->open = 0;
    dxpw_dirty(self);
    pthread_mutex_unlock(&self->lock);
}

static void on_core_done(void *data, uint32_t id, int seq)
{
    dxpw *self = owner_of(data);

    (void)id;
    if (seq == self->wait_seq) self->synced = 1;
    pw_thread_loop_signal(self->loop, false);
}

static void release_threads(dxpw *self)
{
    uint32_t index;

    if (self->loop == NULL) return;
    dxpw_levels_shutdown(self);
    if (self->started) pw_thread_loop_stop(self->loop);
    for (index = 0; index < DXPW_MAX_NODES; index++)
        free(self->nodes[index]);
    for (index = 0; index < DXPW_MAX_DEVICES; index++)
        free(self->devices[index]);
    if (self->context != NULL) pw_context_destroy(self->context);
    pw_thread_loop_destroy(self->loop);
    self->loop = NULL;
    self->context = NULL;
    self->core = NULL;
    self->registry = NULL;
    self->metadata = NULL;
}

int dxpw_open(void)
{
    dxpw *self = &dxpw_global;

    if (self->open) return 0;
    if (self->loop != NULL) {
        release_threads(self);
        pthread_mutex_destroy(&self->lock);
    }
    memset(self, 0, sizeof(*self));
    if (pthread_mutex_init(&self->lock, NULL) != 0) return -1;
    dxpw_levels_init(self);
    if (dxpw_pw_load() < 0) {
        pthread_mutex_destroy(&self->lock);
        return -1;
    }
    self->version = 1;
    self->seen = 0;
    pw_init(NULL, NULL);
    self->loop = pw_thread_loop_new("dominux-audio", NULL);
    if (self->loop == NULL) goto fail;
    self->context = pw_context_new(pw_thread_loop_get_loop(self->loop), NULL, 0);
    if (self->context == NULL) goto fail_context;
    pw_thread_loop_lock(self->loop);
    self->core = pw_context_connect(self->context, NULL, 0);
    if (self->core == NULL) {
        pw_thread_loop_unlock(self->loop);
        goto fail_context;
    }
    pw_core_add_listener(self->core, &self->core_listener, &CORE_EVENTS, self);
    dxpw_registry_attach(self);
    if (self->registry == NULL) {
        pw_thread_loop_unlock(self->loop);
        goto fail_context;
    }
    pw_thread_loop_unlock(self->loop);
    if (pw_thread_loop_start(self->loop) < 0) goto fail_context;
    self->started = 1;
    /* Two synchronous round-trips: the first delivers the registry and queues
       the binds, the second delivers their info and initial params, so the
       first snapshot the bar paints is complete. */
    pw_thread_loop_lock(self->loop);
    for (int round = 0; round < 2; round++) {
        self->synced = 0;
        self->wait_seq = pw_core_sync(self->core, PW_ID_CORE, 0);
        while (!self->synced) {
            if (pw_thread_loop_timed_wait(self->loop, 1) < 0) break;
        }
    }
    pw_thread_loop_unlock(self->loop);
    pthread_mutex_lock(&self->lock);
    if (self->dead) {
        pthread_mutex_unlock(&self->lock);
        goto fail_context;
    }
    self->open = 1;
    pthread_mutex_unlock(&self->lock);
    dxpw_levels_refresh(self);
    return 0;
fail_context:
    release_threads(self);
fail:
    pthread_mutex_destroy(&self->lock);
    memset(self, 0, sizeof(*self));
    return -1;
}

void dxpw_close(void)
{
    dxpw *self = &dxpw_global;

    if (self->loop == NULL) return;
    release_threads(self);
    self->open = 0;
    pthread_mutex_destroy(&self->lock);
    memset(self, 0, sizeof(*self));
}
