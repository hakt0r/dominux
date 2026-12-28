#include "audio_internal.h"

#include <string.h>

int dxa_engine_start_stream_locked(dxa_state *s, dxa_stream *stream)
{
    if (s == NULL || stream == NULL) return DXA_ERR;
    stream->started = 1;
    stream->corked = 0;
    stream->draining = 0;
    stream->drained = 0;
    dxa_activity_mark_locked(s, stream->direction);
    const char *target = stream->target[0] != '\0'
                             ? stream->target
                             : (stream->direction == DXA_DIRECTION_PLAYBACK ? s->default_sink : s->default_source);
    if (target[0] == '\0') return DXA_OK;
    dxa_device *device = dxa_device_find_target_locked(s, target, stream->direction);
    if (device == NULL) return DXA_OK;
    if (device->suspended) {
        device->suspended = 0;
        dxa_event_push(s, DXA_EV_STATUS, device->id, stream->direction, 0, 0);
    }
    if (!s->alsa_loaded || s->alsa_ctx == NULL) return DXA_OK;
    void **slot = stream->direction == DXA_DIRECTION_PLAYBACK ? &s->pcm_play : &s->pcm_cap;
    if (*slot != NULL) return DXA_OK;
    char err[DXA_TEXT] = "";
    void *pcm = dxa_alsa_pcm_open(s->alsa_ctx, stream->direction == DXA_DIRECTION_CAPTURE, device->hw,
                                  (unsigned)s->config.sample_rate, 2, (unsigned)s->config.period_frames,
                                  (unsigned)s->config.periods, err, sizeof(err));
    if (pcm != NULL) {
        *slot = pcm;
        int actual = (int)dxa_alsa_pcm_period(pcm);
        if (stream->direction == DXA_DIRECTION_CAPTURE)
            s->pcm_period_cap = actual;
        else
            s->pcm_period_play = actual;
    } else if (err[0] != '\0')
        dxa_set_error_locked(s, "%s", err);
    return DXA_OK;
}

void dxa_engine_close_pcm_locked(dxa_state *s, int direction)
{
    if (s == NULL) return;
    void **slot = direction == DXA_DIRECTION_CAPTURE ? &s->pcm_cap : &s->pcm_play;
    if (*slot != NULL) {
        dxa_alsa_pcm_close(*slot);
        *slot = NULL;
    }
}

void dxa_engine_close(dxa_state *s)
{
    if (s == NULL) return;
    for (uint32_t i = 0; i < DXA_MAX_STREAMS; i++) {
        if (!s->streams[i].used) continue;
        dxa_ring_close(&s->streams[i].ring);
        memset(&s->streams[i], 0, sizeof(s->streams[i]));
        s->streams[i].ring.fd = -1;
    }
    dxa_engine_close_pcm_locked(s, DXA_DIRECTION_PLAYBACK);
    dxa_engine_close_pcm_locked(s, DXA_DIRECTION_CAPTURE);
    dxa_alsa_unload(s);
    s->alsa_loaded = 0;
}
