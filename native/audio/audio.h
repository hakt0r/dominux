/*
 * audio.h — flat C ABI for libdominux-audio.so.1 (dxa_*).
 *
 * The library owns audio threads, device handles, rings and the wake fd.
 * Worker threads only publish through a mutex-protected snapshot/version and a
 * fixed event ring; they never call into JS. Poll dxa_event_fd() and call
 * dxa_events()/dxa_snapshot() from the host loop.
 *
 * Buffer capacities (fixed internal storage, caller supplies the buffer):
 *   dxa_error(out, cap)      cap bytes including NUL; returns bytes copied.
 *   dxa_snapshot(out, cap)   cap bytes including NUL; max DXA_SNAPSHOT_MAX bytes.
 *                            Returns bytes written excluding NUL, 0 when the
 *                            state version is unchanged since the last call,
 *                            or a negative code (nothing written on error).
 *   dxa_events(out, cap)     cap is the number of dxa_event records.
 *   dxa_levels(out, cap)     cap is the number of floats; needs 4.
 *
 * Out parameters are written only on success. All functions return >= 0 or a
 * negative DXA_* code (never abort, exit or throw). dxa_direction values are 1
 * (playback) and 2 (capture). dxa_format values are 1 (S16LE), 2 (FLOAT32LE),
 * 3 (S32LE) and 4 (S24_32LE). Rates are 8000..192000 Hz, channels 1..8.
 */
#ifndef DOMINUX_AUDIO_H
#define DOMINUX_AUDIO_H

#include "dominux_export.h"

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define DXA_ABI_VERSION 1
#define DXA_OK 0
#define DXA_ERR (-1)
#define DXA_NO_LIB (-2)
#define DXA_NOT_FOUND (-3)
#define DXA_BUSY (-4)

#define DXA_TEXT 256
#define DXA_MAX_CHANNELS 8
#define DXA_MAX_EVENTS 256
#define DXA_SNAPSHOT_MAX 32768

#define DXA_DIRECTION_PLAYBACK 1
#define DXA_DIRECTION_CAPTURE 2

#define DXA_FORMAT_S16LE 1
#define DXA_FORMAT_FLOAT32LE 2
#define DXA_FORMAT_S32LE 3
#define DXA_FORMAT_S24_32LE 4

#define DXA_DEVICE_PLAYBACK DXA_DIRECTION_PLAYBACK
#define DXA_DEVICE_CAPTURE DXA_DIRECTION_CAPTURE

enum dxa_event_kind {
    DXA_EV_STREAM_REQUEST = 1,
    DXA_EV_STREAM_POSITION = 2,
    DXA_EV_STREAM_DRAIN = 3,
    DXA_EV_XRUN = 4,
    DXA_EV_DEVICE_ADD = 5,
    DXA_EV_DEVICE_REMOVE = 6,
    DXA_EV_DEVICE_PROFILE = 7,
    DXA_EV_DEVICE_PORT = 8,
    DXA_EV_STATUS = 9
};

/* Fixed 32-byte record; offsets: kind 0, id 4, a 8, b 16, flags 24, reserved 28. */
typedef struct {
    int32_t kind;
    uint32_t id;
    int64_t a;
    int64_t b;
    uint32_t flags;
    uint32_t reserved;
} dxa_event;

DX_EXPORT int dxa_abi(void);

/* Idempotent. Returns DXA_OK, or DXA_NO_LIB when libasound.so.2 is absent or
   missing a required symbol: the engine stays initialised on the null backend
   and the reason is available through dxa_error() and the snapshot. */
DX_EXPORT int dxa_init(const char *config_json);
DX_EXPORT void dxa_close(void);

/* Writes the last error text into out (cap bytes including NUL) and returns
   its length excluding NUL. DXA_ERR for a null buffer or cap <= 0. */
DX_EXPORT int dxa_error(char *out, int capacity);

/* Library-owned poll fd (eventfd), -1 when unavailable; never close it. */
DX_EXPORT int dxa_event_fd(void);

/* Copies up to capacity pending events in order and removes them; returns the
   number copied. The event fd stays readable while events remain. */
DX_EXPORT int dxa_events(void *out, int capacity);

/* Versioned JSON snapshot; returns bytes written excluding NUL, 0 when
   unchanged, or a negative code. Forced fresh output is not required: the
   first call after init always emits. */
DX_EXPORT int dxa_snapshot(char *out, int capacity);

DX_EXPORT int dxa_reconcile(void);
DX_EXPORT int dxa_rescan(void);

DX_EXPORT int dxa_set_default(const char *name, int source);
DX_EXPORT int dxa_set_volume(uint32_t id, const float *linear, int channels);
DX_EXPORT int dxa_set_mute(uint32_t id, int mute);
DX_EXPORT int dxa_set_profile(uint32_t device, int profile);
DX_EXPORT int dxa_set_port(uint32_t id, int direction, int port);
DX_EXPORT int dxa_suspend(uint32_t id, int suspend);

/* Stream lifecycle and membrane-buffer fallback. dxa_stream_push/pull return
   frames moved (>= 0), or a negative code. push is playback-only, pull is
   capture-only. */
DX_EXPORT int dxa_stream_new(int direction, int format, int rate, int channels, int ring_frames, uint32_t *id);
DX_EXPORT int dxa_stream_attach_memfd(uint32_t id, int fd, long long size);
DX_EXPORT int dxa_stream_push(uint32_t id, const void *data, int frames);
DX_EXPORT int dxa_stream_pull(uint32_t id, void *data, int frames);
DX_EXPORT int dxa_stream_set_target(uint32_t id, const char *target);
DX_EXPORT int dxa_stream_set_volume(uint32_t id, const float *linear, int channels);
DX_EXPORT int dxa_stream_set_mute(uint32_t id, int mute);
DX_EXPORT int dxa_stream_start(uint32_t id);
DX_EXPORT int dxa_stream_cork(uint32_t id, int cork);
DX_EXPORT int dxa_stream_flush(uint32_t id);
DX_EXPORT int dxa_stream_drain(uint32_t id);
DX_EXPORT int dxa_stream_destroy(uint32_t id);
DX_EXPORT int dxa_stream_latency(uint32_t id, long long *usec);
DX_EXPORT int dxa_stream_position(uint32_t id, long long *frames);

/* Writes [sink_l, sink_r, source_l, source_r] linear peaks in 0..1 and returns
   4; returns 0 and writes nothing when capacity < 4 or not initialised. */
DX_EXPORT int dxa_levels(float *out, int capacity);

#ifdef __cplusplus
}
#endif

#endif
