#include "audio_internal.h"

#include <errno.h>
#include <limits.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void set_err(char *err, size_t errcap, const char *fmt, ...)
{
    if (err == NULL || errcap == 0 || fmt == NULL) return;
    va_list args;
    va_start(args, fmt);
    vsnprintf(err, errcap, fmt, args);
    va_end(args);
}

static const char *skip_space(const char *p)
{
    while (p != NULL && (*p == ' ' || *p == '\t' || *p == '\n' || *p == '\r'))
        p++;
    return p;
}

static const char *find_value(const char *json, const char *key)
{
    char pattern[64];

    snprintf(pattern, sizeof(pattern), "\"%s\"", key);
    const char *p = strstr(json, pattern);
    if (p == NULL) return NULL;
    p += strlen(pattern);
    p = skip_space(p);
    if (p == NULL || *p != ':') return NULL;
    p = skip_space(p + 1);
    return p;
}

static int parse_int(const char *value, int *out)
{
    if (value == NULL) return 0;
    errno = 0;
    char *end = NULL;
    long parsed = strtol(value, &end, 10);
    if (end == value || errno == ERANGE || parsed < INT_MIN || parsed > INT_MAX) return DXA_ERR;
    *out = (int)parsed;
    return 1;
}

static int parse_bool(const char *value, int *out)
{
    if (value == NULL) return 0;
    if (strncmp(value, "true", 4) == 0) {
        *out = 1;
        return 1;
    }
    if (strncmp(value, "false", 5) == 0) {
        *out = 0;
        return 1;
    }
    return DXA_ERR;
}

static int parse_string(const char *value, char *out, size_t cap)
{
    if (value == NULL) return 0;
    if (*value != '"' || out == NULL || cap == 0) return DXA_ERR;
    value++;
    size_t length = 0;
    while (*value != '\0' && *value != '"') {
        if (*value == '\\' || length + 1 >= cap) return DXA_ERR;
        out[length++] = *value++;
    }
    if (*value != '"') return DXA_ERR;
    out[length] = '\0';
    return 1;
}

static int preset_valid(const char *name)
{
    return strcmp(name, "low") == 0 || strcmp(name, "normal") == 0 || strcmp(name, "relaxed") == 0 ||
           strcmp(name, "pro-audio") == 0;
}

static int preset_frames(const char *name)
{
    if (strcmp(name, "low") == 0 || strcmp(name, "pro-audio") == 0) return 64;
    if (strcmp(name, "relaxed") == 0) return 256;
    return 128;
}

static int parse_bool_key(const char *json, const char *key, int *target, char *err, size_t errcap)
{
    int value = 0;
    int status = parse_bool(find_value(json, key), &value);

    if (status == DXA_ERR) {
        set_err(err, errcap, "invalid %s", key);
        return DXA_ERR;
    }
    if (status == 1) *target = value;
    return DXA_OK;
}

static int parse_text_key(const char *json, const char *key, char *out, size_t cap, char *err, size_t errcap)
{
    int status = parse_string(find_value(json, key), out, cap);

    if (status == DXA_ERR) {
        set_err(err, errcap, "invalid %s", key);
        return DXA_ERR;
    }
    return DXA_OK;
}

static int apply_int_key(const char *json, const char *key, int *target, int min, int max, char *err, size_t errcap)
{
    int parsed = 0;
    int status = parse_int(find_value(json, key), &parsed);

    if (status == DXA_ERR) {
        set_err(err, errcap, "invalid %s", key);
        return DXA_ERR;
    }
    if (status == 0) return DXA_OK;
    if (parsed < min || parsed > max) {
        set_err(err, errcap, "%s out of range", key);
        return DXA_ERR;
    }
    *target = parsed;
    return DXA_OK;
}

