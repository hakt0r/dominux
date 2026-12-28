#ifndef DOMINUX_AUDIO_ALSA_H
#define DOMINUX_AUDIO_ALSA_H

#include "audio_internal.h"

#include <poll.h>
#include <time.h>

typedef struct _snd_pcm dxa_pcm;
typedef struct _snd_pcm_hw_params dxa_hw_params;
typedef struct _snd_pcm_sw_params dxa_sw_params;
typedef struct _snd_pcm_status dxa_status;
typedef struct timespec dxa_htimestamp;
typedef unsigned long dxa_uframes;
typedef long dxa_sframes;

typedef struct {
    void *addr;
    unsigned int first;
    unsigned int step;
} dxa_channel_area;

typedef struct {
    int (*open)(dxa_pcm **pcmp, const char *name, int stream, int mode);
    int (*close)(dxa_pcm *pcm);
    int (*hw_params_malloc)(dxa_hw_params **ptr);
    void (*hw_params_free)(dxa_hw_params *obj);
    int (*hw_params_any)(dxa_pcm *pcm, dxa_hw_params *params);
    int (*hw_params_current)(dxa_pcm *pcm, dxa_hw_params *params);
    int (*hw_params_set_access)(dxa_pcm *pcm, dxa_hw_params *params, int access);
    int (*hw_params_set_format)(dxa_pcm *pcm, dxa_hw_params *params, int format);
    int (*hw_params_set_channels)(dxa_pcm *pcm, dxa_hw_params *params, unsigned int val);
    int (*hw_params_set_rate_near)(dxa_pcm *pcm, dxa_hw_params *params, unsigned int *val, int *dir);
    int (*hw_params_test_format)(dxa_pcm *pcm, dxa_hw_params *params, int format);
    int (*hw_params_set_period_size_near)(dxa_pcm *pcm, dxa_hw_params *params,
                                          dxa_uframes *val, int *dir);
    int (*hw_params_get_period_size_min)(const dxa_hw_params *params, dxa_uframes *val, int *dir);
    int (*hw_params_get_period_size)(const dxa_hw_params *params, dxa_uframes *val, int *dir);
    int (*hw_params_get_buffer_size)(const dxa_hw_params *params, dxa_uframes *val);
    int (*hw_params_set_buffer_size_near)(dxa_pcm *pcm, dxa_hw_params *params, dxa_uframes *val);
    int (*hw_params)(dxa_pcm *pcm, dxa_hw_params *params);
    int (*sw_params_malloc)(dxa_sw_params **ptr);
    void (*sw_params_free)(dxa_sw_params *obj);
    int (*sw_params_current)(dxa_pcm *pcm, dxa_sw_params *params);
    int (*sw_params_set_start_threshold)(dxa_pcm *pcm, dxa_sw_params *params, dxa_uframes val);
    int (*sw_params_set_avail_min)(dxa_pcm *pcm, dxa_sw_params *params, dxa_uframes val);
    int (*sw_params)(dxa_pcm *pcm, dxa_sw_params *params);
    int (*prepare)(dxa_pcm *pcm);
    int (*start)(dxa_pcm *pcm);
    int (*drop)(dxa_pcm *pcm);
    int (*drain)(dxa_pcm *pcm);
    int (*mmap_begin)(dxa_pcm *pcm, const dxa_channel_area **areas,
                      dxa_uframes *offset, dxa_uframes *frames);
    dxa_sframes (*mmap_commit)(dxa_pcm *pcm, dxa_uframes offset, dxa_uframes frames);
    dxa_sframes (*avail_update)(dxa_pcm *pcm);
    int (*delay)(dxa_pcm *pcm, dxa_sframes *delayp);
    int (*status_malloc)(dxa_status **ptr);
    void (*status_free)(dxa_status *obj);
    int (*status)(dxa_pcm *pcm, dxa_status *obj);
    int (*status_get_state)(const dxa_status *obj);
    dxa_sframes (*status_get_delay)(const dxa_status *obj);
    void (*status_get_htstamp)(const dxa_status *obj, dxa_htimestamp *tstamp);
    int (*recover)(dxa_pcm *pcm, int err, int silent);
    int (*wait)(dxa_pcm *pcm, int timeout);
    int (*poll_descriptors)(dxa_pcm *pcm, struct pollfd *pfds, unsigned int space);
    const char *(*strerror)(int errnum);
} dxa_alsa_api;

typedef struct {
    void *handle;
    dxa_alsa_api api;
} dxa_alsa_ctx;

typedef struct {
    dxa_alsa_ctx *ctx;
    dxa_pcm *handle;
    unsigned channels;
    unsigned rate;
    unsigned period_frames;
    unsigned min_period_frames;
    unsigned buffer_frames;
    int capture;
} dxa_alsa_pcm;

#endif
