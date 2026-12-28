/*
 * audio_internal.h — shared state and hidden cross-file helpers.
 */
#ifndef DOMINUX_AUDIO_INTERNAL_H
#define DOMINUX_AUDIO_INTERNAL_H

#include "audio.h"

#include <pthread.h>
#include <stdatomic.h>
#include <stddef.h>
#include <stdint.h>

#define DXA_DEFAULT_RATE 48000
#define DXA_MIN_RATE 8000
#define DXA_MAX_RATE 192000
#define DXA_DEFAULT_PERIOD_FRAMES 1024
#define DXA_MAX_PERIOD_FRAMES 1024
#define DXA_MIN_PERIOD_FRAMES 16
#define DXA_RESAMPLE_TAPS 16
#define DXA_RESAMPLE_HIST (DXA_RESAMPLE_TAPS * 2)
#define DXA_DEFAULT_PERIODS 3
#define DXA_MAX_FRAME_BYTES (DXA_MAX_CHANNELS * 4)
#define DXA_MAX_DEVICES 16
#define DXA_MAX_STREAMS 64
#define DXA_MAX_RING_FRAMES 262144

typedef struct {
    int fd;
    uint8_t *map;
    size_t size;
    uint32_t frame_bytes;
    uint32_t frames;
    atomic_uint_fast64_t read_pos;
    atomic_uint_fast64_t write_pos;
} dxa_ring;

typedef struct {
    uint32_t id;
    int direction;
    char name[DXA_TEXT];
    char description[DXA_TEXT];
    char hw[DXA_TEXT];
    char card[64];
    int profile;
    int port;
    int active;
    int suspended;
    int mute;
    int channels;
    int hdmi;
    int jack;
    int eld;
    int port_available;
    float volume[DXA_MAX_CHANNELS];
    int volume_channels;
} dxa_device;

typedef struct {
    int channels;
    int src_rate;
    int dst_rate;
    double phase;
    float hist[DXA_RESAMPLE_HIST * DXA_MAX_CHANNELS];
} dxa_resampler;

typedef struct {
    uint32_t id;
    int used;
    int direction;
    int format;
    int rate;
    int channels;
    uint32_t ring_frames;
    dxa_ring ring;
    char target[DXA_TEXT];
    float volume[DXA_MAX_CHANNELS];
    int volume_channels;
    int mute;
    int started;
    int corked;
    int draining;
    int drained;
    long long position;
    long long latency_us;
    long long last_event_pos;
    int resampled;
    dxa_resampler resampler;
} dxa_stream;

typedef struct {
    int sample_rate;
    int period_frames;
    int periods;
    int suspend_timeout_ms;
    int flat_volumes;
    int mlock;
    int pro_audio;
    int min_period_frames;
    char latency_preset[16];
    char sysfs_root[256];
    char proc_root[256];
} dxa_config;

typedef struct {
    pthread_mutex_t lock;
    pthread_cond_t cond;
    int mutex_ready;
    int cond_ready;
    int initialized;
    int running;
    int worker_started;
    pthread_t worker;
    int event_fd;
    uint32_t version;
    uint32_t last_snapshot;
    int dirty;
    int alsa_loaded;
    void *alsa_ctx;
    void *pcm_play;
    void *pcm_cap;
    char error[DXA_TEXT];
    char status[DXA_TEXT];
    dxa_config config;
    char default_sink[DXA_TEXT];
    char default_source[DXA_TEXT];
    dxa_device devices[DXA_MAX_DEVICES];
    uint32_t device_count;
    uint32_t next_device_id;
    dxa_stream streams[DXA_MAX_STREAMS];
    uint32_t next_stream_id;
    dxa_event events[DXA_MAX_EVENTS];
    uint32_t event_head;
    uint32_t event_tail;
    uint32_t event_count;
    uint64_t xruns;
    uint64_t underruns;
    uint64_t overflows;
    int rt_enabled;
    int mlock_enabled;
    int pcm_period_play;
    int pcm_period_cap;
    int resample_count;
    long long last_play_activity_ms;
    long long last_cap_activity_ms;
    long long last_scan_ms;
    float levels[4];
    uint8_t raw[DXA_MAX_PERIOD_FRAMES * DXA_MAX_FRAME_BYTES];
    float f32[DXA_MAX_PERIOD_FRAMES * DXA_MAX_CHANNELS];
    float stereo[DXA_MAX_PERIOD_FRAMES * 2];
    float stream_stereo[DXA_MAX_PERIOD_FRAMES * 2];
    float resample_out[DXA_MAX_PERIOD_FRAMES * 2];
    char json[DXA_SNAPSHOT_MAX];
} dxa_state;

