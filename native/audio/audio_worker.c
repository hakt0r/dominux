#define _POSIX_C_SOURCE 200809L
#include "audio_internal.h"
#include <sched.h>
#include <string.h>
#include <time.h>
long long dxa_now_ms(void)
{
    struct timespec ts;
    if (clock_gettime(CLOCK_MONOTONIC, &ts) != 0) return 0;
    return (long long)ts.tv_sec * 1000LL + (long long)(ts.tv_nsec / 1000000L);
}
void dxa_activity_mark_locked(dxa_state *s, int direction)
{
    if (s == NULL) return;
    long long now = dxa_now_ms();
    if (direction == DXA_DIRECTION_CAPTURE) s->last_cap_activity_ms = now;
    else s->last_play_activity_ms = now;
}
static float clamp_peak(float value)
{
    if (value != value || value < 0.0f) return 0.0f;
    if (value > 1.0f) return 1.0f;
    return value;
}
static long long stream_latency_us(const dxa_stream *stream, const dxa_config *config)
{
    long long queued = (long long)dxa_ring_readable(&stream->ring);
    long long period = config->period_frames > 0 ? (long long)config->period_frames : 1;
    long long rate = stream->rate > 0 ? (long long)stream->rate : DXA_DEFAULT_RATE;
    return (queued + period) * 1000000LL / rate;
}
static void maybe_position_event(dxa_state *s, dxa_stream *stream)
{
    long long stride = (long long)stream->rate / 10;
    if (stride <= 0) stride = 1;
    if (stream->position - stream->last_event_pos < stride) return;
    stream->last_event_pos = stream->position;
    dxa_event_push(s, DXA_EV_STREAM_POSITION, stream->id, stream->position,
                   stream->latency_us, 0);
}
static void complete_drain(dxa_state *s, dxa_stream *stream)
{
    stream->draining = 0;
    stream->drained = 1;
    stream->corked = 1;
    dxa_event_push(s, DXA_EV_STREAM_DRAIN, stream->id, stream->position,
                   stream->latency_us, 0);
}
static void apply_device_volume_locked(dxa_state *s, int direction, float *stereo, uint32_t frames)
{
    const char *target = direction == DXA_DIRECTION_PLAYBACK ? s->default_sink : s->default_source;
    dxa_device *device = dxa_device_find_target_locked(s, target, direction);
    if (device == NULL) return;
    dxa_mix_apply_volume(stereo, frames, 2, device->volume, device->volume_channels, device->mute);
}
static void recover_pcm(dxa_state *s, int direction, int error)
{
    s->xruns++;
    if (direction == DXA_DIRECTION_CAPTURE) s->overflows++;
    else s->underruns++;
    dxa_event_push(s, DXA_EV_XRUN, 0, error, direction, 0);
    void **slot = direction == DXA_DIRECTION_CAPTURE ? &s->pcm_cap : &s->pcm_play;
    if (*slot == NULL) return;
    int recovered = dxa_alsa_pcm_recover(*slot, error);
    if (recovered < 0) dxa_engine_close_pcm_locked(s, direction);
}
static void add_stereo_at(float *dst, uint32_t offset, const float *src, uint32_t frames, uint32_t limit)
{
    for (uint32_t i = 0; i < frames && offset + i < limit; i++) {
        dst[(offset + i) * 2] += src[i * 2];
        dst[(offset + i) * 2 + 1] += src[i * 2 + 1];
    }
}
static uint32_t input_frames_for(uint32_t need_out, int src_rate, int dst_rate)
{
    if (src_rate <= 0 || dst_rate <= 0 || src_rate == dst_rate) return need_out;
    long long frames = ((long long)need_out * src_rate + dst_rate - 1) / dst_rate;
    frames += DXA_RESAMPLE_TAPS * 2;
    if (frames > DXA_MAX_PERIOD_FRAMES) frames = DXA_MAX_PERIOD_FRAMES;
    return frames < 1 ? 1 : (uint32_t)frames;
}
static void prepare_resampler(dxa_stream *stream, int src_rate, int dst_rate)
{
    if (stream->resampler.channels == 2 && stream->resampler.src_rate == src_rate &&
        stream->resampler.dst_rate == dst_rate) return;
    dxa_resampler_reset(&stream->resampler, 2, src_rate, dst_rate);
}
static int render_playback_stream(dxa_state *s, dxa_stream *stream, uint32_t period)
{
    uint32_t produced = 0;
    int moved_any = 0;
    int device_rate = s->config.sample_rate;
    while (produced < period) {
        uint32_t available = dxa_ring_readable(&stream->ring);
        if (available == 0) break;
        uint32_t want = input_frames_for(period - produced, stream->rate, device_rate);
        uint32_t count = available < want ? available : want;
        if (count > DXA_MAX_PERIOD_FRAMES) count = DXA_MAX_PERIOD_FRAMES;
        int moved = dxa_ring_pull(&stream->ring, s->raw, count);
        if (moved <= 0) break;
        count = (uint32_t)moved;
        size_t samples = (size_t)count * (size_t)stream->channels;
        if (dxa_convert(s->raw, stream->format, s->f32, DXA_FORMAT_FLOAT32LE, samples) != DXA_OK) break;
        dxa_mix_apply_volume(s->f32, count, stream->channels, stream->volume,
                             stream->volume_channels, stream->mute);
        dxa_mix_clear(s->stream_stereo, (size_t)count * 2);
        dxa_mix_stereo_add(s->stream_stereo, s->f32, count, stream->channels);
        prepare_resampler(stream, stream->rate, device_rate);
        int out = dxa_resample(&stream->resampler, s->stream_stereo, count, s->resample_out, period - produced);
        if (out < 0) break;
        if (out > 0) add_stereo_at(s->stereo, produced, s->resample_out, (uint32_t)out, period);
        produced += (uint32_t)out;
        stream->position += (long long)count;
        moved_any = 1;
        if (stream->resampler.src_rate != stream->resampler.dst_rate && !stream->resampled) {
            stream->resampled = 1;
            s->resample_count++;
        }
        if (stream->draining && dxa_ring_readable(&stream->ring) == 0) {
            complete_drain(s, stream);
            break;
        }
        if (count < want) break;
    }
    if (!moved_any) {
        if (stream->draining && dxa_ring_readable(&stream->ring) == 0) complete_drain(s, stream);
        return 0;
    }
    stream->latency_us = stream_latency_us(stream, &s->config);
    maybe_position_event(s, stream);
    return 1;
}
static int process_playback_locked(dxa_state *s, uint32_t period)
{
    int changed = 0;
    int have_stream = 0;
    dxa_mix_clear(s->stereo, (size_t)period * 2);
    for (uint32_t i = 0; i < DXA_MAX_STREAMS; i++) {
        dxa_stream *stream = &s->streams[i];
        if (!stream->used || stream->direction != DXA_DIRECTION_PLAYBACK) continue;
        if (stream->draining && dxa_ring_readable(&stream->ring) == 0 &&
            (!stream->started || stream->corked)) {
            complete_drain(s, stream);
            changed = 1;
            continue;
        }
        if (!stream->started || stream->corked) continue;
        if (render_playback_stream(s, stream, period)) {
            have_stream = 1;
            changed = 1;
        }
    }
    apply_device_volume_locked(s, DXA_DIRECTION_PLAYBACK, s->stereo, period);
    if (s->pcm_play != NULL) {
        int ready = dxa_alsa_pcm_wait(s->pcm_play, 0);
        if (ready < 0) {
            recover_pcm(s, DXA_DIRECTION_PLAYBACK, ready);
            changed = 1;
        } else if (have_stream || ready > 0) {
            int written = dxa_alsa_pcm_write(s->pcm_play, s->stereo, period, 2);
            if (written < 0) {
                recover_pcm(s, DXA_DIRECTION_PLAYBACK, written);
                changed = 1;
            }
        }
        float peaks[2];
        dxa_mix_stereo_peaks(s->stereo, period, peaks);
        s->levels[0] = clamp_peak(peaks[0]);
        s->levels[1] = clamp_peak(peaks[1]);
        changed = 1;
    } else if (have_stream) {
        dxa_none_write(s, s->stereo, period);
        changed = 1;
    } else if (s->pcm_play == NULL) {
        s->levels[0] = 0.0f;
        s->levels[1] = 0.0f;
    }
    return changed;
}
static int need_capture_locked(const dxa_state *s)
{
    for (uint32_t i = 0; i < DXA_MAX_STREAMS; i++) {
        const dxa_stream *stream = &s->streams[i];
        if (!stream->used || stream->direction != DXA_DIRECTION_CAPTURE) continue;
        if (stream->started && !stream->corked) return 1;
        if (stream->draining) return 1;
    }
    return 0;
}
static int push_capture_stream(dxa_state *s, dxa_stream *stream, const float *stereo, uint32_t frames)
{
    uint32_t writable = dxa_ring_writable(&stream->ring);
    if (writable == 0) return 0;
    if (stream->rate == s->config.sample_rate) {
        uint32_t count = frames < writable ? frames : writable;
        if (count > DXA_MAX_PERIOD_FRAMES) count = DXA_MAX_PERIOD_FRAMES;
        if (count == 0) return 0;
        dxa_mix_from_stereo(s->f32, stream->channels, stereo, count);
        dxa_mix_apply_volume(s->f32, count, stream->channels, stream->volume,
                             stream->volume_channels, stream->mute);
        if (dxa_convert(s->f32, DXA_FORMAT_FLOAT32LE, s->raw, stream->format,
                        (size_t)count * (size_t)stream->channels) != DXA_OK) {
            return 0;
        }
        int pushed = dxa_ring_push(&stream->ring, s->raw, count);
        if (pushed <= 0) return 0;
        stream->position += (long long)pushed;
        return 1;
    }
    prepare_resampler(stream, s->config.sample_rate, stream->rate);
    uint32_t capacity = writable < DXA_MAX_PERIOD_FRAMES ? writable : DXA_MAX_PERIOD_FRAMES;
    if (capacity == 0) return 0;
    int out = dxa_resample(&stream->resampler, stereo, frames, s->resample_out, capacity);
    if (out <= 0) return 0;
    uint32_t count = (uint32_t)out;
    dxa_mix_from_stereo(s->f32, stream->channels, s->resample_out, count);
    dxa_mix_apply_volume(s->f32, count, stream->channels, stream->volume,
                         stream->volume_channels, stream->mute);
    if (dxa_convert(s->f32, DXA_FORMAT_FLOAT32LE, s->raw, stream->format,
                    (size_t)count * (size_t)stream->channels) != DXA_OK) {
        return 0;
    }
    int pushed = dxa_ring_push(&stream->ring, s->raw, count);
    if (pushed <= 0) return 0;
    stream->position += (long long)pushed;
    if (!stream->resampled) {
        stream->resampled = 1;
        s->resample_count++;
    }
    return 1;
}
static int process_capture_locked(dxa_state *s, uint32_t period)
{
    if (!need_capture_locked(s)) return 0;
    uint32_t frames = 0;
    if (s->pcm_cap != NULL) {
        int ready = dxa_alsa_pcm_wait(s->pcm_cap, 0);
        if (ready < 0) {
            recover_pcm(s, DXA_DIRECTION_CAPTURE, ready);
            return 1;
        }
        if (ready > 0) {
            int read = dxa_alsa_pcm_read(s->pcm_cap, s->stereo, period, 2);
            if (read < 0) {
                recover_pcm(s, DXA_DIRECTION_CAPTURE, read);
                return 1;
            }
            frames = (uint32_t)read;
        }
    } else {
        dxa_none_read(s, s->stereo, period);
        frames = period;
    }
    if (frames == 0) return 0;
    apply_device_volume_locked(s, DXA_DIRECTION_CAPTURE, s->stereo, frames);
    if (s->pcm_cap != NULL) {
        float peaks[2];
        dxa_mix_stereo_peaks(s->stereo, frames, peaks);
        s->levels[2] = clamp_peak(peaks[0]);
        s->levels[3] = clamp_peak(peaks[1]);
    }
    int changed = 1;
    for (uint32_t i = 0; i < DXA_MAX_STREAMS; i++) {
        dxa_stream *stream = &s->streams[i];
        if (!stream->used || stream->direction != DXA_DIRECTION_CAPTURE) continue;
        if (stream->draining && dxa_ring_readable(&stream->ring) == 0 &&
            (!stream->started || stream->corked)) {
            complete_drain(s, stream);
            continue;
        }
        if (!stream->started || stream->corked) continue;
        if (push_capture_stream(s, stream, s->stereo, frames)) {
            stream->latency_us = stream_latency_us(stream, &s->config);
            maybe_position_event(s, stream);
        }
        if (stream->draining && dxa_ring_readable(&stream->ring) == 0) complete_drain(s, stream);
    }
    return changed;
}
static int any_active_stream_locked(const dxa_state *s, int direction)
{
    for (uint32_t i = 0; i < DXA_MAX_STREAMS; i++) {
        const dxa_stream *stream = &s->streams[i];
        if (!stream->used || stream->direction != direction) continue;
        if (stream->started && !stream->corked) return 1;
    }
    return 0;
}
static int suspend_idle_locked(dxa_state *s)
{
    long long timeout = s->config.suspend_timeout_ms;
    if (timeout <= 0) return 0;
    long long now = dxa_now_ms();
    int changed = 0;
    if (s->pcm_play != NULL) {
        if (any_active_stream_locked(s, DXA_DIRECTION_PLAYBACK)) {
            s->last_play_activity_ms = now;
        } else if (now - s->last_play_activity_ms >= timeout) {
            dxa_engine_close_pcm_locked(s, DXA_DIRECTION_PLAYBACK);
            for (uint32_t i = 0; i < s->device_count && i < DXA_MAX_DEVICES; i++) {
                if (s->devices[i].direction == DXA_DIRECTION_PLAYBACK) s->devices[i].suspended = 1;
            }
            dxa_event_push(s, DXA_EV_STATUS, 0, DXA_DIRECTION_PLAYBACK, 1, 0);
            changed = 1;
        }
    }
    if (s->pcm_cap != NULL) {
        if (any_active_stream_locked(s, DXA_DIRECTION_CAPTURE)) {
            s->last_cap_activity_ms = now;
        } else if (now - s->last_cap_activity_ms >= timeout) {
            dxa_engine_close_pcm_locked(s, DXA_DIRECTION_CAPTURE);
            for (uint32_t i = 0; i < s->device_count && i < DXA_MAX_DEVICES; i++) {
                if (s->devices[i].direction == DXA_DIRECTION_CAPTURE) s->devices[i].suspended = 1;
            }
            dxa_event_push(s, DXA_EV_STATUS, 0, DXA_DIRECTION_CAPTURE, 1, 0);
            changed = 1;
        }
    }
    return changed;
}
void dxa_worker_tick_locked(dxa_state *s)
{
    if (s == NULL) return;
    uint32_t period = (uint32_t)s->config.period_frames;
    if (period == 0 || period > DXA_MAX_PERIOD_FRAMES) period = DXA_MAX_PERIOD_FRAMES;
    int changed = process_playback_locked(s, period);
    changed |= process_capture_locked(s, period);
    changed |= suspend_idle_locked(s);
    if (changed) dxa_bump_version(s);
}
static int try_realtime(dxa_state *s)
{
    struct sched_param param;
    memset(&param, 0, sizeof(param));
    param.sched_priority = s->config.pro_audio ? 80 : 40;
    return pthread_setschedparam(pthread_self(), SCHED_FIFO, &param) == 0;
}
static void *worker_main(void *arg)
{
    dxa_state *s = arg;
    int realtime = try_realtime(s);
    pthread_mutex_lock(&s->lock);
    if (realtime && s->running) s->rt_enabled = 1;
    while (s->running) {
        if (s->dirty) s->dirty = 0;
        long long now = dxa_now_ms();
        if (now - s->last_scan_ms >= 2000) {
            s->last_scan_ms = now;
            dxa_device_rescan_locked(s);
        }
        dxa_worker_tick_locked(s);
        if (!s->running) break;
        if (s->dirty) continue;
        struct timespec deadline;
        clock_gettime(CLOCK_REALTIME, &deadline);
        deadline.tv_nsec += 20000000L;
        if (deadline.tv_nsec >= 1000000000L) {
            deadline.tv_sec += 1;
            deadline.tv_nsec -= 1000000000L;
        }
        int result = pthread_cond_timedwait(&s->cond, &s->lock, &deadline);
        (void)result;
    }
    pthread_mutex_unlock(&s->lock);
    return NULL;
}
int dxa_worker_start(dxa_state *s)
{
    if (s == NULL) return DXA_ERR;
    long long now = dxa_now_ms();
    s->last_play_activity_ms = now;
    s->last_cap_activity_ms = now;
    s->last_scan_ms = now;
    int result = pthread_create(&s->worker, NULL, worker_main, s);
    if (result != 0) {
        dxa_set_error_locked(s, "cannot start audio worker thread");
        return DXA_ERR;
    }
    s->worker_started = 1;
    return DXA_OK;
}
