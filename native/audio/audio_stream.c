#include "audio_internal.h"

#include <string.h>

static int valid_stream_params(int direction, int format, int rate, int channels, int ring_frames)
{
    if (direction != DXA_DIRECTION_PLAYBACK && direction != DXA_DIRECTION_CAPTURE) return 0;
    if (dxa_format_bytes(format) == 0) return 0;
    if (rate < DXA_MIN_RATE || rate > DXA_MAX_RATE) return 0;
    if (channels < 1 || channels > DXA_MAX_CHANNELS) return 0;
    if (ring_frames < 1 || ring_frames > DXA_MAX_RING_FRAMES) return 0;
    return 1;
}

static void stream_defaults(dxa_stream *stream, uint32_t id, int direction, int format, int rate,
                            int channels, uint32_t ring_frames)
{
    memset(stream, 0, sizeof(*stream));
    stream->id = id;
    stream->used = 1;
    stream->direction = direction;
    stream->format = format;
    stream->rate = rate;
    stream->channels = channels;
    stream->ring_frames = ring_frames;
    stream->volume_channels = channels;
    for (int i = 0; i < DXA_MAX_CHANNELS; i++) stream->volume[i] = 1.0f;
    stream->ring.fd = -1;
    dxa_resampler_reset(&stream->resampler, 2, rate, rate);
}

