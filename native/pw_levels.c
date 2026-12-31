#include "pw.h"

#include <stdio.h>
#include <string.h>
#include <time.h>
#include <pipewire/keys.h>
#include <spa/param/audio/raw-utils.h>
#include <spa/param/audio/raw.h>
#include <spa/pod/builder.h>
#include <spa/utils/dict.h>

#define DXPW_LEVEL_ITEMS 6
#define DXPW_LEVEL_FLAGS (PW_STREAM_FLAG_AUTOCONNECT | PW_STREAM_FLAG_MAP_BUFFERS | PW_STREAM_FLAG_RT_PROCESS)
static void on_level_state(void *data, enum pw_stream_state old, enum pw_stream_state state, const char *error);
static void on_level_param(void *data, uint32_t id, const struct spa_pod *param);
static void on_level_process(void *data);
static const struct pw_stream_events LEVEL_EVENTS = {
    PW_VERSION_STREAM_EVENTS,
    .state_changed = on_level_state,
    .param_changed = on_level_param,
    .process = on_level_process,
};
static uint32_t now_ms(void);
static void levels_refresh_locked(dxpw *self);
static void sync_level(dxpw *self, dxpw_level *level, const char *target, int force);
static void open_level(dxpw *self, dxpw_level *level, const char *target);
static void close_level(dxpw *self, dxpw_level *level);
static void fail_level(dxpw *self, dxpw_level *level);
static void level_zero(dxpw *self, int source);
static void publish_sample(dxpw_level *level, const float peak[DXPW_LEVEL_CHANNELS]);
static void scan_block(const float *samples, uint32_t frames, uint32_t channels, float peak[DXPW_LEVEL_CHANNELS]);
static uint32_t fill_items(struct spa_dict_item *items, int source, const char *target);
static const struct spa_pod *format_pod(struct spa_pod_builder *builder);

void dxpw_levels_init(dxpw *self)
{
    self->sink_level.owner = self;
    self->sink_level.channels = DXPW_LEVEL_CHANNELS;
    self->source_level.owner = self;
    self->source_level.source = 1;
    self->source_level.channels = DXPW_LEVEL_CHANNELS;
}

/* Called from the render loop at bar cadence: copy only. Retargeting takes the
   PipeWire thread-loop lock, and the browser's first frame (or any slow graph
   operation) makes that wait for seconds, which stalls the whole client. */
int dxpw_levels(float *out, int capacity)
{
    dxpw *self = &dxpw_global;
    int written = 0;
    int dirty = 0;

    if (out == NULL || capacity < DXPW_LEVEL_VALUES) return 0;
    if (!self->open || !dxpw_pw.streams) return 0;
    if (pthread_mutex_trylock(&self->lock) != 0) return 0;
    if (self->levels_dirty) {
        self->levels_dirty = 0;
        dirty = 1;
    }
    if (self->level_seq > 0) {
        out[0] = self->level_sink[0];
        out[1] = self->level_sink[1];
        out[2] = self->level_source[0];
        out[3] = self->level_source[1];
        written = DXPW_LEVEL_VALUES;
    }
    pthread_mutex_unlock(&self->lock);
    if (dirty) dxpw_levels_refresh(self);
    return written;
}

static void levels_refresh_locked(dxpw *self)
{
    char sink[DXPW_TEXT];
    char source[DXPW_TEXT];
    uint32_t retry;
    uint32_t now;
    int sink_dead;
    int source_dead;
    int sink_wait;
    int source_wait;
    int sink_stale;
    int source_stale;
    int sink_synced;
    int source_synced;

    if (!dxpw_pw.streams || self->loop == NULL || self->core == NULL) return;
    pthread_mutex_lock(&self->lock);
    snprintf(sink, sizeof(sink), "%s", self->default_sink);
    snprintf(source, sizeof(source), "%s", self->default_source);
    retry = self->level_retry;
    sink_dead = self->sink_level.dead;
    source_dead = self->source_level.dead;
    sink_synced = self->sink_level.synced;
    source_synced = self->source_level.synced;
    pthread_mutex_unlock(&self->lock);
    now = now_ms();
    sink_wait = sink_dead && now < retry;
    source_wait = source_dead && now < retry;
    sink_stale = sink_wait ? 0 : sink_dead || !sink_synced || strcmp(self->sink_level.target, sink) != 0;
    source_stale = source_wait ? 0 : source_dead || !source_synced || strcmp(self->source_level.target, source) != 0;
    if (!sink_stale && !source_stale) return;
    if (sink_stale) sync_level(self, &self->sink_level, sink, sink_dead);
    if (source_stale) sync_level(self, &self->source_level, source, source_dead);
}

