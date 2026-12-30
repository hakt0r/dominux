# native/audio

`libdominux-audio.so.1` is the native foundation for the builtin sound server
(`AUDIO-SERVER` M0/M1). It exposes a flat `dxa_*` C ABI and is loaded lazily by
`src/audio/backend.js` (or the `audio` service worker). The Pulse wire codec and
session state live in JS under `src/audio/pulse/`; this library owns ALSA PCM
I/O, mixing, format conversion, rings, levels, snapshots and events.

## Rung decisions

| Capability | Rung | Decision |
| --- | --- | --- |
| Sound server core, mix graph, rings, snapshots | **b** (own C) | Own implementation in this directory; MITNC-1.1. No PulseAudio `libpulsecore`, no embedded PipeWire/WirePlumber daemon. |
| ALSA hardware backend | **e** (conditional LGPL) | `dlopen("libasound.so.2")` + checked `dlsym` table (`audio_alsa.c`, `audio_load.c`). Never linked with `-lasound`; never static in this `.so`. Missing library or required symbol returns `DXA_NO_LIB` (-2) and the engine continues on the null backend (`audio_none.c`). |
| Resampling / DSP | **b** (own C) | Own windowed-sinc polyphase resampler in `audio_convert.c` (no external vendor library); equal rates bypass it. |
| Kernel PCM fallback | **a/b** (deferred) | `/dev/snd` kernel PCM backend for hosts without libasound is not implemented yet; the null backend covers degraded operation. |
| Pulse client compatibility | **b** (JS) | Pulse wire codec/session in pure JS (`src/audio/pulse/*`), no `libpulse`. |

License: MITNC-1.1 (dominux). ALSA-lib is a host system library loaded only through
`dlopen`; it is not redistributed by dominux and remains LGPL-2.1+ on the host.

## Build

`native/Makefile` defaults `FEATURES ?= wayland popup audio`; `audio` builds
`libdominux-audio.so.1` (SONAME) and the `libdominux-audio.so` link. Objects live
in `native/build/audio/`, compiled as C11 with hidden visibility. The link uses
`-Wl,--exclude-libs,ALL -Wl,--gc-sections -Wl,-z,defs -Wl,-z,relro,-z,now` and
`audio/audio.map` (exports only `dxa_*`), with `-pthread -ldl` and no `-l`
optional system libraries. The resulting ELF `NEEDED` is only `libc.so.6`.

`DXA_NO_ALSA=1` (or any non-empty value except `0`) forces the null backend for
tests without touching a sound card; `dxa_error()` and the snapshot report
`degraded: ALSA disabled`.

## ABI

`audio.h` is the complete contract. All functions return `>= 0` or a negative
`DXA_*` code (`OK 0`, `ERR -1`, `NO_LIB -2`, `NOT_FOUND -3`, `BUSY -4`) and
write out parameters only on success. Nothing aborts or exits.

- Lifecycle: `dxa_abi()` (returns `DXA_ABI_VERSION` = 1), `dxa_init(config_json)`,
  `dxa_close()`. `dxa_init` is idempotent; when libasound is missing or a
  required symbol is absent it returns `DXA_NO_LIB` **and stays initialised** on
  the null backend. Config keys: `sample_rate` (8000..192000), `latency_preset`
  (`low`/`normal`/`relaxed`/`pro-audio`), `flat_volumes`, `suspend_timeout_ms`
  (0..3600000), `mlock`, `pro_audio`, `period_frames` (16..1024), `periods`
  (2..16), `sysfs_root`, `proc_root`. Presets select 64/128/256-frame periods.
- Polling/state: `dxa_event_fd()` (library-owned eventfd, never close),
  `dxa_events(out, capacity)` (`capacity` is a record count),
  `dxa_error(out, cap)`, `dxa_snapshot(out, cap)`, `dxa_levels(out, capacity)`.
  `dxa_snapshot` writes a versioned JSON document into the caller buffer:
  returns bytes written excluding NUL when the state version changed, `0` when
  unchanged, or a negative code (buffer too small writes nothing and leaves the
  version pending). Maximum snapshot size is `DXA_SNAPSHOT_MAX` (32768 bytes).
  `dxa_events` copies fixed 32-byte `dxa_event` records; the event fd stays
  readable while events remain.
- Device control: `dxa_set_default(name, source)`, `dxa_set_volume(id, linear,
  channels)`, `dxa_set_mute(id, mute)`, `dxa_set_profile(device, profile)`,
  `dxa_set_port(id, direction, port)`, `dxa_suspend(id, suspend)`,
  `dxa_reconcile()`, `dxa_rescan()`.