int dxa_stream_new(int direction, int format, int rate, int channels, int ring_frames, uint32_t *id)
{
    dxa_state *s = &dxa_global;
    if (id == NULL || !valid_stream_params(direction, format, rate, channels, ring_frames)) {
        return DXA_ERR;
    }
    if (!s->mutex_ready) return DXA_ERR;
    pthread_mutex_lock(&s->lock);
    if (!s->initialized) {
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    dxa_stream *slot = NULL;
    for (uint32_t i = 0; i < DXA_MAX_STREAMS; i++) {
        if (!s->streams[i].used) {
            slot = &s->streams[i];
            break;
        }
    }
    if (slot == NULL) {
        pthread_mutex_unlock(&s->lock);
        return DXA_BUSY;
    }
    if (s->next_stream_id == 0) s->next_stream_id = 1;
    uint32_t assigned = s->next_stream_id++;
    if (s->next_stream_id == 0) s->next_stream_id = 1;
    uint32_t frame_bytes = (uint32_t)(dxa_format_bytes(format) * channels);
    if (dxa_ring_open(&slot->ring, frame_bytes, (uint32_t)ring_frames) != DXA_OK) {
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    dxa_ring ring = slot->ring;
    stream_defaults(slot, assigned, direction, format, rate, channels, (uint32_t)ring_frames);
    slot->ring = ring;
    dxa_bump_version(s);
    dxa_signal_worker(s);
    pthread_mutex_unlock(&s->lock);
    *id = assigned;
    return DXA_OK;
}

int dxa_stream_attach_memfd(uint32_t id, int fd, long long size)
{
    dxa_state *s = &dxa_global;
    if (!s->mutex_ready) return DXA_ERR;
    pthread_mutex_lock(&s->lock);
    if (!s->initialized) {
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    dxa_stream *stream = dxa_stream_find_locked(s, id);
    if (stream == NULL) {
        pthread_mutex_unlock(&s->lock);
        return DXA_NOT_FOUND;
    }
    uint32_t frame_bytes = (uint32_t)(dxa_format_bytes(stream->format) * stream->channels);
    dxa_ring replacement;
    replacement.fd = -1;
    if (dxa_ring_attach(&replacement, frame_bytes, fd, size) != DXA_OK) {
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    dxa_ring_close(&stream->ring);
    stream->ring = replacement;
    stream->ring_frames = replacement.frames;
    dxa_bump_version(s);
    dxa_signal_worker(s);
    pthread_mutex_unlock(&s->lock);
    return DXA_OK;
}

int dxa_stream_push(uint32_t id, const void *data, int frames)
{
    dxa_state *s = &dxa_global;
    if (data == NULL || frames <= 0 || !s->mutex_ready) return DXA_ERR;
    pthread_mutex_lock(&s->lock);
    if (!s->initialized) {
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    dxa_stream *stream = dxa_stream_find_locked(s, id);
    if (stream == NULL) {
        pthread_mutex_unlock(&s->lock);
        return DXA_NOT_FOUND;
    }
    if (stream->direction != DXA_DIRECTION_PLAYBACK) {
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    dxa_activity_mark_locked(s, DXA_DIRECTION_PLAYBACK);
    int moved = dxa_ring_push(&stream->ring, data, (uint32_t)frames);
    if (moved > 0) {
        dxa_bump_version(s);
        dxa_signal_worker(s);
    }
    pthread_mutex_unlock(&s->lock);
    return moved;
}

int dxa_stream_pull(uint32_t id, void *data, int frames)
{
    dxa_state *s = &dxa_global;
    if (data == NULL || frames <= 0 || !s->mutex_ready) return DXA_ERR;
    pthread_mutex_lock(&s->lock);
    if (!s->initialized) {
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    dxa_stream *stream = dxa_stream_find_locked(s, id);
    if (stream == NULL) {
        pthread_mutex_unlock(&s->lock);
        return DXA_NOT_FOUND;
    }
    if (stream->direction != DXA_DIRECTION_CAPTURE) {
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    dxa_activity_mark_locked(s, DXA_DIRECTION_CAPTURE);
    int moved = dxa_ring_pull(&stream->ring, data, (uint32_t)frames);
    if (moved > 0) {
        dxa_bump_version(s);
        dxa_signal_worker(s);
    }
    pthread_mutex_unlock(&s->lock);
    return moved;
}

int dxa_stream_set_target(uint32_t id, const char *target)
{
    dxa_state *s = &dxa_global;
    if (target == NULL || !s->mutex_ready) return DXA_ERR;
    pthread_mutex_lock(&s->lock);
    if (!s->initialized) {
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    dxa_stream *stream = dxa_stream_find_locked(s, id);
    if (stream == NULL) {
        pthread_mutex_unlock(&s->lock);
        return DXA_NOT_FOUND;
    }
    dxa_copy_text(stream->target, sizeof(stream->target), target);
    dxa_bump_version(s);
    dxa_signal_worker(s);
    pthread_mutex_unlock(&s->lock);
    return DXA_OK;
}

int dxa_stream_set_volume(uint32_t id, const float *linear, int channels)
{
    dxa_state *s = &dxa_global;
    if (!dxa_valid_volume(linear, channels) || !s->mutex_ready) return DXA_ERR;
    pthread_mutex_lock(&s->lock);
    if (!s->initialized) {
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    dxa_stream *stream = dxa_stream_find_locked(s, id);
    if (stream == NULL) {
        pthread_mutex_unlock(&s->lock);
        return DXA_NOT_FOUND;
    }
    for (int i = 0; i < channels; i++) stream->volume[i] = linear[i];
    stream->volume_channels = channels;
    dxa_bump_version(s);
    pthread_mutex_unlock(&s->lock);
    return DXA_OK;
}

int dxa_stream_set_mute(uint32_t id, int mute)
{
    dxa_state *s = &dxa_global;
    if (!s->mutex_ready) return DXA_ERR;
    pthread_mutex_lock(&s->lock);
    if (!s->initialized) {
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    dxa_stream *stream = dxa_stream_find_locked(s, id);
    if (stream == NULL) {
        pthread_mutex_unlock(&s->lock);
        return DXA_NOT_FOUND;
    }
    stream->mute = mute ? 1 : 0;
    dxa_bump_version(s);
    pthread_mutex_unlock(&s->lock);
    return DXA_OK;
}

int dxa_stream_start(uint32_t id)
{
    dxa_state *s = &dxa_global;
    if (!s->mutex_ready) return DXA_ERR;
    pthread_mutex_lock(&s->lock);
    if (!s->initialized) {
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    dxa_stream *stream = dxa_stream_find_locked(s, id);
    if (stream == NULL) {
        pthread_mutex_unlock(&s->lock);
        return DXA_NOT_FOUND;
    }
    dxa_engine_start_stream_locked(s, stream);
    dxa_bump_version(s);
    dxa_signal_worker(s);
    pthread_mutex_unlock(&s->lock);
    return DXA_OK;
}

int dxa_stream_cork(uint32_t id, int cork)
{
    dxa_state *s = &dxa_global;
    if (!s->mutex_ready) return DXA_ERR;
    pthread_mutex_lock(&s->lock);
    if (!s->initialized) {
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    dxa_stream *stream = dxa_stream_find_locked(s, id);
    if (stream == NULL) {
        pthread_mutex_unlock(&s->lock);
        return DXA_NOT_FOUND;
    }
    stream->corked = cork ? 1 : 0;
    if (!stream->corked) {
        stream->started = 1;
        stream->drained = 0;
        dxa_activity_mark_locked(s, stream->direction);
    }
    dxa_bump_version(s);
    dxa_signal_worker(s);
    pthread_mutex_unlock(&s->lock);
    return DXA_OK;
}

int dxa_stream_flush(uint32_t id)
{
    dxa_state *s = &dxa_global;
    if (!s->mutex_ready) return DXA_ERR;
    pthread_mutex_lock(&s->lock);
    if (!s->initialized) {
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    dxa_stream *stream = dxa_stream_find_locked(s, id);
    if (stream == NULL) {
        pthread_mutex_unlock(&s->lock);
        return DXA_NOT_FOUND;
    }
    dxa_ring_flush(&stream->ring);
    stream->draining = 0;
    stream->drained = 0;
    dxa_resampler_reset(&stream->resampler, 2, stream->rate, stream->rate);
    dxa_bump_version(s);
    dxa_signal_worker(s);
    pthread_mutex_unlock(&s->lock);
    return DXA_OK;
}

int dxa_stream_drain(uint32_t id)
{
    dxa_state *s = &dxa_global;
    if (!s->mutex_ready) return DXA_ERR;
    pthread_mutex_lock(&s->lock);
    if (!s->initialized) {
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    dxa_stream *stream = dxa_stream_find_locked(s, id);
    if (stream == NULL) {
        pthread_mutex_unlock(&s->lock);
        return DXA_NOT_FOUND;
    }
    stream->draining = 1;
    stream->drained = 0;
    dxa_bump_version(s);
    dxa_signal_worker(s);
    pthread_mutex_unlock(&s->lock);
    return DXA_OK;
}

int dxa_stream_destroy(uint32_t id)
{
    dxa_state *s = &dxa_global;
    if (!s->mutex_ready) return DXA_ERR;
    pthread_mutex_lock(&s->lock);
    if (!s->initialized) {
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    dxa_stream *stream = dxa_stream_find_locked(s, id);
    if (stream == NULL) {
        pthread_mutex_unlock(&s->lock);
        return DXA_NOT_FOUND;
    }
    int direction = stream->direction;
    dxa_ring_close(&stream->ring);
    memset(stream, 0, sizeof(*stream));
    stream->ring.fd = -1;
    int remaining = 0;
    for (uint32_t i = 0; i < DXA_MAX_STREAMS; i++) {
        if (s->streams[i].used && s->streams[i].direction == direction) remaining = 1;
    }
    if (!remaining) dxa_engine_close_pcm_locked(s, direction);
    dxa_bump_version(s);
    dxa_signal_worker(s);
    pthread_mutex_unlock(&s->lock);
    return DXA_OK;
}

int dxa_stream_latency(uint32_t id, long long *usec)
{
    dxa_state *s = &dxa_global;
    if (usec == NULL || !s->mutex_ready) return DXA_ERR;
    pthread_mutex_lock(&s->lock);
    if (!s->initialized) {
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    dxa_stream *stream = dxa_stream_find_locked(s, id);
    if (stream == NULL) {
        pthread_mutex_unlock(&s->lock);
        return DXA_NOT_FOUND;
    }
    long long queued = (long long)dxa_ring_readable(&stream->ring);
    long long period = s->config.period_frames > 0 ? (long long)s->config.period_frames : 1;
    long long rate = stream->rate > 0 ? (long long)stream->rate : DXA_DEFAULT_RATE;
    long long latency = (queued + period) * 1000000LL / rate;
    stream->latency_us = latency;
    *usec = latency;
    pthread_mutex_unlock(&s->lock);
    return DXA_OK;
}

int dxa_stream_position(uint32_t id, long long *frames)
{
    dxa_state *s = &dxa_global;
    if (frames == NULL || !s->mutex_ready) return DXA_ERR;
    pthread_mutex_lock(&s->lock);
    if (!s->initialized) {
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    dxa_stream *stream = dxa_stream_find_locked(s, id);
    if (stream == NULL) {
        pthread_mutex_unlock(&s->lock);
        return DXA_NOT_FOUND;
    }
    *frames = stream->position;
    pthread_mutex_unlock(&s->lock);
    return DXA_OK;
}
