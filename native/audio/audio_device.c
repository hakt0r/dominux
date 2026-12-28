#define _POSIX_C_SOURCE 200809L
#include "audio_internal.h"

#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <unistd.h>

dxa_device *dxa_device_find_locked(dxa_state *s, uint32_t id)
{
    if (s == NULL) return NULL;
    for (uint32_t i = 0; i < s->device_count && i < DXA_MAX_DEVICES; i++) {
        if (s->devices[i].id == id) return &s->devices[i];
    }
    return NULL;
}

dxa_device *dxa_device_find_target_locked(dxa_state *s, const char *target, int direction)
{
    if (s == NULL || target == NULL || target[0] == '\0') return NULL;
    for (uint32_t i = 0; i < s->device_count && i < DXA_MAX_DEVICES; i++) {
        dxa_device *device = &s->devices[i];
        if (direction != 0 && device->direction != direction) continue;
        if (strcmp(device->name, target) == 0 || strcmp(device->hw, target) == 0) return device;
    }
    return NULL;
}

static dxa_state *locked_state(int *status)
{
    dxa_state *s = &dxa_global;

    *status = DXA_ERR;
    if (!s->mutex_ready) return NULL;
    pthread_mutex_lock(&s->lock);
    if (!s->initialized) {
        pthread_mutex_unlock(&s->lock);
        return NULL;
    }
    *status = DXA_OK;
    return s;
}

int dxa_set_default(const char *name, int source)
{
    if (name == NULL) return DXA_ERR;
    int status = DXA_OK;
    dxa_state *s = locked_state(&status);
    if (s == NULL) return status;
    if (name[0] != '\0') {
        int direction = source ? DXA_DIRECTION_CAPTURE : DXA_DIRECTION_PLAYBACK;
        if (dxa_device_find_target_locked(s, name, direction) == NULL) {
            pthread_mutex_unlock(&s->lock);
            return DXA_NOT_FOUND;
        }
    }
    if (source)
        dxa_copy_text(s->default_source, sizeof(s->default_source), name);
    else
        dxa_copy_text(s->default_sink, sizeof(s->default_sink), name);
    dxa_event_push(s, DXA_EV_STATUS, 0, source ? 1 : 0, 0, 0);
    dxa_signal_worker(s);
    pthread_mutex_unlock(&s->lock);
    return DXA_OK;
}

static dxa_device *locked_device(uint32_t id, dxa_state **out, int *status)
{
    *out = &dxa_global;
    dxa_state *s = locked_state(status);
    if (s == NULL) return NULL;
    dxa_device *device = dxa_device_find_locked(s, id);
    if (device == NULL) {
        pthread_mutex_unlock(&s->lock);
        *status = DXA_NOT_FOUND;
        return NULL;
    }
    return device;
}

int dxa_set_volume(uint32_t id, const float *linear, int channels)
{
    if (!dxa_valid_volume(linear, channels)) return DXA_ERR;
    dxa_state *s = NULL;
    int status = DXA_OK;
    dxa_device *device = locked_device(id, &s, &status);
    if (device == NULL) return status;
    for (int i = 0; i < channels; i++)
        device->volume[i] = linear[i];
    device->volume_channels = channels;
    dxa_bump_version(s);
    pthread_mutex_unlock(&s->lock);
    return DXA_OK;
}

int dxa_set_mute(uint32_t id, int mute)
{
    dxa_state *s = NULL;
    int status = DXA_OK;
    dxa_device *device = locked_device(id, &s, &status);

    if (device == NULL) return status;
    device->mute = mute ? 1 : 0;
    dxa_bump_version(s);
    pthread_mutex_unlock(&s->lock);
    return DXA_OK;
}

int dxa_set_profile(uint32_t device_id, int profile)
{
    if (profile < 0) return DXA_ERR;
    dxa_state *s = NULL;
    int status = DXA_OK;
    dxa_device *device = locked_device(device_id, &s, &status);
    if (device == NULL) return status;
    if (profile > 15) {
        pthread_mutex_unlock(&s->lock);
        return DXA_NOT_FOUND;
    }
    device->profile = profile;
    dxa_event_push(s, DXA_EV_DEVICE_PROFILE, device->id, profile, 0, 0);
    pthread_mutex_unlock(&s->lock);
    return DXA_OK;
}

int dxa_set_port(uint32_t id, int direction, int port)
{
    if ((direction != DXA_DIRECTION_PLAYBACK && direction != DXA_DIRECTION_CAPTURE) || port < 0) {
        return DXA_ERR;
    }
    dxa_state *s = NULL;
    int status = DXA_OK;
    dxa_device *device = locked_device(id, &s, &status);
    if (device == NULL) return status;
    if (device->direction != direction) {
        pthread_mutex_unlock(&s->lock);
        return DXA_ERR;
    }
    device->port = port;
    dxa_event_push(s, DXA_EV_DEVICE_PORT, device->id, direction, port, 0);
    pthread_mutex_unlock(&s->lock);
    return DXA_OK;
}

int dxa_suspend(uint32_t id, int suspend)
{
    dxa_state *s = NULL;
    int status = DXA_OK;
    dxa_device *device = locked_device(id, &s, &status);

    if (device == NULL) return status;
    device->suspended = suspend ? 1 : 0;
    if (device->suspended) dxa_engine_close_pcm_locked(s, device->direction);
    dxa_bump_version(s);
    dxa_signal_worker(s);
    pthread_mutex_unlock(&s->lock);
    return DXA_OK;
}

int dxa_reconcile(void)
{
    int status = DXA_OK;
    dxa_state *s = locked_state(&status);
    if (s == NULL) return status;
    if (!s->alsa_loaded) {
        int loaded = dxa_alsa_load(s);
        if (loaded == DXA_OK) s->alsa_loaded = 1;
    }
    dxa_device_rescan_locked(s);
    dxa_signal_worker(s);
    pthread_mutex_unlock(&s->lock);
    return DXA_OK;
}

int dxa_rescan(void)
{
    int status = DXA_OK;
    dxa_state *s = locked_state(&status);
    if (s == NULL) return status;
    dxa_device_rescan_locked(s);
    dxa_bump_version(s);
    dxa_signal_worker(s);
    pthread_mutex_unlock(&s->lock);
    return DXA_OK;
}
