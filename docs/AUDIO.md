# AUDIO — builtin sound server and ALSA integration

dominux ships a PulseAudio/PipeWire-compatible sound server (`audio` service)
whose engine is `libdominux-audio.so.1` (`native/audio/`, flat `dxa_*` ABI).
Pulse wire compatibility lives in `src/audio/pulse/`, the PipeWire native
subset in `src/audio/pw/`, and ALSA hardware access is loaded through
`dlopen("libasound.so.2")`; the library never links `-lasound` and never
redistributes it.

## Configuration (`$XDG_CONFIG_HOME/dominux/audio.json`)

| key | default | meaning |
| --- | --- | --- |
| `latency_preset` | `normal` | `low` (64 frames), `normal` (128), `relaxed` (256), `pro-audio` (64 frames, 2 periods) |
| `sample_rate` | `48000` | device rate, 8000..192000 Hz |
| `flat_volumes` | `false` | raise target device from stream volume |
| `suspend_timeout_ms` | `5000` | idle suspend delay (`0` disables) |
| `mlock` | `false` | prefault static buffers and attempt `mlockall` |
| `pro_audio` | `false` | pro-audio profile: 64-frame/2-period buffers and RT priority |
| `bt_a2dp` | `true` | register A2DP MediaEndpoints when a BlueZ bus is attached |
| `bt_prefer_default` | `true` | prefer `bluez_*` nodes as default when they appear |
| `protocols` | `{pulse:true,pipewire:true}` | enable Pulse/PipeWire listeners |

`DOMINUX_AUDIO_ENGINE=fake|native`, `DXA_NO_ALSA=1` (null backend),
`DXA_SYSFS_ROOT` and `DXA_PROC_ROOT` are test/diagnostic overrides. The native
config also accepts `period_frames` (16..1024), `periods` (2..16),
`sysfs_root` and `proc_root` for fixtures.

## Formats, channels and resampling

- Stream formats: `S16LE`, `S24_32LE`, `S32LE`, `FLOAT32LE`; internal mixing is
  float32, device PCM is opened as `SND_PCM_FORMAT_FLOAT_LE`.
- Stream rates 8000..192000 Hz are resampled to the device rate by the own
  windowed-sinc polyphase resampler in `native/audio/audio_convert.c` (no
  vendored DSP library); equal rates bypass the filter. State is preserved
  across periods and latency reflects the queued frames plus one period.
- Channels 1..8 are remapped: mono/stereo direct, surround downmix (center and
  rears at -3 dB, LFE at -6 dB) for playback, stereo upmix for capture.

## Devices, profiles, ports and presence

`native/audio/audio_device.c` scans `/proc/asound/pcm` and
`/sys/class/sound/cardN`. Stable card tokens come from the sysfs device link
(`pci-0000_00_1f_3`, `usb-...`) or the card `id` when no link exists. Devices
expose `off`, `analog-stereo` and, when the PCM label indicates HDMI,
`hdmi-stereo` profiles and Speaker/HDMI (or Microphone/HDMI) ports with
availability from `<sysfs>/class/sound/cardN/jack` and `eld`. Hotplug rescans
run every two seconds in the worker plus the sysfs debounce scanner in
`src/audio/hotplug.js`. UCM/mixer matrix controls remain a future extension;
profile/port switches are stored and propagated to Pulse/PipeWire clients.

## Low-latency and diagnostics

- `latency_preset`/`pro_audio` choose the requested period, clamped to the
  daemon minimum (16 frames). `snd_pcm_hw_params_get_period_size_min` is read
  when available and the ALSA-accepted period/buffer are retained.
- The worker thread attempts `SCHED_FIFO` (priority 80 for `pro_audio`, 40
  otherwise) and records a fallback to normal scheduling instead of failing.
- `mlock` prefaults the static mix/ring scratch buffers and attempts
  `mlockall(MCL_CURRENT|MCL_FUTURE)`; a denied `mlockall` degrades to unlocked.
- Diagnostics: `dxa_snapshot`/status report `latency_us`, `pcm_period`,
  `realtime`, `mlocked`, `resampled`, `xruns`, `underruns`, `overflows`;
  `dominux audio status` prints the latency/RT/mlock line and xrun counters.
  Xrun recovery uses `snd_pcm_recover` and counts playback underruns and
  capture overflows separately.

