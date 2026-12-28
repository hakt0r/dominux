#define _POSIX_C_SOURCE 200809L

#include "audio_alsa.h"

#include <errno.h>
#include <string.h>

int dxa_alsa_pcm_write(void *vpcm, const float *buf, unsigned frames, unsigned channels)
{
    dxa_alsa_pcm *pcm = vpcm;
    if (pcm == NULL || pcm->ctx == NULL || pcm->handle == NULL || buf == NULL || frames == 0) {
        return -EINVAL;
    }
    if (channels != pcm->channels) return -EINVAL;
    const dxa_alsa_api *api = &pcm->ctx->api;
    dxa_sframes avail = api->avail_update(pcm->handle);
    if (avail < 0) return (int)avail;
    if (avail == 0) return 0;
    unsigned count = frames;
    if ((dxa_uframes)avail < (dxa_uframes)count) count = (unsigned)avail;
    const dxa_channel_area *areas = NULL;
    dxa_uframes offset = 0;
    dxa_uframes area_frames = 0;
    int result = api->mmap_begin(pcm->handle, &areas, &offset, &area_frames);
    if (result < 0) return result;
    if (areas == NULL) {
        (void)api->mmap_commit(pcm->handle, offset, 0);
        return -EINVAL;
    }
    if ((dxa_uframes)count > area_frames) count = (unsigned)area_frames;
    if (count == 0) {
        dxa_sframes committed = api->mmap_commit(pcm->handle, offset, 0);
        return committed < 0 ? (int)committed : 0;
    }
    for (unsigned channel = 0; channel < channels; channel++) {
        uint8_t *base = (uint8_t *)areas[channel].addr + areas[channel].first / 8;
        size_t step = areas[channel].step / 8;
        for (unsigned frame = 0; frame < count; frame++) {
            float value = buf[(size_t)frame * channels + channel];
            uint32_t bits = 0;
            memcpy(&bits, &value, sizeof(bits));
            uint8_t *dest = base + (size_t)frame * step;
            dest[0] = (uint8_t)(bits & 0xff);
            dest[1] = (uint8_t)((bits >> 8) & 0xff);
            dest[2] = (uint8_t)((bits >> 16) & 0xff);
            dest[3] = (uint8_t)((bits >> 24) & 0xff);
        }
    }
    dxa_sframes committed = api->mmap_commit(pcm->handle, offset, count);
    if (committed < 0) return (int)committed;
    return (int)committed;
}

int dxa_alsa_pcm_read(void *vpcm, float *buf, unsigned frames, unsigned channels)
{
    dxa_alsa_pcm *pcm = vpcm;
    if (pcm == NULL || pcm->ctx == NULL || pcm->handle == NULL || buf == NULL || frames == 0) {
        return -EINVAL;
    }
    if (channels != pcm->channels) return -EINVAL;
    const dxa_alsa_api *api = &pcm->ctx->api;
    dxa_sframes avail = api->avail_update(pcm->handle);
    if (avail < 0) return (int)avail;
    if (avail == 0) return 0;
    unsigned count = frames;
    if ((dxa_uframes)avail < (dxa_uframes)count) count = (unsigned)avail;
    const dxa_channel_area *areas = NULL;
    dxa_uframes offset = 0;
    dxa_uframes area_frames = 0;
    int result = api->mmap_begin(pcm->handle, &areas, &offset, &area_frames);
    if (result < 0) return result;
    if (areas == NULL) {
        (void)api->mmap_commit(pcm->handle, offset, 0);
        return -EINVAL;
    }
    if ((dxa_uframes)count > area_frames) count = (unsigned)area_frames;
    if (count == 0) {
        dxa_sframes committed = api->mmap_commit(pcm->handle, offset, 0);
        return committed < 0 ? (int)committed : 0;
    }
    for (unsigned channel = 0; channel < channels; channel++) {
        const uint8_t *base = (const uint8_t *)areas[channel].addr + areas[channel].first / 8;
        size_t step = areas[channel].step / 8;
        for (unsigned frame = 0; frame < count; frame++) {
            const uint8_t *source = base + (size_t)frame * step;
            uint32_t bits = (uint32_t)source[0] | ((uint32_t)source[1] << 8) |
                            ((uint32_t)source[2] << 16) | ((uint32_t)source[3] << 24);
            float value = 0.0f;
            memcpy(&value, &bits, sizeof(value));
            buf[(size_t)frame * channels + channel] = value;
        }
    }
    dxa_sframes committed = api->mmap_commit(pcm->handle, offset, count);
    if (committed < 0) return (int)committed;
    return (int)committed;
}

int dxa_alsa_pcm_wait(void *vpcm, int timeout_ms)
{
    dxa_alsa_pcm *pcm = vpcm;
    if (pcm == NULL || pcm->ctx == NULL || pcm->handle == NULL) return -EINVAL;
    return pcm->ctx->api.wait(pcm->handle, timeout_ms);
}

int dxa_alsa_pcm_recover(void *vpcm, int err)
{
    dxa_alsa_pcm *pcm = vpcm;
    if (pcm == NULL || pcm->ctx == NULL || pcm->handle == NULL) return -EINVAL;
    return pcm->ctx->api.recover(pcm->handle, err, 1);
}
