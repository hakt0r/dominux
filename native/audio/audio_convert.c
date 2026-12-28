#include "audio_internal.h"

#include <stdint.h>
#include <string.h>

int dxa_format_bytes(int format)
{
    switch (format) {
    case DXA_FORMAT_S16LE:
        return 2;
    case DXA_FORMAT_FLOAT32LE:
    case DXA_FORMAT_S32LE:
    case DXA_FORMAT_S24_32LE:
        return 4;
    default:
        return 0;
    }
}

static uint16_t get_u16(const uint8_t *p) { return (uint16_t)((uint16_t)p[0] | ((uint16_t)p[1] << 8)); }

static uint32_t get_u32(const uint8_t *p)
{
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static void put_u16(uint8_t *p, uint16_t value)
{
    p[0] = (uint8_t)(value & 0xff);
    p[1] = (uint8_t)((value >> 8) & 0xff);
}

static void put_u32(uint8_t *p, uint32_t value)
{
    p[0] = (uint8_t)(value & 0xff);
    p[1] = (uint8_t)((value >> 8) & 0xff);
    p[2] = (uint8_t)((value >> 16) & 0xff);
    p[3] = (uint8_t)((value >> 24) & 0xff);
}

static float read_sample(const uint8_t *p, int format)
{
    if (format == DXA_FORMAT_S16LE) {
        int16_t value = (int16_t)get_u16(p);
        return (float)value / 32768.0f;
    }
    if (format == DXA_FORMAT_S24_32LE) {
        int32_t raw = (int32_t)(get_u32(p) & 0x00ffffffu);
        if ((raw & 0x00800000) != 0) raw |= (int32_t)0xff000000u;
        return (float)raw / 8388608.0f;
    }
    if (format == DXA_FORMAT_S32LE) {
        int32_t value = (int32_t)get_u32(p);
        return (float)value / 2147483648.0f;
    }
    uint32_t bits = get_u32(p);
    float value = 0.0f;
    memcpy(&value, &bits, sizeof(value));
    if (value != value) return 0.0f;
    return value;
}

static void write_sample(uint8_t *p, int format, float value)
{
    if (value != value) value = 0.0f;
    if (format == DXA_FORMAT_FLOAT32LE) {
        uint32_t bits = 0;
        memcpy(&bits, &value, sizeof(value));
        put_u32(p, bits);
        return;
    }
    if (value > 1.0f) value = 1.0f;
    if (value < -1.0f) value = -1.0f;
    if (format == DXA_FORMAT_S16LE) {
        int32_t sample;
        if (value >= 1.0f)
            sample = 32767;
        else if (value <= -1.0f)
            sample = -32768;
        else {
            double scaled = (double)value * 32767.0;
            sample = scaled >= 0.0 ? (int32_t)(scaled + 0.5) : (int32_t)(scaled - 0.5);
        }
        put_u16(p, (uint16_t)(int16_t)sample);
        return;
    }
    if (format == DXA_FORMAT_S24_32LE) {
        int32_t sample;
        if (value >= 1.0f)
            sample = 8388607;
        else if (value <= -1.0f)
            sample = -8388608;
        else {
            double scaled = (double)value * 8388607.0;
            sample = scaled >= 0.0 ? (int32_t)(scaled + 0.5) : (int32_t)(scaled - 0.5);
        }
        put_u32(p, (uint32_t)sample & 0x00ffffffu);
        return;
    }
    int32_t sample;
    if (value >= 1.0f)
        sample = 2147483647;
    else if (value <= -1.0f)
        sample = (-2147483647 - 1);
    else {
        double scaled = (double)value * 2147483647.0;
        if (scaled >= 0.0)
            sample = (int32_t)(scaled + 0.5);
        else
            sample = (int32_t)(scaled - 0.5);
    }
    put_u32(p, (uint32_t)sample);
}

int dxa_convert(const void *src, int src_fmt, void *dst, int dst_fmt, size_t samples)
{
    if (src == NULL || dst == NULL) return DXA_ERR;
    int src_bytes = dxa_format_bytes(src_fmt);
    int dst_bytes = dxa_format_bytes(dst_fmt);
    if (src_bytes == 0 || dst_bytes == 0) return DXA_ERR;
    if (samples == 0) return DXA_OK;
    if (src_fmt == dst_fmt) {
        memcpy(dst, src, samples * (size_t)src_bytes);
        return DXA_OK;
    }
    const uint8_t *in = src;
    uint8_t *out = dst;
    for (size_t i = 0; i < samples; i++) {
        float value = read_sample(in + i * (size_t)src_bytes, src_fmt);
        write_sample(out + i * (size_t)dst_bytes, dst_fmt, value);
    }
    return DXA_OK;
}

static const double PI_VALUE = 3.14159265358979323846;

static double abs_double(double x) { return x < 0.0 ? -x : x; }

static double wrap_pi(double x)
{
    const double two_pi = 2.0 * PI_VALUE;

    long long turns = (long long)(x / two_pi);
    x -= (double)turns * two_pi;
    if (x > PI_VALUE)
        x -= two_pi;
    else if (x < -PI_VALUE)
        x += two_pi;
    return x;
}

static double sin_approx(double x)
{
    x = wrap_pi(x);
    double x2 = x * x;
    double term = x;
    double sum = x;
    for (int i = 1; i < 12; i++) {
        term *= -x2 / (double)((2 * i) * (2 * i + 1));
        sum += term;
    }
    return sum;
}

static double cos_approx(double x)
{
    x = wrap_pi(x);
    double x2 = x * x;
    double term = 1.0;
    double sum = 1.0;
    for (int i = 1; i < 12; i++) {
        term *= -x2 / (double)((2 * i - 1) * (2 * i));
        sum += term;
    }
    return sum;
}

static double floor_approx(double x)
{
    long long truncated = (long long)x;
    if ((double)truncated > x) truncated--;
    return (double)truncated;
}

static double sinc(double x)
{
    if (abs_double(x) < 1e-9) return 1.0;
    double px = PI_VALUE * x;
    return sin_approx(px) / px;
}

static double hann(double x)
{
    if (x <= -1.0 || x >= 1.0) return 0.0;
    return 0.5 * (1.0 + cos_approx(PI_VALUE * x));
}

static float kernel_tap(double x, double cutoff)
{
    if (abs_double(x) >= (double)DXA_RESAMPLE_TAPS) return 0.0f;
    double w = hann(x / (double)DXA_RESAMPLE_TAPS);
    return (float)(cutoff * sinc(cutoff * x) * w);
}

static float history_channel(const dxa_resampler *r, long long index, const float *in, uint32_t in_frames, int channel)
{
    if (index >= 0 && index < (long long)in_frames) {
        return in[(size_t)index * (size_t)r->channels + (size_t)channel];
    }
    if (index < 0 && index >= -(long long)DXA_RESAMPLE_HIST) {
        size_t slot_index = (size_t)((long long)DXA_RESAMPLE_HIST + index);
        return r->hist[slot_index * (size_t)r->channels + (size_t)channel];
    }
    return 0.0f;
}

static void update_history(dxa_resampler *r, const float *in, uint32_t in_frames)
{
    size_t channels = (size_t)r->channels;
    if (in_frames >= DXA_RESAMPLE_HIST) {
        const float *tail = in + (size_t)(in_frames - DXA_RESAMPLE_HIST) * channels;
        memcpy(r->hist, tail, (size_t)DXA_RESAMPLE_HIST * channels * sizeof(float));
        return;
    }
    size_t keep = (size_t)DXA_RESAMPLE_HIST - (size_t)in_frames;
    memmove(r->hist, r->hist + (size_t)in_frames * channels, keep * channels * sizeof(float));
    memcpy(r->hist + keep * channels, in, (size_t)in_frames * channels * sizeof(float));
}

void dxa_resampler_reset(dxa_resampler *r, int channels, int src_rate, int dst_rate)
{
    if (r == NULL) return;
    memset(r, 0, sizeof(*r));
    if (channels < 1) channels = 1;
    if (channels > DXA_MAX_CHANNELS) channels = DXA_MAX_CHANNELS;
    r->channels = channels;
    r->src_rate = src_rate > 0 ? src_rate : DXA_DEFAULT_RATE;
    r->dst_rate = dst_rate > 0 ? dst_rate : DXA_DEFAULT_RATE;
    r->phase = 0.0;
}

int dxa_resample(dxa_resampler *r, const float *in, uint32_t in_frames, float *out, uint32_t out_cap)
{
    if (r == NULL || in == NULL || out == NULL) return DXA_ERR;
    if (r->channels < 1 || r->src_rate <= 0 || r->dst_rate <= 0) return DXA_ERR;
    if (in_frames == 0 || out_cap == 0) return 0;
    if (r->src_rate == r->dst_rate) {
        uint32_t count = in_frames < out_cap ? in_frames : out_cap;
        memcpy(out, in, (size_t)count * (size_t)r->channels * sizeof(float));
        return (int)count;
    }
    size_t channels = (size_t)r->channels;
    double step = (double)r->src_rate / (double)r->dst_rate;
    double cutoff = r->dst_rate < r->src_rate ? (double)r->dst_rate / (double)r->src_rate : 1.0;
    uint32_t produced = 0;
    while (produced < out_cap) {
        long long base = (long long)floor_approx(r->phase);
        if (base < -(long long)DXA_RESAMPLE_TAPS) break;
        if (base + DXA_RESAMPLE_TAPS >= (long long)in_frames) break;
        float weights[DXA_RESAMPLE_TAPS * 2 + 1];
        float sum = 0.0f;
        for (int k = -DXA_RESAMPLE_TAPS + 1; k <= DXA_RESAMPLE_TAPS; k++) {
            double x = r->phase - (double)(base + k);
            float tap = kernel_tap(x, cutoff);
            weights[k + DXA_RESAMPLE_TAPS - 1] = tap;
            sum += tap;
        }
        if (sum <= 1e-6f) sum = 1.0f;
        for (size_t channel = 0; channel < channels; channel++) {
            float value = 0.0f;
            for (int k = -DXA_RESAMPLE_TAPS + 1; k <= DXA_RESAMPLE_TAPS; k++) {
                float tap = weights[k + DXA_RESAMPLE_TAPS - 1];
                value += tap * history_channel(r, base + k, in, in_frames, (int)channel);
            }
            out[(size_t)produced * channels + channel] = value / sum;
        }
        produced++;
        r->phase += step;
    }
    update_history(r, in, in_frames);
    r->phase -= (double)in_frames;
    return (int)produced;
}