## Bluetooth A2DP (audio side)

`src/audio/bt_a2dp.js` talks to the BlueZ-compatible D-Bus service
(`org.bluez` `/org/bluez/hciN`, `org.bluez.Media1` /
`org.bluez.MediaEndpoint1` / `org.bluez.MediaTransport1`):

- Registers AudioSource (`0000110a-...`) and AudioSink (`0000110b-...`) SBC
  endpoints with `Capabilities` negotiated by `SelectConfiguration`.
- `Acquire`/`TryAcquire` on `MediaTransport1` returns the transport fd and
  0..127 volume; `Release` closes/returns it.
- Exposes BT nodes in the sound server as `bluez_sink.a2dp_source.<addr>`
  (playback) and `bluez_source.a2dp_sink.<addr>` (capture), matching the
  Bluetooth subsystem's sound-bridge contract (`register_endpoint` /
  `unregister_endpoint`). Default routing uses `bt_prefer_default`:
  `prefer` switches when the current default is empty or another `bluez_*`
  node, `always` switches regardless, `none` leaves routing to the user.
- Out of scope: HFP/HSP/SCO voice links, non-SBC A2DP codecs (AAC/LDAC/aptX),
  AVRCP control (owned by `src/bt`), and kernel-HIDP interaction.

BT-side integration needed for live headsets (not part of these audio files):
`src/bt/dbus/media.js` must serve `org.bluez.MediaEndpoint1` at the endpoint
object path and forward `SelectConfiguration`/`SetConfiguration`/
`ClearConfiguration`/`Release` to these handlers, and the A2DP media thread
must pass PCM rings through `sound_bridge.register_endpoint`; the audio service
attaches its BlueZ bus with `options.bt_bus` (or `connect_bluez_bus`).

## ALSA client configuration notes

The server opens explicit `hw:C,D` devices, so clients should route to Pulse
instead of opening hardware directly. A host `/etc/asound.conf` (or
`~/.asoundrc`) with `alsa-plugins` works for legacy `dmix`/ALSA-only apps:

```
pcm.!default {
    type pulse
}
ctl.!default {
    type pulse
}
```

For PipeWire/Pulse clients, `PULSE_SERVER=unix:$XDG_RUNTIME_DIR/dominux/pulse/native`
and `PIPEWIRE_RUNTIME_DIR=$XDG_RUNTIME_DIR/dominux` select the builtin server;
`dominux audio` is the control/diagnostics client. Never point a client at
`hw:` directly while the server owns the PCM, and do not add an ALSA plugin
that loops back into the server's own `hw:` open.

### Test fixtures

- Kernel options: `kernel/dominux.config` enables `CONFIG_SOUND`, `CONFIG_SND`,
  `SND_PCM`, `SND_DUMMY` (`snd-dummy` virtual card), `SND_ALOOP` (loopback),
  `SND_VIRTIO` (`virtio-snd`), `SND_HDA_INTEL` + `SND_HDA_CODEC_HDMI` and
  `SND_USB_AUDIO`. `CONFIG_SND_PCM_OSS` is off.
- Without hardware use `module-null-sink` / `module-null-source`
  (`dominux audio load-module`), `DXA_NO_ALSA=1`, or a QEMU `intel-hda` /
  `virtio-snd` device.
- Device/profile/port fixtures can point `sysfs_root`/`proc_root` (or
  `DXA_SYSFS_ROOT`/`DXA_PROC_ROOT`) at a temporary directory containing
  `class/sound/cardN/{id,device,jack,eld}` and `asound/pcm`.
- Bluetooth tests inject a fake D-Bus bus and fake engine; `paplay`/`parec`
  against a real/QEMU A2DP headset is an optional hardware check.

## Non-goals

This is not a DAW audio backend: JACK, sndio, `wpctl`/WirePlumber, embedded
PipeWire, professional multi-client low-latency graph routing, LV2/VST hosts
and ALSA sequencer/MIDI routing are explicitly out of scope. The goal is
desktop playback/capture, Pulse/PipeWire client compatibility and predictable
low-latency stereo/ surround routing.