extern dxa_state dxa_global;

/* state helpers (audio.c), caller holds s->lock unless noted */
void dxa_copy_text(char *dest, size_t cap, const char *src);
void dxa_set_error_locked(dxa_state *s, const char *fmt, ...);
void dxa_bump_version(dxa_state *s);
void dxa_event_push(dxa_state *s, int32_t kind, uint32_t id, int64_t a, int64_t b, uint32_t flags);
void dxa_signal_worker(dxa_state *s);
dxa_stream *dxa_stream_find_locked(dxa_state *s, uint32_t id);
int dxa_valid_volume(const float *linear, int channels);

/* audio_ring.c */
int dxa_ring_open(dxa_ring *ring, uint32_t frame_bytes, uint32_t frames);
int dxa_ring_attach(dxa_ring *ring, uint32_t frame_bytes, int fd, long long size);
void dxa_ring_close(dxa_ring *ring);
void dxa_ring_flush(dxa_ring *ring);
int dxa_ring_push(dxa_ring *ring, const void *data, uint32_t frames);
int dxa_ring_push_zeros(dxa_ring *ring, uint32_t frames);
int dxa_ring_pull(dxa_ring *ring, void *data, uint32_t frames);
uint32_t dxa_ring_readable(const dxa_ring *ring);
uint32_t dxa_ring_writable(const dxa_ring *ring);

/* audio_convert.c */
int dxa_format_bytes(int format);
int dxa_convert(const void *src, int src_fmt, void *dst, int dst_fmt, size_t samples);
void dxa_resampler_reset(dxa_resampler *r, int channels, int src_rate, int dst_rate);
int dxa_resample(dxa_resampler *r, const float *in, uint32_t in_frames, float *out, uint32_t out_cap);

/* audio_mix.c */
void dxa_mix_clear(float *buf, size_t samples);
void dxa_mix_apply_volume(float *buf, size_t frames, int channels, const float *volume,
                          int volume_channels, int mute);
void dxa_mix_stereo_add(float *dst, const float *src, size_t frames, int src_channels);
void dxa_mix_from_stereo(float *dst, int dst_channels, const float *src, size_t frames);
void dxa_mix_stereo_peaks(const float *stereo, size_t frames, float peaks[2]);

/* audio_load.c */
void *dxa_dl_open(const char *const *candidates, char *err, size_t errcap);
int dxa_dl_bind(void *handle, const char *name, void **target);
void dxa_dl_close(void *handle);

/* audio_alsa.c */
int dxa_alsa_load(dxa_state *s);
unsigned dxa_alsa_pcm_period(void *pcm);
void dxa_alsa_unload(dxa_state *s);
void *dxa_alsa_pcm_open(void *ctx, int capture, const char *hw_name, unsigned rate,
                        unsigned channels, unsigned period_frames, unsigned periods,
                        char *err, size_t errcap);
void dxa_alsa_pcm_close(void *pcm);
int dxa_alsa_pcm_write(void *pcm, const float *buf, unsigned frames, unsigned channels);
int dxa_alsa_pcm_read(void *pcm, float *buf, unsigned frames, unsigned channels);
int dxa_alsa_pcm_wait(void *pcm, int timeout_ms);
int dxa_alsa_pcm_recover(void *pcm, int err);

/* audio_none.c */
int dxa_none_write(dxa_state *s, const float *stereo, size_t frames);
int dxa_none_read(dxa_state *s, float *stereo, size_t frames);

/* audio_device.c */
void dxa_device_rescan_locked(dxa_state *s);
void dxa_device_ensure_defaults_locked(dxa_state *s);
dxa_device *dxa_device_find_locked(dxa_state *s, uint32_t id);
dxa_device *dxa_device_find_target_locked(dxa_state *s, const char *target, int direction);

/* audio_engine.c */
int dxa_engine_start_stream_locked(dxa_state *s, dxa_stream *stream);
void dxa_engine_close_pcm_locked(dxa_state *s, int direction);
void dxa_engine_close(dxa_state *s);

/* audio_worker.c */
int dxa_worker_start(dxa_state *s);
void dxa_worker_tick_locked(dxa_state *s);
void dxa_activity_mark_locked(dxa_state *s, int direction);
long long dxa_now_ms(void);

/* audio_json.c */
int dxa_json_config(const char *text, dxa_config *config, char *err, size_t errcap);
int dxa_json_snapshot(const dxa_state *s, char *out, size_t cap);

#endif
