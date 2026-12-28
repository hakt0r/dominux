#define _POSIX_C_SOURCE 200809L
#include "audio_alsa.h"

#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void set_error(char *err, size_t errcap, const char *fmt, ...)
{
    if (err == NULL || errcap == 0 || fmt == NULL) return;
    va_list args;
    va_start(args, fmt);
    vsnprintf(err, errcap, fmt, args);
    va_end(args);
}

static const char *api_error(const dxa_alsa_api *api, int code)
{
    if (api != NULL && api->strerror != NULL) {
        const char *text = api->strerror(code);
        if (text != NULL) return text;
    }
    return "error";
}

static int bind_api(void *handle, dxa_alsa_api *api, char *err, size_t errcap)
{
#define BIND(field, symbol)                                                                                            \
    do {                                                                                                               \
        if (dxa_dl_bind(handle, symbol, (void **)&api->field) != DXA_OK) {                                             \
            set_error(err, errcap, "libasound.so.2 missing symbol %s", symbol);                                        \
            return DXA_ERR;                                                                                            \
        }                                                                                                              \
    } while (0)
    BIND(open, "snd_pcm_open");
    BIND(close, "snd_pcm_close");
    BIND(hw_params_malloc, "snd_pcm_hw_params_malloc");
    BIND(hw_params_free, "snd_pcm_hw_params_free");
    BIND(hw_params_any, "snd_pcm_hw_params_any");
    BIND(hw_params_current, "snd_pcm_hw_params_current");
    BIND(hw_params_set_access, "snd_pcm_hw_params_set_access");
    BIND(hw_params_set_format, "snd_pcm_hw_params_set_format");
    BIND(hw_params_set_channels, "snd_pcm_hw_params_set_channels");
    BIND(hw_params_set_rate_near, "snd_pcm_hw_params_set_rate_near");
    BIND(hw_params_test_format, "snd_pcm_hw_params_test_format");
    BIND(hw_params_set_period_size_near, "snd_pcm_hw_params_set_period_size_near");
    BIND(hw_params_set_buffer_size_near, "snd_pcm_hw_params_set_buffer_size_near");
    BIND(hw_params, "snd_pcm_hw_params");
    BIND(sw_params_malloc, "snd_pcm_sw_params_malloc");
    BIND(sw_params_free, "snd_pcm_sw_params_free");
    BIND(sw_params_current, "snd_pcm_sw_params_current");
    BIND(sw_params_set_start_threshold, "snd_pcm_sw_params_set_start_threshold");
    BIND(sw_params_set_avail_min, "snd_pcm_sw_params_set_avail_min");
    BIND(sw_params, "snd_pcm_sw_params");
    BIND(prepare, "snd_pcm_prepare");
    BIND(start, "snd_pcm_start");
    BIND(drop, "snd_pcm_drop");
    BIND(drain, "snd_pcm_drain");
    BIND(mmap_begin, "snd_pcm_mmap_begin");
    BIND(mmap_commit, "snd_pcm_mmap_commit");
    BIND(avail_update, "snd_pcm_avail_update");
    BIND(delay, "snd_pcm_delay");
    BIND(status_malloc, "snd_pcm_status_malloc");
    BIND(status_free, "snd_pcm_status_free");
    BIND(status, "snd_pcm_status");
    BIND(status_get_state, "snd_pcm_status_get_state");
    BIND(status_get_delay, "snd_pcm_status_get_delay");
    BIND(status_get_htstamp, "snd_pcm_status_get_htstamp");
    BIND(recover, "snd_pcm_recover");
    BIND(wait, "snd_pcm_wait");
    BIND(poll_descriptors, "snd_pcm_poll_descriptors");
    BIND(strerror, "snd_strerror");
#undef BIND
    (void)dxa_dl_bind(handle, "snd_pcm_hw_params_get_period_size_min", (void **)&api->hw_params_get_period_size_min);
    (void)dxa_dl_bind(handle, "snd_pcm_hw_params_get_period_size", (void **)&api->hw_params_get_period_size);
    (void)dxa_dl_bind(handle, "snd_pcm_hw_params_get_buffer_size", (void **)&api->hw_params_get_buffer_size);
    return DXA_OK;
}

