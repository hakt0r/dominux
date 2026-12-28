#include "audio_internal.h"

#include <string.h>

void dxa_mix_clear(float *buf, size_t samples)
{
    if (buf == NULL || samples == 0) return;
    memset(buf, 0, samples * sizeof(float));
}

static float channel_gain(const float *volume, int volume_channels, int channel)
{
    if (volume == NULL || volume_channels <= 0) return 1.0f;
    float gain;
    if (volume_channels == 1) gain = volume[0];
    else if (channel < volume_channels) gain = volume[channel];
    else gain = volume[volume_channels - 1];
    if (gain != gain || gain < 0.0f) return 0.0f;
    return gain;
}

void dxa_mix_apply_volume(float *buf, size_t frames, int channels, const float *volume,
                          int volume_channels, int mute)
{
    if (buf == NULL || frames == 0 || channels <= 0 || channels > DXA_MAX_CHANNELS) return;
    if (mute) {
        memset(buf, 0, frames * (size_t)channels * sizeof(float));
        return;
    }
    if (volume == NULL || volume_channels <= 0) return;
    for (size_t frame = 0; frame < frames; frame++) {
        float *slot = buf + frame * (size_t)channels;
        for (int channel = 0; channel < channels; channel++) {
            slot[channel] *= channel_gain(volume, volume_channels, channel);
        }
    }
}

static void stereo_from_frame(const float *slot, int channels, float *left, float *right)
{
    if (channels <= 0 || channels > DXA_MAX_CHANNELS) {
        *left = 0.0f;
        *right = 0.0f;
        return;
    }
    if (channels == 1) {
        *left = slot[0];
        *right = slot[0];
        return;
    }
    if (channels == 2) {
        *left = slot[0];
        *right = slot[1];
        return;
    }
    const float surround = 0.70710678f;
    float l = slot[0];
    float r = slot[1];
    float center = channels >= 3 ? slot[2] : 0.0f;
    float rear_l = channels >= 4 ? slot[3] : 0.0f;
    float rear_r = channels >= 5 ? slot[4] : 0.0f;
    float lfe = channels >= 6 ? slot[5] : 0.0f;
    float side_l = channels >= 7 ? slot[6] : 0.0f;
    float side_r = channels >= 8 ? slot[7] : 0.0f;
    *left = l + surround * (center + rear_l + side_l) + 0.5f * lfe;
    *right = r + surround * (center + rear_r + side_r) + 0.5f * lfe;
}

void dxa_mix_stereo_add(float *dst, const float *src, size_t frames, int src_channels)
{
    if (dst == NULL || src == NULL || frames == 0 || src_channels <= 0) return;
    for (size_t frame = 0; frame < frames; frame++) {
        const float *slot = src + frame * (size_t)src_channels;
        float left = 0.0f;
        float right = 0.0f;
        stereo_from_frame(slot, src_channels, &left, &right);
        dst[frame * 2] += left;
        dst[frame * 2 + 1] += right;
    }
}

void dxa_mix_from_stereo(float *dst, int dst_channels, const float *src, size_t frames)
{
    if (dst == NULL || src == NULL || frames == 0 || dst_channels <= 0) return;
    if (dst_channels > DXA_MAX_CHANNELS) dst_channels = DXA_MAX_CHANNELS;
    for (size_t frame = 0; frame < frames; frame++) {
        float left = src[frame * 2];
        float right = src[frame * 2 + 1];
        float *slot = dst + frame * (size_t)dst_channels;
        if (dst_channels == 1) {
            slot[0] = (left + right) * 0.5f;
            continue;
        }
        slot[0] = left;
        if (dst_channels >= 2) slot[1] = right;
        if (dst_channels >= 3) slot[2] = (left + right) * 0.5f;
        if (dst_channels >= 4) slot[3] = left * 0.70710678f;
        if (dst_channels >= 5) slot[4] = right * 0.70710678f;
        if (dst_channels >= 6) slot[5] = 0.0f;
        if (dst_channels >= 7) slot[6] = left * 0.70710678f;
        if (dst_channels >= 8) slot[7] = right * 0.70710678f;
    }
}

void dxa_mix_stereo_peaks(const float *stereo, size_t frames, float peaks[2])
{
    if (peaks == NULL) return;
    peaks[0] = 0.0f;
    peaks[1] = 0.0f;
    if (stereo == NULL) return;
    for (size_t frame = 0; frame < frames; frame++) {
        float left = stereo[frame * 2];
        float right = stereo[frame * 2 + 1];
        if (left < 0.0f) left = -left;
        if (right < 0.0f) right = -right;
        if (left > peaks[0]) peaks[0] = left;
        if (right > peaks[1]) peaks[1] = right;
    }
}