int dxa_json_config(const char *text, dxa_config *config, char *err, size_t errcap)
{
    if (config == NULL) return DXA_ERR;
    if (err != NULL && errcap > 0) err[0] = '\0';
    memset(config, 0, sizeof(*config));
    config->sample_rate = DXA_DEFAULT_RATE;
    config->period_frames = DXA_DEFAULT_PERIOD_FRAMES;
    config->periods = DXA_DEFAULT_PERIODS;
    config->suspend_timeout_ms = 5000;
    config->flat_volumes = 0;
    config->mlock = 0;
    config->pro_audio = 0;
    config->min_period_frames = DXA_MIN_PERIOD_FRAMES;
    dxa_copy_text(config->latency_preset, sizeof(config->latency_preset), "normal");
    if (text == NULL) return DXA_OK;
    const char *start = skip_space(text);
    if (start == NULL || *start == '\0') return DXA_OK;
    if (*start != '{') {
        set_err(err, errcap, "config must be a JSON object");
        return DXA_ERR;
    }
    if (apply_int_key(text, "sample_rate", &config->sample_rate, DXA_MIN_RATE, DXA_MAX_RATE, err, errcap) != DXA_OK)
        return DXA_ERR;
    if (apply_int_key(text, "suspend_timeout_ms", &config->suspend_timeout_ms, 0, 3600000, err, errcap) != DXA_OK)
        return DXA_ERR;
    if (parse_bool_key(text, "flat_volumes", &config->flat_volumes, err, errcap) != DXA_OK) return DXA_ERR;
    if (parse_bool_key(text, "mlock", &config->mlock, err, errcap) != DXA_OK) return DXA_ERR;
    if (parse_bool_key(text, "pro_audio", &config->pro_audio, err, errcap) != DXA_OK) return DXA_ERR;
    if (parse_text_key(text, "sysfs_root", config->sysfs_root, sizeof(config->sysfs_root), err, errcap) != DXA_OK)
        return DXA_ERR;
    if (parse_text_key(text, "proc_root", config->proc_root, sizeof(config->proc_root), err, errcap) != DXA_OK)
        return DXA_ERR;
    char preset[16];
    int status = parse_string(find_value(text, "latency_preset"), preset, sizeof(preset));
    if (status == DXA_ERR) {
        set_err(err, errcap, "invalid latency_preset");
        return DXA_ERR;
    }
    if (status == 1) {
        if (!preset_valid(preset)) {
            set_err(err, errcap, "latency_preset must be low, normal, relaxed or pro-audio");
            return DXA_ERR;
        }
        dxa_copy_text(config->latency_preset, sizeof(config->latency_preset), preset);
        config->period_frames = preset_frames(preset);
    }
    if (config->pro_audio) {
        config->period_frames = 64;
        config->periods = 2;
    }
    int period_override = 0;
    if (apply_int_key(text, "period_frames", &period_override, DXA_MIN_PERIOD_FRAMES, DXA_MAX_PERIOD_FRAMES, err,
                      errcap) != DXA_OK)
        return DXA_ERR;
    if (period_override > 0) config->period_frames = period_override;
    int periods_override = 0;
    if (apply_int_key(text, "periods", &periods_override, 2, 16, err, errcap) != DXA_OK) return DXA_ERR;
    if (periods_override > 0) config->periods = periods_override;
    return DXA_OK;
}

typedef struct {
    char *buf;
    size_t cap;
    size_t len;
    int overflow;
} dxa_writer;

static void writer_printf(dxa_writer *w, const char *fmt, ...)
{
    if (w->overflow) return;
    if (w->len >= w->cap) {
        w->overflow = 1;
        return;
    }
    va_list args;
    va_start(args, fmt);
    int written = vsnprintf(w->buf + w->len, w->cap - w->len, fmt, args);
    va_end(args);
    if (written < 0) {
        w->overflow = 1;
        return;
    }
    if ((size_t)written >= w->cap - w->len) {
        w->len = w->cap - 1;
        w->overflow = 1;
        return;
    }
    w->len += (size_t)written;
}