int dxa_alsa_load(dxa_state *s)
{
    if (s == NULL) return DXA_ERR;
    if (s->alsa_ctx != NULL) return DXA_OK;
    const char *disabled = getenv("DXA_NO_ALSA");
    if (disabled != NULL && disabled[0] != '\0' && strcmp(disabled, "0") != 0) {
        dxa_copy_text(s->error, sizeof(s->error), "ALSA disabled by DXA_NO_ALSA");
        dxa_copy_text(s->status, sizeof(s->status), "degraded: ALSA disabled");
        return DXA_NO_LIB;
    }
    const char *const candidates[] = {"libasound.so.2", NULL};
    char err[DXA_TEXT] = "";
    void *handle = dxa_dl_open(candidates, err, sizeof(err));
    if (handle == NULL) {
        dxa_copy_text(s->error, sizeof(s->error), err[0] != '\0' ? err : "libasound.so.2 not available");
        dxa_copy_text(s->status, sizeof(s->status), "degraded: no ALSA library");
        return DXA_NO_LIB;
    }
    dxa_alsa_ctx *ctx = calloc(1, sizeof(*ctx));
    if (ctx == NULL) {
        dxa_dl_close(handle);
        dxa_copy_text(s->error, sizeof(s->error), "out of memory loading libasound");
        dxa_copy_text(s->status, sizeof(s->status), "degraded: ALSA load failed");
        return DXA_ERR;
    }
    ctx->handle = handle;
    if (bind_api(handle, &ctx->api, err, sizeof(err)) != DXA_OK) {
        free(ctx);
        dxa_dl_close(handle);
        dxa_copy_text(s->error, sizeof(s->error), err[0] != '\0' ? err : "libasound.so.2 is missing symbols");
        dxa_copy_text(s->status, sizeof(s->status), "degraded: ALSA symbols missing");
        return DXA_NO_LIB;
    }
    s->alsa_ctx = ctx;
    dxa_copy_text(s->error, sizeof(s->error), "");
    dxa_copy_text(s->status, sizeof(s->status), "alsa ready");
    return DXA_OK;
}

void dxa_alsa_unload(dxa_state *s)
{
    if (s == NULL || s->alsa_ctx == NULL) return;
    dxa_alsa_ctx *ctx = s->alsa_ctx;
    dxa_dl_close(ctx->handle);
    free(ctx);
    s->alsa_ctx = NULL;
}

