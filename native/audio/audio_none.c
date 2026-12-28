#include "audio_internal.h"

static float clamp_peak(float value)
{
    if (value != value || value < 0.0f) return 0.0f;
    if (value > 1.0f) return 1.0f;
    return value;
}

int dxa_none_write(dxa_state *s, const float *stereo, size_t frames)
{
    if (s == NULL) return DXA_ERR;
    float peaks[2] = { 0.0f, 0.0f };
    dxa_mix_stereo_peaks(stereo, frames, peaks);
    s->levels[0] = clamp_peak(peaks[0]);
    s->levels[1] = clamp_peak(peaks[1]);
    return (int)frames;
}

int dxa_none_read(dxa_state *s, float *stereo, size_t frames)
{
    if (s == NULL) return DXA_ERR;
    dxa_mix_clear(stereo, frames * 2);
    s->levels[2] = 0.0f;
    s->levels[3] = 0.0f;
    return (int)frames;
}