static void writer_string(dxa_writer *w, const char *text)
{
    if (text == NULL) text = "";
    writer_printf(w, "\"");
    for (const unsigned char *p = (const unsigned char *)text; *p != '\0'; p++) {
        unsigned char c = *p;
        if (c == '"' || c == '\\')
            writer_printf(w, "\\%c", (char)c);
        else if (c == '\n')
            writer_printf(w, "\\n");
        else if (c == '\r')
            writer_printf(w, "\\r");
        else if (c == '\t')
            writer_printf(w, "\\t");
        else if (c < 0x20)
            writer_printf(w, "\\u%04x", (unsigned)c);
        else
            writer_printf(w, "%c", (char)c);
    }
    writer_printf(w, "\"");
}

static void writer_volume(dxa_writer *w, const float *volume, int channels)
{
    writer_printf(w, "[");
    int count = channels;
    if (count < 0) count = 0;
    if (count > DXA_MAX_CHANNELS) count = DXA_MAX_CHANNELS;
    for (int i = 0; i < count; i++) {
        if (i > 0) writer_printf(w, ",");
        float value = volume[i];
        if (value != value) value = 0.0f;
        writer_printf(w, "%.4f", (double)value);
    }
    writer_printf(w, "]");
}

static void writer_device_profiles(dxa_writer *w, const dxa_device *device)
{
    writer_printf(w, ",\"profiles\":[{\"index\":0,\"name\":\"off\",\"description\":\"Off\","
                     "\"priority\":0,\"available\":2},{\"index\":1,\"name\":\"analog-stereo\","
                     "\"description\":\"Analog Stereo\",\"priority\":100,\"available\":2}");
    if (device->hdmi) {
        writer_printf(w, ",{\"index\":2,\"name\":\"hdmi-stereo\",\"description\":\"Digital Stereo (HDMI)\","
                         "\"priority\":200,\"available\":2}");
    }
    writer_printf(w, "],\"ports\":[{\"index\":0,\"direction\":%d,\"device\":%u,\"name\":",
                  device->direction == DXA_DIRECTION_PLAYBACK ? 1 : 0, (unsigned)device->id);
    int playback = device->direction == DXA_DIRECTION_PLAYBACK;
    writer_string(w, playback ? "[Out] Speaker" : "[In] Microphone");
    writer_printf(w, ",\"description\":");
    writer_string(w, playback ? "Speaker" : "Microphone");
    writer_printf(w, ",\"priority\":100,\"available\":%d,\"active\":%s}", device->port_available ? 2 : 1,
                  device->port == 0 ? "true" : "false");
    if (device->hdmi) {
        writer_printf(w, ",{\"index\":1,\"direction\":%d,\"device\":%u,\"name\":", playback ? 1 : 0,
                      (unsigned)device->id);
        writer_string(w, playback ? "[Out] HDMI Output" : "[In] HDMI Input");
        writer_printf(w, ",\"description\":");
        writer_string(w, playback ? "HDMI Output" : "HDMI Input");
        writer_printf(w, ",\"priority\":200,\"available\":2,\"active\":%s}", device->port == 1 ? "true" : "false");
    }
    writer_printf(w, "]");
}

static void writer_device(dxa_writer *w, const dxa_device *device)
{
    writer_printf(w, "{\"id\":%u,\"direction\":%d,\"name\":", (unsigned)device->id, device->direction);
    writer_string(w, device->name);
    writer_printf(w, ",\"description\":");
    writer_string(w, device->description);
    writer_printf(w, ",\"hw\":");
    writer_string(w, device->hw);
    writer_printf(w,
                  ",\"driver\":\"dominux-audio\",\"profile\":%d,\"port\":%d,\"mute\":%s,\"suspended\":%s,\"active\":%s,"
                  "\"channels\":%d,\"hdmi\":%s,\"jack\":%s,\"eld\":%s,\"volume\":",
                  device->profile, device->port, device->mute ? "true" : "false", device->suspended ? "true" : "false",
                  device->active ? "true" : "false", device->channels, device->hdmi ? "true" : "false",
                  device->jack ? "true" : "false", device->eld ? "true" : "false");
    writer_volume(w, device->volume, device->volume_channels);
    writer_device_profiles(w, device);
    writer_printf(w, "}");
}