- Streams: `dxa_stream_new(direction, format, rate, channels, ring_frames, &id)`,
  `dxa_stream_attach_memfd(id, fd, size)` (engine duplicates the fd; caller
  keeps it), `dxa_stream_push`/`dxa_stream_pull` (socket-memblock fallback;
  push playback-only, pull capture-only; both return frames moved),
  `dxa_stream_set_target`, `dxa_stream_set_volume`, `dxa_stream_set_mute`,
  `dxa_stream_start`, `dxa_stream_cork`, `dxa_stream_flush`,
  `dxa_stream_drain`, `dxa_stream_destroy`, `dxa_stream_latency(id, &usec)`,
  `dxa_stream_position(id, &frames)`.
- Values: directions `1` playback / `2` capture; formats `1` S16LE,
  `2` FLOAT32LE, `3` S32LE, `4` S24_32LE; channels `1..8` with mono/stereo
  and surround remap; rates `8000..192000`.
- Events: `dxa_event` is exactly 32 bytes (`kind` 0, `id` 4, `a` 8, `b` 16,
  `flags` 24, `reserved` 28); offsets are asserted in `audio.c`. Kinds:
  `DXA_EV_STREAM_REQUEST`, `DXA_EV_STREAM_POSITION`, `DXA_EV_STREAM_DRAIN`,
  `DXA_EV_XRUN`, `DXA_EV_DEVICE_ADD`, `DXA_EV_DEVICE_REMOVE` (M2),
  `DXA_EV_DEVICE_PROFILE`, `DXA_EV_DEVICE_PORT`, `DXA_EV_STATUS`.

## Files

- `audio.h` — public flat ABI, constants, `dxa_event`, ownership/capacity notes.
- `audio_internal.h` — internal state, rings, devices, streams, hidden helpers.
- `audio.c` — core state, mutex/cond, event ring, versioned snapshot, lifecycle.
- `audio_engine.c` — engine start/close and PCM open/close lifecycle helpers.
- `audio_stream.c` — stream ABI (new/attach/push/pull/controls/position/latency).
- `audio_worker.c` — single device/mix worker thread; tick pacing, xrun recovery,
  position/drain events, level peaks.
- `audio_device.c` — `/proc/asound/pcm` + sysfs device scan with stable card
  tokens, HDMI profiles, Speaker/HDMI ports, jack/ELD presence, defaults and
  device control ops.
- `audio_alsa.h` — internal ALSA opaque types, symbol table and PCM records.
- `audio_alsa.c` — checked `libasound.so.2` symbol table, PCM open with
  `hw_params`/`sw_params`/prepare/close and load/unload.
  Note: the ALSA symbol is `snd_pcm_status_get_htstamp` (the spec's
  `snd_pcm_status_get_htimestamp` spelling does not exist upstream); the table
  binds the real symbol.
- `audio_pcm.c` — mmap PCM write/read, poll/wait, and xrun recover.
- `audio_load.c` — generic `dlopen(RTLD_NOW|RTLD_LOCAL)`/`dlsym` helpers.
- `audio_ring.c` — memfd ring create/attach (dup fd), mmap, atomic positions,
  wrap-aware push/pull/flush.
- `audio_convert.c` — endian-safe S16LE/FLOAT32LE/S32LE/S24_32LE conversion
  and the streaming windowed-sinc polyphase resampler.
- `audio_mix.c` — float32 stereo sum, mono/stereo/surround remap,
  per-channel volume/mute, peaks.
- `audio_json.c` — config JSON parsing and fixed-buffer snapshot JSON writer.
- `audio_none.c` — null backend when libasound is absent (consumes playback,
  produces silence capture, publishes zero levels).
- `audio.map` — version script: global `dxa_*`, local `*`.

## Threading and ownership

The library owns one worker thread (`audio_worker.c`) started by `dxa_init` and
joined by `dxa_close`, plus the eventfd returned by `dxa_event_fd()`. All state
is protected by one mutex. The worker publishes state through the versioned
snapshot, event ring, levels and eventfd only; it never calls into JS. Stream
rings created by `dxa_stream_new` use a private memfd; `attach_memfd` maps a
caller-provided shared memfd after duplicating the fd. `dxa_snapshot`,
`dxa_error` and stream data pointers are copied into caller buffers; the
library retains no caller pointers.

## Deferred

Full UCM/mixer matrix controls, timerfd/htimestamp latency sampling, kernel PCM
fallback for hosts without libasound; Bluetooth A2DP control/media D-Bus and
HFP/SCO live-headset wiring (audio side lives in `src/audio/bt_a2dp.js`).