static int run_levels_refresh(struct spa_loop *loop, bool async, uint32_t seq, const void *data, size_t size,
                              void *user_data)
{
    dxpw *self = user_data;

    (void)loop;
    (void)async;
    (void)seq;
    (void)data;
    (void)size;
    levels_refresh_locked(self);
    return 0;
}

/* Queue the meter (re)targeting on the PipeWire loop instead of waiting for
   its lock from the caller. The loop thread runs this with the loop locked. */
void dxpw_levels_refresh(dxpw *self)
{
    struct pw_loop *loop;

    if (!dxpw_pw.streams || self->loop == NULL || self->core == NULL) return;
    loop = pw_thread_loop_get_loop(self->loop);
    if (loop == NULL) return;
    pw_loop_invoke(loop, run_levels_refresh, 0, NULL, 0, false, self);
}

/* Retarget the meters; the PipeWire thread loop must already be held. */
void dxpw_levels_retarget(dxpw *self)
{
    char sink[DXPW_TEXT];
    char source[DXPW_TEXT];

    if (!dxpw_pw.streams || self->core == NULL) return;
    pthread_mutex_lock(&self->lock);
    snprintf(sink, sizeof(sink), "%s", self->default_sink);
    snprintf(source, sizeof(source), "%s", self->default_source);
    pthread_mutex_unlock(&self->lock);
    sync_level(self, &self->sink_level, sink, self->sink_level.dead);
    sync_level(self, &self->source_level, source, self->source_level.dead);
}

void dxpw_levels_shutdown(dxpw *self)
{
    if (self->loop == NULL) return;
    pw_thread_loop_lock(self->loop);
    close_level(self, &self->sink_level);
    close_level(self, &self->source_level);
    pw_thread_loop_unlock(self->loop);
}

static uint32_t now_ms(void)
{
    struct timespec now;

    clock_gettime(CLOCK_MONOTONIC, &now);
    return (uint32_t)((uint64_t)now.tv_sec * 1000u + (uint64_t)now.tv_nsec / 1000000u);
}

static void sync_level(dxpw *self, dxpw_level *level, const char *target, int force)
{
    if (!force && level->synced && strcmp(level->target, target) == 0) return;
    close_level(self, level);
    if (target[0] != '\0') open_level(self, level, target);
    dxpw_text(level->target, target);
    level->synced = 1;
}

static void open_level(dxpw *self, dxpw_level *level, const char *target)
{
    struct spa_dict_item items[DXPW_LEVEL_ITEMS];
    struct spa_dict dict;
    struct pw_properties *props;
    uint8_t scratch[1024];
    struct spa_pod_builder builder = SPA_POD_BUILDER_INIT(scratch, sizeof(scratch));
    const struct spa_pod *params[1];

    uint32_t count = fill_items(items, level->source, target);
    dict = SPA_DICT_INIT(items, count);
    props = pw_properties_new_dict(&dict);
    if (props == NULL) {
        fail_level(self, level);
        return;
    }
    level->stream = pw_stream_new(self->core, level->source ? DXPW_LEVEL_NAME_SOURCE : DXPW_LEVEL_NAME_SINK, props);
    if (level->stream == NULL) {
        fail_level(self, level);
        return;
    }
    pw_stream_add_listener(level->stream, &level->listener, &LEVEL_EVENTS, level);
    params[0] = format_pod(&builder);
    if (params[0] == NULL ||
        pw_stream_connect(level->stream, PW_DIRECTION_INPUT, PW_ID_ANY, DXPW_LEVEL_FLAGS, params, 1) < 0) {
        close_level(self, level);
        fail_level(self, level);
        return;
    }
    dxpw_text(level->target, target);
    pthread_mutex_lock(&self->lock);
    level->dead = 0;
    pthread_mutex_unlock(&self->lock);
}

static void close_level(dxpw *self, dxpw_level *level)
{
    if (level->stream != NULL) {
        spa_hook_remove(&level->listener);
        pw_stream_destroy(level->stream);
        level->stream = NULL;
    }
    level->target[0] = '\0';
    pthread_mutex_lock(&self->lock);
    level->dead = 0;
    level_zero(self, level->source);
    pthread_mutex_unlock(&self->lock);
}

static void fail_level(dxpw *self, dxpw_level *level)
{
    level->target[0] = '\0';
    level->synced = 0;
    pthread_mutex_lock(&self->lock);
    level->dead = 1;
    self->level_retry = now_ms() + DXPW_LEVEL_RETRY_MS;
    level_zero(self, level->source);
    pthread_mutex_unlock(&self->lock);
}

static void level_zero(dxpw *self, int source)
{
    float *values = source ? self->level_source : self->level_sink;
    values[0] = 0.0f;
    values[1] = 0.0f;
}