static void writer_stream(dxa_writer *w, const dxa_stream *stream)
{
    writer_printf(w, "{\"id\":%u,\"direction\":%d,\"format\":%d,\"rate\":%d,\"channels\":%d,\"target\":",
                  (unsigned)stream->id, stream->direction, stream->format, stream->rate, stream->channels);
    writer_string(w, stream->target);
    writer_printf(w, ",\"volume\":");
    writer_volume(w, stream->volume, stream->volume_channels);
    writer_printf(w,
                  ",\"mute\":%s,\"started\":%s,\"corked\":%s,\"draining\":%s,\"drained\":%s,"
                  "\"position\":%lld,\"latency_us\":%lld,\"queued\":%u}",
                  stream->mute ? "true" : "false", stream->started ? "true" : "false",
                  stream->corked ? "true" : "false", stream->draining ? "true" : "false",
                  stream->drained ? "true" : "false", stream->position, stream->latency_us,
                  (unsigned)dxa_ring_readable(&stream->ring));
}

int dxa_json_snapshot(const dxa_state *s, char *out, size_t cap)
{
    if (s == NULL || out == NULL || cap == 0) return DXA_ERR;
    dxa_writer w = {out, cap, 0, 0};
    writer_printf(&w, "{\"abi\":%d,\"version\":%u,\"alsa\":%s,\"status\":", DXA_ABI_VERSION, (unsigned)s->version,
                  s->alsa_loaded ? "true" : "false");
    writer_string(&w, s->status);
    writer_printf(&w, ",\"error\":");
    writer_string(&w, s->error);
    writer_printf(&w,
                  ",\"config\":{\"sample_rate\":%d,\"period_frames\":%d,\"periods\":%d,"
                  "\"suspend_timeout_ms\":%d,\"flat_volumes\":%s,\"mlock\":%s,\"pro_audio\":%s,"
                  "\"min_period_frames\":%d,\"latency_preset\":",
                  s->config.sample_rate, s->config.period_frames, s->config.periods, s->config.suspend_timeout_ms,
                  s->config.flat_volumes ? "true" : "false", s->config.mlock ? "true" : "false",
                  s->config.pro_audio ? "true" : "false", s->config.min_period_frames);
    writer_string(&w, s->config.latency_preset);
    writer_printf(&w, "},\"default_sink\":");
    writer_string(&w, s->default_sink);
    writer_printf(&w, ",\"default_source\":");
    writer_string(&w, s->default_source);
    writer_printf(&w, ",\"devices\":[");
    for (uint32_t i = 0; i < s->device_count && i < DXA_MAX_DEVICES; i++) {
        if (i > 0) writer_printf(&w, ",");
        writer_device(&w, &s->devices[i]);
    }
    writer_printf(&w, "],\"streams\":[");
    int first = 1;
    for (uint32_t i = 0; i < DXA_MAX_STREAMS; i++) {
        if (!s->streams[i].used) continue;
        if (!first) writer_printf(&w, ",");
        first = 0;
        writer_stream(&w, &s->streams[i]);
    }
    writer_printf(&w,
                  "],\"levels\":[%.6f,%.6f,%.6f,%.6f],\"xruns\":%llu,\"underruns\":%llu,"
                  "\"overflows\":%llu,\"realtime\":%s,\"mlocked\":%s,\"resampled\":%d,"
                  "\"pcm_period\":%d,\"latency_us\":%lld,\"events\":%u}",
                  (double)s->levels[0], (double)s->levels[1], (double)s->levels[2], (double)s->levels[3],
                  (unsigned long long)s->xruns, (unsigned long long)s->underruns, (unsigned long long)s->overflows,
                  s->rt_enabled ? "true" : "false", s->mlock_enabled ? "true" : "false", s->resample_count,
                  s->pcm_period_play > 0 ? s->pcm_period_play : s->config.period_frames,
                  (long long)(s->config.period_frames > 0
                                  ? (long long)s->config.period_frames * 1000000LL /
                                        (s->config.sample_rate > 0 ? s->config.sample_rate : DXA_DEFAULT_RATE)
                                  : 0),
                  (unsigned)s->event_count);
    if (w.overflow || w.len >= w.cap) return DXA_ERR;
    out[w.len] = '\0';
    return (int)w.len;
}