void *dxa_alsa_pcm_open(void *vctx, int capture, const char *hw_name, unsigned rate, unsigned channels,
                        unsigned period_frames, unsigned periods, char *err, size_t errcap)
{
    dxa_alsa_ctx *ctx = vctx;

    if (ctx == NULL || hw_name == NULL || hw_name[0] == '\0') {
        set_error(err, errcap, "invalid ALSA PCM request");
        return NULL;
    }
    if (rate == 0) rate = DXA_DEFAULT_RATE;
    if (channels == 0) channels = 2;
    if (period_frames < DXA_MIN_PERIOD_FRAMES) period_frames = DXA_MIN_PERIOD_FRAMES;
    if (period_frames > DXA_MAX_PERIOD_FRAMES) period_frames = DXA_MAX_PERIOD_FRAMES;
    if (periods == 0) periods = DXA_DEFAULT_PERIODS;
    dxa_alsa_pcm *pcm = calloc(1, sizeof(*pcm));
    if (pcm == NULL) {
        set_error(err, errcap, "out of memory");
        return NULL;
    }
    pcm->ctx = ctx;
    pcm->capture = capture ? 1 : 0;
    pcm->channels = channels;
    pcm->rate = rate;
    pcm->period_frames = period_frames;
    const dxa_alsa_api *api = &ctx->api;
    int result = api->open(&pcm->handle, hw_name, capture ? 1 : 0, 1);
    if (result < 0) {
        set_error(err, errcap, "snd_pcm_open(%s): %s", hw_name, api_error(api, result));
        free(pcm);
        return NULL;
    }
    dxa_hw_params *hw = NULL;
    dxa_sw_params *sw = NULL;
    result = api->hw_params_malloc(&hw);
    if (result < 0) {
        set_error(err, errcap, "snd_pcm_hw_params_malloc: %s", api_error(api, result));
        goto fail;
    }
    result = api->hw_params_any(pcm->handle, hw);
    if (result >= 0) result = api->hw_params_set_access(pcm->handle, hw, 0);
    if (result >= 0) result = api->hw_params_test_format(pcm->handle, hw, 14);
    if (result >= 0) result = api->hw_params_set_format(pcm->handle, hw, 14);
    if (result >= 0) result = api->hw_params_set_channels(pcm->handle, hw, channels);
    int direction = 0;
    if (result >= 0) result = api->hw_params_set_rate_near(pcm->handle, hw, &rate, &direction);
    dxa_uframes min_period = 0;
    direction = 0;
    if (result >= 0 && api->hw_params_get_period_size_min != NULL) {
        if (api->hw_params_get_period_size_min(hw, &min_period, &direction) == 0 && min_period > period_frames)
            period_frames = (unsigned)min_period;
    }
    pcm->min_period_frames = (unsigned)min_period;
    dxa_uframes period = period_frames;
    direction = 0;
    if (result >= 0) result = api->hw_params_set_period_size_near(pcm->handle, hw, &period, &direction);
    if (result >= 0 && api->hw_params_get_period_size != NULL) {
        dxa_uframes actual = 0;
        if (api->hw_params_get_period_size(hw, &actual, &direction) == 0 && actual > 0) period = actual;
    }
    dxa_uframes buffer = period * periods;
    if (result >= 0) result = api->hw_params_set_buffer_size_near(pcm->handle, hw, &buffer);
    if (result >= 0) result = api->hw_params(pcm->handle, hw);
    if (result < 0) {
        set_error(err, errcap, "ALSA hw_params: %s", api_error(api, result));
        goto fail;
    }
    if (api->hw_params_get_period_size != NULL) {
        dxa_uframes actual = 0;
        if (api->hw_params_get_period_size(hw, &actual, &direction) == 0 && actual > 0) period = actual;
    }
    if (api->hw_params_get_buffer_size != NULL) {
        dxa_uframes actual = 0;
        if (api->hw_params_get_buffer_size(hw, &actual) == 0) pcm->buffer_frames = (unsigned)actual;
    }
    (void)api->hw_params_current(pcm->handle, hw);
    api->hw_params_free(hw);
    hw = NULL;
    result = api->sw_params_malloc(&sw);
    if (result < 0) {
        set_error(err, errcap, "snd_pcm_sw_params_malloc: %s", api_error(api, result));
        goto fail;
    }
    result = api->sw_params_current(pcm->handle, sw);
    if (result >= 0) result = api->sw_params_set_start_threshold(pcm->handle, sw, period);
    if (result >= 0) result = api->sw_params_set_avail_min(pcm->handle, sw, period);
    if (result >= 0) result = api->sw_params(pcm->handle, sw);
    if (result < 0) {
        set_error(err, errcap, "ALSA sw_params: %s", api_error(api, result));
        goto fail;
    }
    api->sw_params_free(sw);
    sw = NULL;
    result = api->prepare(pcm->handle);
    if (result < 0) {
        set_error(err, errcap, "snd_pcm_prepare: %s", api_error(api, result));
        goto fail;
    }
    pcm->rate = rate;
    pcm->period_frames = (unsigned)period;
    if (pcm->buffer_frames == 0) pcm->buffer_frames = (unsigned)(period * periods);
    if (capture) {
        result = api->start(pcm->handle);
        if (result < 0) {
            set_error(err, errcap, "snd_pcm_start: %s", api_error(api, result));
            goto fail;
        }
    }
    return pcm;
fail:
    if (hw != NULL) api->hw_params_free(hw);
    if (sw != NULL) api->sw_params_free(sw);
    if (pcm->handle != NULL) api->close(pcm->handle);
    free(pcm);
    return NULL;
}

unsigned dxa_alsa_pcm_period(void *vpcm)
{
    dxa_alsa_pcm *pcm = vpcm;

    return pcm != NULL ? pcm->period_frames : 0;
}

void dxa_alsa_pcm_close(void *vpcm)
{
    dxa_alsa_pcm *pcm = vpcm;

    if (pcm == NULL) return;
    if (pcm->ctx != NULL && pcm->handle != NULL) {
        const dxa_alsa_api *api = &pcm->ctx->api;
        (void)api->drop(pcm->handle);
        (void)api->close(pcm->handle);
    }
    free(pcm);
}