static void publish_sample(dxpw_level *level, const float peak[DXPW_LEVEL_CHANNELS])
{
    dxpw *self = level->owner;
    float *values;
    /* This runs on the realtime data thread: never wait for the snapshot
       writer, a skipped block costs one 10 ms frame. */
    if (pthread_mutex_trylock(&self->lock) != 0) return;
    values = level->source ? self->level_source : self->level_sink;
    values[0] = peak[0] > 1.0f ? 1.0f : peak[0];
    values[1] = peak[1] > 1.0f ? 1.0f : peak[1];
    self->level_seq += 1;
    pthread_mutex_unlock(&self->lock);
}

static void scan_block(const float *samples, uint32_t frames, uint32_t channels, float peak[DXPW_LEVEL_CHANNELS])
{
    uint32_t count = channels < 2 ? 1 : 2;
    uint32_t frame;
    uint32_t channel;

    if (samples == NULL || channels == 0) return;
    for (frame = 0; frame < frames; frame++) {
        const float *values = samples + (size_t)frame * channels;
        for (channel = 0; channel < count; channel++) {
            float value = values[channel];
            float magnitude = value < 0.0f ? -value : value;
            if (magnitude > peak[channel]) peak[channel] = magnitude;
        }
    }
    if (channels == 1) peak[1] = peak[0];
}

static void on_level_process(void *data)
{
    dxpw_level *level = data;

    struct pw_buffer *buffer = pw_stream_dequeue_buffer(level->stream);
    struct spa_data *plane;
    float peak[DXPW_LEVEL_CHANNELS] = {0.0f, 0.0f};
    uint32_t channels;
    if (buffer == NULL) return;
    plane = buffer->buffer->n_datas > 0 ? &buffer->buffer->datas[0] : NULL;
    channels = level->channels < 1 ? 1 : level->channels;
    if (plane != NULL && plane->data != NULL && plane->chunk != NULL) {
        uint32_t width = channels * (uint32_t)sizeof(float);
        scan_block(plane->data, plane->chunk->size / width, channels, peak);
    }
    pw_stream_queue_buffer(level->stream, buffer);
    publish_sample(level, peak);
}

static void on_level_state(void *data, enum pw_stream_state old, enum pw_stream_state state, const char *error)
{
    dxpw_level *level = data;

    dxpw *self = level->owner;
    (void)old;
    (void)error;
    if (state == PW_STREAM_STATE_STREAMING) return;
    pthread_mutex_lock(&self->lock);
    level_zero(self, level->source);
    if (state == PW_STREAM_STATE_ERROR) {
        level->dead = 1;
        self->level_retry = now_ms() + DXPW_LEVEL_RETRY_MS;
    }
    pthread_mutex_unlock(&self->lock);
}

static void on_level_param(void *data, uint32_t id, const struct spa_pod *param)
{
    dxpw_level *level = data;
    struct spa_audio_info_raw info;

    if (param == NULL || id != SPA_PARAM_Format) return;
    if (spa_format_audio_raw_parse(param, &info) < 0) return;
    level->channels = info.channels == 0 ? 1 : info.channels;
}

static uint32_t fill_items(struct spa_dict_item *items, int source, const char *target)
{
    uint32_t count = 0;

    items[count++] = SPA_DICT_ITEM_INIT(PW_KEY_MEDIA_TYPE, "Audio");
    items[count++] = SPA_DICT_ITEM_INIT(PW_KEY_MEDIA_CATEGORY, "Capture");
    items[count++] = SPA_DICT_ITEM_INIT(PW_KEY_NODE_NAME, source ? DXPW_LEVEL_NAME_SOURCE : DXPW_LEVEL_NAME_SINK);
    items[count++] =
        SPA_DICT_ITEM_INIT(PW_KEY_NODE_DESCRIPTION, source ? "Dominux input levels" : "Dominux output levels");
    items[count++] = SPA_DICT_ITEM_INIT(PW_KEY_TARGET_OBJECT, target);
    if (!source) items[count++] = SPA_DICT_ITEM_INIT(PW_KEY_STREAM_CAPTURE_SINK, "true");
    return count;
}

static const struct spa_pod *format_pod(struct spa_pod_builder *builder)
{
    struct spa_audio_info_raw info = {0};

    info.format = SPA_AUDIO_FORMAT_F32_LE;
    info.rate = DXPW_LEVEL_RATE;
    info.channels = DXPW_LEVEL_CHANNELS;
    info.position[0] = SPA_AUDIO_CHANNEL_FL;
    info.position[1] = SPA_AUDIO_CHANNEL_FR;
    return spa_format_audio_raw_build(builder, SPA_PARAM_EnumFormat, &info);
}
