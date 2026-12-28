# AUDIO-SERVER — builtin sound server (PulseAudio/PipeWire compatible)

- Status: proposed
- Date: 2026-12-27
- Consumes: [`../adr/ADR-0001-subsystem-isolation.md`](../adr/ADR-0001-subsystem-isolation.md),
  [`../adr/ADR-0002-vendoring-and-bundling.md`](../adr/ADR-0002-vendoring-and-bundling.md),
  [`../adr/ADR-0003-native-abi-layering.md`](../adr/ADR-0003-native-abi-layering.md),
  [`SUBSYSTEMS.md`](./SUBSYSTEMS.md), [`VENDORING.md`](./VENDORING.md)
- Binds: `src/audio/*`, `src/subsystems/audio/*`, `src/tray/audio/*`, `native/audio/*`,
  `src/backend/*`, `tools/service/catalog/audio.js`, `tools/cli/audio.js`, `tools/session/*`,
  `kernel/dominux.config`, `native/libs.manifest`, `scripts/build-release.sh`, `scripts/standalone.js`
- Naming: the feature is `audio` (`libdominux-audio.so.1`, `dxa_*`, `native/audio/`), aligned in
  ADR-0002/0003 and VENDORING §5.3; Pulse wire codec lives in JS (`src/audio/pulse/*`).

---

## 1. Current state

- **PipeWire is only a client today.** `native/pw.h`, `native/pw.c`, `native/pw_load.c`,
  `native/pw_registry.c`, `native/pw_params.c`, `native/pw_action.c`, `native/pw_json.c` and
  `native/pw_levels.c` implement the `dxpw_*` ABI inside `libdominux.so.1`. `pw_load.c`
  `dlopen`s `libpipewire-0.3.so.0` (`RTLD_NOW | RTLD_LOCAL`), binds 14 core symbols plus 7 optional
  stream symbols, and returns `-1` with a reason when the library is absent. `pw.c` owns one
  `pw_thread_loop`; `pw_registry.c` watches `Node`, `Device` and `Metadata` globals and filters
  `Audio/*` classes; `pw_json.c` publishes one JSON snapshot into a fixed buffer; `pw_levels.c`
  opens two hidden capture streams named `dominux-level-sink` / `dominux-level-source`. There is no
  server side, no Pulse socket and no audio device backend.
- **Tray audio is a PipeWire client UI.** `src/tray/audio/backend.js` binds `dxpw_*` on
  `libdominux.so.1`; `index.js` polls the snapshot every 1 s, reconciles every 30 s, retries a failed
  backend every 30 s, and degrades to a dim element. `state.js` normalizes the snapshot
  (`sink`, `source`, `devices[]`, `nodes[]`); `menu.js` renders sinks, sources, streams, cards,
  profiles and ports; `perform.js` applies optimistic updates; `scale.js` converts linear amplitude
  to the cubic UI percentage used by PulseAudio/PipeWire clients. `tests/tray-audio*.test.js`
  inject a fake backend and never touch PipeWire.
- **Session sound is an external component.** `tools/session/components.js` defines `sound` with
  binaries `['pipewire', 'pulseaudio']`, `inheritEnv: ['PIPEWIRE_REMOTE', 'PULSE_SERVER']`,
  `sockets: ['pipewire-0', 'pulse/native']`, and distro package names. `tools/session/plan.js`
  (`sound_commands`) spawns either `pulseaudio` or `pipewire` + `wireplumber` + `pipewire-pulse`;
  `tools/session/children.js` supervises them with the old flat entry list;
  `tools/session/env.js` / `component_env()` set `PIPEWIRE_RUNTIME_DIR` but not `PULSE_SERVER`.
  ADR-0001 / `SUBSYSTEMS.md` replace this ad-hoc spawning with the `audio` catalog service.
- **Kernel rig has no sound.** `kernel/dominux.config` ends with `# CONFIG_SOUND is not set` and
  `# CONFIG_SND is not set`; the initramfs has no ALSA or audio device nodes beyond devtmpfs.
- **Adjacent audio consumer.** jsrex `rt-audio` (`crates/rt-audio/Cargo.toml`, `src/live.rs`) uses
  `cpal` 0.18.2 with the `pipewire` feature only; `docs/api/audio.md` describes Web Audio going
  through PipeWire with an ALSA fallback. A builtin Pulse server does not automatically capture
  `cpal` unless cpal's pulse/ALSA path or our PipeWire native subset is used.
- **Build/ABI foundations.** `native/Makefile` still mixes base syscalls, the PipeWire client and
  WebKit popup; `tools/cli/layout.js` hardcodes `NATIVE_LIBS` as two libraries,
  `scripts/build-release.sh` stages only those two, and there is no feature `.so`, manifest or
  size budget yet. ADR-0002 / ADR-0003 / `VENDORING.md` define the feature `.so` pattern this spec
  follows.
- **Service model foundations.** `docs/specs/SUBSYSTEMS.md` defines the `audio` catalog record,
  worker contract (`dominux service exec audio`), socket activation, readiness via
  `$NOTIFY_SOCKET`, paths, logs, resolution modes and client environment. This spec implements the
  audio feature inside those contracts and does not invent a second launch path.

---

## 2. Scope and compatibility matrix

### 2.1 Staged interpretation

`PipeWire compatible` means the following stages, in order. Embedding the PipeWire daemon,
WirePlumber, or the PulseAudio daemon is **not** part of any stage (ADR-0002 forbids the
PulseAudio daemon and excludes the PipeWire daemon from the size budget).

| Stage | Contract | Third-party clients that work |
| --- | --- | --- |
| **S1 (M1)** | PulseAudio native protocol over `pulse/native` with an own ALSA/mixing backend | `paplay`, `parec`, `pacat`, `pactl` basics, libpulse apps (Firefox/Chromium, SDL, mpv `--ao=pulse`), ALSA pulse plugin |
| **S2 (M2)** | Cards/profiles/ports, module null-sink/source, hotplug/routing, moves, buffer attrs, more formats/channels | Full `pactl` device control, desktop device switching, per-app restore |
| **S3 (M3)** | PipeWire native protocol subset on `pipewire-0` with minimal in-server policy | `pw-cli`, `pw-dump`, `pw-play`, `pw-record`, `pw-cat`, `pw-link`, `mpv --ao=pipewire` (where built with it) |
| **S4 (M4)** | A2DP Bluetooth audio through the dominux Bluetooth stack | A2DP sink/source (SBC), `paplay`/`parec` and ordinary Pulse clients |
| **S5 (M5)** | Low-latency tuning and diagnostics | Low-latency desktop/game/DAW-adjacent use; no JACK API |

Explicit non-goals: `wpctl` / WirePlumber IPC and session policy, JACK/`pipewire-jack`
compatibility, `sndio`, PulseAudio daemon / `libpulsecore`, embedded PipeWire or WirePlumber
daemon, PulseAudio network modules (`module-native-protocol-tcp`, tunnels, zeroconf), full Pulse
module ecosystem (`combine-sink`, `remap-source`, `echo-cancel`), HFP/SCO telephony, non-SBC A2DP
codecs initially, MIDI/ALSA sequencer, and PipeWire video/screen-capture/portal protocols.

### 2.2 PulseAudio native protocol coverage

Wire format: `AF_UNIX` `SOCK_STREAM` on the manager-created `pulse/native` socket; initial
auth handshake with protocol version and 256-byte cookie, then `pstream` packet descriptors
(length, channel, 64-bit offset, flags) carrying tagstruct payloads; `SCM_RIGHTS` fd passing for
memfd/memblock channels. `PA_PROTOCOL_VERSION` is reported conservatively and negotiated down;
only implemented commands are advertised. `SERVER_INFO.cookie` is a random `u32` that changes on
each service start so clients detect restarts.

| Area | S1 (M1) | S2 (M2) | Later / out |
| --- | --- | --- | --- |
| Auth | protocol version, cookie (`PULSE_COOKIE` / `$XDG_CONFIG_HOME/pulse/cookie`, 0600), `SO_PEERCRED` same-uid via `dx_peer_cred`, peer-name/exit | — | anonymous auth configurable (default off) |
| Framing | pstream header, tagstruct types (string/null/u32/u64/sample spec/channel map/cvolume/proplist/format/arbitrary), padding, fd passing, buffered partial reads | fuzz/robustness | — |
| Server objects | `GET_SERVER_INFO`, `STAT`, `SET_CLIENT_NAME`, client info/list, `EXIT` | — | `GET_SAMPLE_INFO`/upload/play-sample out |
| Device objects | sink/source info/list, sink-input/source-output info/list, default sink/source, monitor source per sink | cards, profiles, ports, suspend state, module info/list + load/unload (`module-null-sink`, `module-null-source`) | `module-combine-sink`, `remap`, `loopback` optional |
| Control | set sink/source/sink-input/source-output volume and mute, set default, kill client/stream | move sink-input/source-output, set card profile, set sink/source port, suspend sink/source | flat-volume toggle default off, per-app restore in S2 |
| Streams | create/delete playback and record; cork, flush, drain, prebuf, trigger; latency; request/started/underrun/suspended/moved events; per-stream volume/mute | `SET_*_STREAM_BUFFER_ATTR`, proplist updates, variable `tlength`/`prebuf`/`minreq`/`fragsize` | variable rate out |
| Buffers | socket memblock fallback first, then memfd SHM rings (server-created memfd, client mmap, offsets in packet header) | buffer-attr-driven rings | — |
| Formats | S16LE, S24_32LE, S32LE, FLOAT32LE; mono/stereo; sample rates accepted and resampled to device rate | S16BE, S24LE (3-byte), S24BE, S32BE, FLOAT32BE; 5.1/7.1 maps and remix | U8/ALAW/ULAW optional |
| Channels / volume | per-channel cvolume in `PA_VOLUME_NORM` units with cubic conversion; mute; app/stream volume | channel remix matrix, hardware-mixer policy, persistence | — |
| Subscriptions | `SUBSCRIBE` mask and SINK/SOURCE/SINK_INPUT/SOURCE_OUTPUT/CLIENT/MODULE/CARD/SERVER new/change/remove events | complete event coverage + server restart cookie | — |
| Modules | report built-in pseudo-modules only; unknown load returns a clean Pulse error | null sink/source load/unload | other modules error |
| Latency/timing | `GET_PLAYBACK_LATENCY`/`GET_RECORD_LATENCY` from ALSA delay/htimestamp + queued/resampler frames | timing flags `ADJUST_LATENCY`, `INTERPOLATE_TIMING`, `AUTO_TIMING_UPDATE`; underrun reporting | — |

### 2.3 Client compatibility matrix

| Client | Protocol | Works after | Notes / gate |
| --- | --- | --- | --- |
| `paplay`, `parec`, `pacat` | Pulse | M1 | WAV/PCM files; monitor capture; latency |
| `pactl info/list/set-*` | Pulse | M1 | cards/modules/port commands complete in M2 |
| Firefox (cubeb via libpulse) | Pulse | M1–M2 | timing/latency, device list and change events, FLOAT32LE/S16LE, per-stream volume |
| Chromium (AudioManagerPulse) | Pulse | M1–M2 | subscription updates, `PA_STREAM_START_CORKED`, FLOAT32LE/S16LE |
| SDL2/SDL3 (`SDL_AUDIODRIVER=pulseaudio`) | Pulse | M1 | buffer attrs and latency queries |
| mpv `--ao=pulse` | Pulse | M1 | timing callbacks; `--ao=pipewire` is M3 |
| ALSA pulse plugin (`aplay -D pulse`) | Pulse | M1 | requires host ALSA config routing; docs/optional config in M2 |
| `pw-cli`, `pw-dump`, `pw-link` | PipeWire native | M3 | introspection/link commands |
| `pw-play`, `pw-record`, `pw-cat`, `mpv --ao=pipewire` | PipeWire native | M3 | needs client-node/client-stream transport |
| `wpctl` | WirePlumber IPC | not supported | documented non-goal |
| JACK clients, `sndio` | JACK / sndio | out of scope | no compatibility layer |

### 2.4 Formats, channels and volume contract

- Client sample formats are negotiated per stream through the Pulse sample spec; internal mixing
  is float32, device output is chosen from ALSA-supported formats (prefer FLOAT32LE, S32LE, S16LE).
- Client rates are accepted from 8 kHz to 192 kHz and resampled to the device rate; equal rates
  bypass the resampler. Device hw_params selects the card's native rate (prefer 48 kHz).
- Channel maps support mono and stereo in M1; surround maps/remix in M2. Unknown channel positions
  are rejected with a protocol error, never a crash.
- Pulse volume values use `PA_VOLUME_NORM` with cubic software conversion; the existing
  `src/tray/audio/scale.js` convention is the same cubic relation. Flat volumes are a config option
  (`flat_volumes`, default `false`); per-app volume/mute is always available.
- Buffer attributes (`maxlength`, `tlength`, `prebuf`, `minreq`, `fragsize`) map to per-stream
  rings bounded by server min/max latency configuration (default target 20–25 ms, configurable down
  to low-latency presets in M5).

---

## 3. Consuming ADR-0001 and SUBSYSTEMS

### 3.1 Catalog definition

`tools/service/catalog/audio.js` exports the frozen record from `SUBSYSTEMS.md` §3.3:

```json
{
  "name": "audio",
  "description": "dominux sound server (PulseAudio/PipeWire compatible)",
  "scope": "session",
  "kind": "daemon",
  "provides": ["pulse", "pipewire"],
  "component": "sound",
  "exec": { "builtin": "audio" },
  "inherit": "nested",
  "prefer": "builtin",
  "wants": ["dbus"],
  "after": ["dbus"],
  "sockets": [
    { "name": "pulse", "path": "pulse/native", "mode": 384, "activation": "eager" },
    { "name": "pipewire", "path": "pipewire-0", "mode": 384, "activation": "eager" }
  ],
  "ready": "notify",
  "groups": ["audio"],
  "devices": ["/dev/snd"],
  "cgroup": { "tasksMax": 256, "memoryHigh": "512M" },
  "env": { "PULSE_RUNTIME_PATH": "{runtime}/pulse", "PIPEWIRE_RUNTIME_DIR": "{runtime}" },
  "health": { "kind": "socket", "path": "pulse/native" },
  "enabledBy": ["dominux"]
}
```

- Defaults from `SUBSYSTEMS.md` §3.1 apply: `restart: on-failure`, backoff
  `500 ms × 2 → 8 s`, `startLimit: { count: 5, intervalSec: 10 }`, `stableSec: 60`,
  `stopTimeoutSec: 5`, `killSignal: SIGTERM`, `readyTimeoutSec: 30`, `log: auto`,
  `runtimeDir: services/audio` (private per-service runtime), `stateDir: audio` (relative to the
  session state root).
- `groups: ['audio']` is a supplementary group hint for `/dev/snd` fallback, as in `SUBSYSTEMS.md`
  §11; `user`/`group`/`capabilities` remain rejected for session scope.
- `component: 'sound'` keeps package/bundle lookup in `tools/session/components.js`; external
  `pipewire`/`wireplumber`/`pipewire-pulse` and `pulseaudio` remain external catalog entries or
  resolution helpers (`audio-session` / `audio-pulse` expansion per `SUBSYSTEMS.md` §4).
- `wants`/`after: ['dbus']` is what lets the worker publish the optional `dominux`
  audio control interface (below) without making audio depend on a bus.
- Sockets are manager-created: `pulse` at `<runtime>/pulse/native` (parent `pulse/` 0700) and
  `pipewire` at `<runtime>/pipewire-0`, both mode `0600`, `activation: eager`, `Accept=no`.
  The worker receives them on activation fds and never binds or unlinks them under a manager.

### 3.2 Worker entry, activation and lifecycle

- `src/subsystems/index.js` exports `WORKERS = { ..., audio: run_audio }`; the module is imported by
  `src/service/worker.js` and `scripts/standalone.js` (directly or via `src/service/worker.js`).
- Manager invocation: `dominux service exec audio` (source checkout:
  `jsrex run <share>/tools/dominux.js service exec audio`). `src/subsystems/audio/index.js`
  exports `run_audio(ctx)` with `ctx = { env, runtime, state, log, listen(name), ready(), status(text),
  stopping(), watchdog(), signal }` per `SUBSYSTEMS.md` §5.1; it returns a promise that resolves
  when the service should exit. No worker daemonizes.
- Activation:
  - Under systemd: `LISTEN_PID` equals the worker pid, `LISTEN_FDS=2`,
    `LISTEN_FDNAMES=pulse:pipewire`; fds 3 and 4.
  - Under the built-in supervisor: `DOMINUX_ACTIVATION=1`, `DOMINUX_LISTEN_FDS=2`,
    `DOMINUX_LISTEN_NAMES=pulse:pipewire`; fds 3 and 4.
  - `src/service/activation.js` parses the fds; a declared socket missing while activation env is
    present is an initialization error, exit `2`.
  - Before M3 the worker accepts connections on the `pipewire` fd and closes them politely with a
    one-line log (the socket is already declared/advertised by the manager); M3 implements the
    protocol on the same fd.
- Standalone mode (tests): with no activation env and `DOMINUX_RUNTIME_DIR` (or
  `DOMINUX_STANDALONE=1`) the worker self-binds its declared `pulse/native` and `pipewire-0`
  sockets (unlink only a stale socket at the exact path, bind mode 0600, listen backlog 64) and
  serves without a supervisor; it ignores `NOTIFY_SOCKET` absence and logs to stderr.
- Readiness:
  - Send `READY=1` via `rt:systemd.notify()` once config/state are loaded, listeners are being
    accepted (or self-bound), the engine has started (including the degraded no-ALSA mode), and
    the Pulse auth handshake path is active.
  - Send `STATUS=<one line>` with device/mixer summary or degraded reason (`no ALSA`, `no sinks`,
    `pulse ready`), `STOPPING=1` on SIGTERM/SIGINT, and `WATCHDOG=1` only if a future definition
    sets `watchdogSec`.
  - `stopping`/SIGTERM closes listeners, stops accepting, flushes/drains active streams
    best-effort, stops engine threads, flushes state file, disposes watchers and exits `0` within
    `stopTimeoutSec`; the supervisor then SIGKILLs if needed.
- Exit codes: `0` clean stop; `1` runtime failure; `2` configuration/usage error (bad env, missing
  activation fd, invalid config JSON); `75` temporary failure (for example no usable device and
  policy says temporary); fatal signals reported by supervisor as crash. Worker installs
  `SIGTERM`/`SIGINT` via `rt:os.onSignal` + `rt:signals.effect`; never installs handlers for
  `SIGKILL`/`SIGSTOP`.
- Environment consumed: `DOMINUX_SERVICE`, `DOMINUX_SCOPE`, `DOMINUX_RUNTIME_DIR`,
  `DOMINUX_SERVICE_STATE_DIR`, `DOMINUX_SESSION_ID`, `NOTIFY_SOCKET`, activation variables,
  `PULSE_SERVER`, `PIPEWIRE_REMOTE`, `PIPEWIRE_RUNTIME_DIR`, `PULSE_RUNTIME_PATH`, `DISPLAY`,
  `DBUS_SESSION_BUS_ADDRESS` (when dbus owned/inherited), `LD_LIBRARY_PATH`, `DOMINUX_SHIM`,
  `DOMINUX_ROOT`, `HOME`/`PATH`/`XDG_RUNTIME_DIR`. Paths are read from the environment; the worker
  never recomputes them from `HOME` or `STATE_DIR`.
- Paths:
  - Runtime root `DOMINUX_RUNTIME_DIR` = `<STATE_DIR>/runtime/<session-id>` (session scope);
    private worker runtime `${DOMINUX_RUNTIME_DIR}/services/audio` (created 0700 by manager).
  - Sockets `${DOMINUX_RUNTIME_DIR}/pulse/native` and `${DOMINUX_RUNTIME_DIR}/pipewire-0`.
  - State `DOMINUX_SERVICE_STATE_DIR` = `<STATE_DIR>/service/<session-id>/audio`; config
    `$XDG_CONFIG_HOME/dominux/audio.json` (read-only), persistent state
    `state.json` in `DOMINUX_SERVICE_STATE_DIR`, log `${STATE_DIR}/logs/<session-id>/audio.log`
    under the built-in supervisor or journal under systemd.
  - Client-facing env exported by the session coordinator after resolution:
    `PULSE_SERVER=unix:<runtime>/pulse/native`, `PIPEWIRE_REMOTE=<runtime>/pipewire-0`,
    `PIPEWIRE_RUNTIME_DIR=<runtime>`; inherited host values remain for `inherit` mode.

### 3.3 Resolution modes and CLI flags

Resolution follows `SUBSYSTEMS.md` §4 (pure `tools/service/resolve.js` consuming the
`tools/session/probe.js` context and `tools/session/components.js` external names):

- Modes: `inherit`, `builtin`, `system`, `bundle`, `disabled`, `missing`.
- Audio default after an explicit user choice: `inherit(nested) → builtin → system
  (pipewire + wireplumber + pipewire-pulse, else pulseaudio) → bundle → missing`.
  `inherit` requires nested session (or `--inherit`) and a live host contract: env
  `PULSE_SERVER`/`PIPEWIRE_REMOTE` or host runtime socket `pulse/native`/`pipewire-0`.
- CLI and profile overrides: `--inherit`, `--builtin`, `--system`, `--bundle`,
  profile `services.audio` or `~/.config/dominux/services.json` value
  `"builtin"|"system"|"bundle"|"inherit"|"off"`; `off` → `disabled`.
- `builtin` is available iff `audio` is a key in `WORKERS`; `system` uses the existing
  `COMPONENTS.sound` binary list; `bundle` uses the `contrib/bundle/sound/` drop-in.
- The audio service is `enabledBy: ['dominux']`; `minimal`/`bare` leave it disabled unless the
  profile enables `audio` (legacy `components` profiles map `sound` to the `audio` service).
- Double-manage guard is the supervisor's: if a live foreign socket exists at the declared path,
  the manager resolves to `host`/`inherit` and does not spawn; a stale socket is rebound only by
  the manager (§6.6 of `SUBSYSTEMS.md`).

### 3.4 Tray provider and CLI selector contract

The tray is not a second client protocol. The builtin worker publishes an optional session D-Bus
interface; the tray and CLI select backends in this order:

1. **Builtin service** — when the resolved audio service is active/present and the session bus has
   `org.dominux.Audio` at `/org/dominux/Audio`, use `src/audio/client.js`. Methods:
   `GetSnapshot() -> s` (the same JSON schema as `dxpw_snapshot`, including `sink`, `source`,
   `devices`, `nodes`, `levels`), `GetLevels() -> a(d)` (sink L/R, source L/R),
   `SetDefault(s, b)`, `SetVolume(u, ad)`, `SetMute(u, b)`, `SetProfile(u, i)`,
   `SetPort(u, i)`, `MoveStream(u, u)`; signal `StateChanged(u version)` announces state changes
   (clients may also poll). The worker owns this name using `src/dbus` when a bus is available;
   audio works fully without it because `wants dbus` is optional.
2. **External/inherited PipeWire** — the existing `dxpw_*` client in
   `src/tray/audio/backend_pipewire.js` (moved from `backend.js`), used when the session resolved
   `sound` to `inherit`/`system`/`bundle` with a live PipeWire socket or host env.
3. **Fallback** — an `Error` value that the provider renders as the dim/offline element; the
   provider retries with its existing 30 s policy.

`src/tray/audio/backend.js` becomes the selector (`create_audio_backend({ env, bus, pipewire })`)
with injectable dependencies; `state.js` remains the normalizer, and the menu footer names the
active backend (`audio` vs `pipewire`). `tools/cli/audio.js` (`dominux audio status|devices|default|
volume|mute|profile|port`) uses the same D-Bus client and falls back to reading the worker's
`state.json` snapshot read-only; mutations require the bus and return a clear error value.

### 3.5 State, persistence and security

- Config `~/.config/dominux/audio.json`: latency preset, preferred sample rate, `flat_volumes`
  (default `false`), `suspend_timeout_ms`, per-app/device restore, device allowlist, protocol
  toggles, hardware-mixer policy. Unknown/bad values produce an error value and service exit `2`
  for invalid config JSON.
- Persistent state `state.json` in `DOMINUX_SERVICE_STATE_DIR`: default sink/source by stable
  device name, device/node volume/mute/profile/port, per-app stream volume, written atomically
  (temp + rename) on change; missing state falls back to the first available device.
- Auth cookie: `$PULSE_COOKIE` if set, else `$XDG_CONFIG_HOME/pulse/cookie`; create 256 random bytes
  mode `0600` if absent, never overwrite an existing cookie. Authenticate matching cookie and
  `SO_PEERCRED` same-uid; mismatches close the connection without a reply. Socket mode is 0600 in
  the manager's private 0700 runtime directory.
- The `audio` group / `/dev/snd` access is handled by logind `uaccess` or group membership; the
  worker never requires root or capabilities in session scope. `doctor` reports `/dev/snd`
  readability, group membership, libasound presence, and audio service health.

---

## 4. Consuming ADR-0002, ADR-0003 and VENDORING

### 4.1 Dependency ladder decisions

| Dependency / capability | Rung | Decision and constraints |
| --- | --- | --- |
| Sound server core, mixing, Pulse wire subset, PipeWire subset | **b** (own C/JS) | Own implementation; no PulseAudio daemon (`libpulsecore` effectively GPL-2+, forbidden); no embedded PipeWire/WirePlumber daemon; `libpulse` is optional client system `dlopen` only and never vendored. |
| ALSA hardware backend | **e** (conditional LGPL) | `dlopen("libasound.so.2")` with a checked required/optional symbol table and graceful `DXA_NO_LIB` degradation. Never link `-lasound`; never static-link LGPL into `libdominux-audio.so.1`. A kernel PCM backend via rung **a/b** is a later fallback for hosts without libasound. |
| Resampling / DSP | **c** (BSD) | Vendor **speexdsp** (BSD-3-Clause, verify pinned license) into `native/vendor/speexdsp/` and build a deterministic `libspeexdsp.a` linked only into `libdominux-audio.so.1`. **libsamplerate** (BSD-2-Clause) is the alternate if chosen; **soxr** (LGPL-2.1+) is never static and may only be optional system `dlopen` (or omitted). |
| Existing PipeWire client | **e** | Keep `native/pw*.c` and `dxpw_*` as-is for host/system/inherited PipeWire and for the `pipewire` feature; `libpipewire-0.3.so.0` stays a `dlopen` client, not a server dependency. |
| Bluetooth A2DP SBC | **b** own code preferred, **e/conditional** libsbc | Own SBC codec preferred; otherwise libsbc (LGPL-2.1+ library; GPL tools excluded) only as system `dlopen` or separate replaceable `.so` with notices/relink path; follow `BLUETOOTH.md` and VENDORING. |
| Pulse client compatibility library (`libpulse`) | **e** optional | Not used in the server; optional client-side system `dlopen` only, no vendoring. |
| Kernel/device discovery/hotplug | **a** | `/dev/snd`, `/proc/asound`, `/sys/class/sound`, `NETLINK_KOBJECT_UEVENT` via own code; no libudev (LGPL-2.1+). |

### 4.2 Feature `.so` and flat ABI

`native/audio/` builds `libdominux-audio.so.1` (SONAME, hidden visibility, version script
`native/audio/audio.map` exporting only `dxa_*`; `-Wl,--exclude-libs,ALL -Wl,--gc-sections
-Wl,-z,defs`; NEEDED only the C runtime; deterministic vendored archive; stripped in release; cap
≤ 1.5 MiB stripped). `native/audio/README.md` records the rung choices, versions, source SHA-256,
exclusions and why lower/higher rungs are not used. `native/libs.manifest` gets the entry (for
example `libdominux-audio.so.1 libdominux-audio.so audio static no dxa_*`) plus SHA-256,
license, and ABI symbols; `native/budget.json` adds the sound-feature cap; `scripts/audit-native.sh`
checks exports/NEEDED; `scripts/vendor.sh --verify` checks speexdsp's `SOURCE`/tarball SHA-256.

`native/audio/audio.h` is the complete contract (mirroring ADR-0003):

- Constants: `DXA_OK 0`, `DXA_ERR -1`, `DXA_NO_LIB -2` (required ALSA-lib or symbol missing),
  `DXA_NOT_FOUND -3`, `DXA_BUSY -4`, `DXA_ABI_VERSION 1`.
- Lifecycle and loop:
  - `int dxa_abi(void);` — additive ABI version; adapter rejects mismatches with an `Error`.
  - `int dxa_start(const char *config_json);` — starts engine threads and device scan; returns
    `DXA_NO_LIB` when libasound is unavailable (worker continues in degraded/no-device mode);
    `void dxa_stop(void);`.
  - `const char *dxa_error(void);` — host-owned message valid until next call/dispatch.
  - `int dxa_fd(void);` — pollable wake fd (eventfd/pipe), `-1` when none; library-owned, receiver
    must not close.
  - `int dxa_dispatch(int timeout_ms);` — bounded, called from the worker tick; drains wake events
    into a fixed event ring; never invokes JS callbacks.
  - `uint32_t dxa_version(void);` — monotonically increasing snapshot version.
  - `int dxa_snapshot(void);` / `void *dxa_buffer(void);` — writes JSON snapshot into the fixed
    internal buffer and returns its length when the version changed since the last snapshot,
    `0` when unchanged, negative on error; buffer pointer valid until next call/dispatch and
    copied with `readMemory` immediately.
  - `int dxa_events(void *out, int capacity);` — copies fixed `dxa_event` records
    (`int32_t kind; uint32_t id; int64_t a; int64_t b; uint32_t flags; uint32_t reserved;`,
    offsets verified by `native/layout.c`) for stream requests/positions, xruns, device
    add/remove/profile/port, drain completion; no callbacks from audio threads.
  - `int dxa_levels(float *out, int capacity);` — `[sink_l, sink_r, source_l, source_r]` linear
    peaks, returns 4 or 0.
- Commands (all return negative codes and never throw/abort):
  - `dxa_stream_create(int direction, int format, int rate, int channels, int ring_frames,
    uint32_t *id)`, `dxa_stream_attach_memfd(uint32_t id, int fd, long long size)` (engine
    duplicates the fd; caller retains it), `dxa_stream_push`/`dxa_stream_pull` (socket-memblock
    fallback), `dxa_stream_set_target`, `dxa_stream_set_volume`, `dxa_stream_set_mute`,
    `dxa_stream_start`, `dxa_stream_cork`, `dxa_stream_flush`, `dxa_stream_drain`,
    `dxa_stream_destroy`, `dxa_stream_latency(uint32_t id, long long *usec)`,
    `dxa_stream_position(uint32_t id, long long *frames)`.
  - `dxa_set_default(const char *name, int source)`, `dxa_set_volume(uint32_t id, const float
    *linear, int channels)`, `dxa_set_mute(uint32_t id, int mute)`, `dxa_set_profile(uint32_t
    device, int profile)`, `dxa_set_port(uint32_t id, int direction, int port)`,
    `dxa_suspend(uint32_t id, int suspend)`, additive `dxa_null_sink` in M2.
- Ownership/threading: the `.so` owns audio threads, device handles, rings and the wake fd. Work
  published from those threads is mutex-protected snapshot/version + event ring only; JS polls
  `dxa_fd()` and calls `dxa_dispatch()`/`dxa_snapshot()` from the worker's single loop. No blocking
  FFI calls on the JS isolate, no callbacks from worker threads, no global data symbols, no
  vendor types in the header.

### 4.3 Backend, mixing, timing and device details

- **ALSA (rung e)**: checked symbol table for `snd_pcm_open`, `snd_pcm_close`,
  `snd_pcm_hw_params_*` (size/free/any/current/set_access/set_format/set_channels/set_rate_near/
  test/set_period_size_near/set_buffer_size_near), `snd_pcm_sw_params_*`, `snd_pcm_prepare`,
  `snd_pcm_start`, `snd_pcm_drop`, `snd_pcm_drain`, `snd_pcm_mmap_begin/commit`,
  `snd_pcm_avail_update`, `snd_pcm_delay`, `snd_pcm_status_*` (malloc/free/get_state/
  get_delay/get_htimestamp), `snd_pcm_recover`, `snd_pcm_wait`, `snd_pcm_poll_descriptors`,
  `snd_strerror`; optional control/mixer/UCM symbols (`snd_ctl_open`, `snd_hctl_open`,
  `snd_mixer_open`, `snd_use_case_mgr_open`) for M2. Missing required library/symbol →
  `DXA_NO_LIB`, engine runs degraded with no hardware sinks and status text; features/tests still
  run. Open explicit `hw:C,D` names (never `default`), so ALSA plugins cannot recurse or bypass
  the server.
- **Devices**: initial `/proc/asound` + `/sys/class/sound` enumeration and libasound open-probe
  for formats/rates; stable names derived from sysfs PCI/USB topology and PCM role
  (`alsa_output.pci-...analog-stereo`, `...hdmi-stereo`, `alsa_input...`), descriptions from
  sysfs/card `id`/`name`. M2 adds cards, profiles, ports, jack presence (`Headphone Jack`,
  `IEC958` controls, HDMI ELD) and hotplug via `NETLINK_KOBJECT_UEVENT` + sysfs rescan/debounce.
- **Mix graph**: service-internal model of device sinks/sources, monitor sources, null sinks and
  stream inputs/outputs; float32 mixing, per-channel volume/mute, simple remix matrix, monitor
  mirror; preallocated nodes/rings, no allocation on audio thread; control API mutates under a
  short mutex.
- **Format/resampling**: interleaved S16LE/S24_32LE/S32LE/FLOAT32LE in M1 (extended in M2);
  conversion with optional TPDF dither when reducing to S16; vendored speexdsp per-stream resampler
  preserving state across periods; bypass when client rate equals device rate; latency reports
  include resampler delay.
- **Timing/buffers**: period-sized blocks (default 1024 frames @ 48 kHz, 3 periods for desktop),
  mmap data path, `snd_pcm_delay` + `snd_pcm_status_get_htimestamp` monotonic timestamps with
  timerfd wakeup fallback, xrun recovery (`-EPIPE`/`-ESTRPIPE`, silence refill, counter/log), idle
  suspend after `suspend_timeout_ms` (close/drop PCM and reopen on demand).
- **Pulse wire layer (M1)**: pure JS codec and session state in `src/audio/pulse/*` over the
  worker's base-shim socket I/O; tagstruct/pstream pure functions over `Uint8Array` with golden
  byte tests; stream buffers map to engine rings; SHM memfd negotiation uses `dx_memfd_create`/
  `dx_send_fds`/`dx_recv_fds`; socket memblock fallback copies into engine rings explicitly.
  Client requests/latency calculations use engine position/latency queries and the pulse volume
  cubic mapping. No per-sample JS loops.
- **PipeWire subset (M3)**: own framing/registry/core/node/port/link/factory/metadata and
  client-node/client-stream transport in `src/audio/pw/*` (SPA pod codec included), backed by the
  same engine rings; internal autoconnect policy links stream nodes to the default sink/source;
  no session-manager process.

---

## 5. Module / file layout and build integration

### 5.1 JS runtime

```
src/audio/
  backend.js             # the one rt:ffi adapter for libdominux-audio.so.1 (dxa_* symbols,
                         # open_native path resolution, dxa_abi check, Error/null fallback)
  config.js              # audio.json defaults/merge/validation (error values)
  model.js               # snapshot normalization shared with tray/CLI (state.js compatible)
  client.js              # org.dominux.Audio D-Bus client (tray, CLI)
  pulse/
    constants.js         # commands, objects, events, sample formats, channel positions, volumes
    tagstruct.js         # tag header/payload encode/decode (pure)
    pstream.js           # packet descriptor framing, buffered reader/writer, fd passing
    proplist.js          # proplist encode/decode
    sample.js            # sample spec, channel map, cvolume helpers
    serialize.js         # server/sink/source/stream/client/card/module/port reply encoders
    auth.js              # cookie, SO_PEERCRED, version negotiation
    session.js           # per-connection handshake/dispatch/subscription state
    stream.js            # buffer attrs, requests, latency, cork/flush/drain/prebuf
    dispatch.js          # command table
    handlers/{server,sinks,sources,streams,clients,modules,subscribe,cards}.js
  pw/                    # M3 PipeWire native subset: protocol.js, core.js, registry.js,
                         # node.js, port.js, link.js, factory.js, client_node.js,
                         # client_stream.js, spa.js, policy.js
src/subsystems/audio/
  index.js               # run_audio(ctx): worker entry, activation/standalone, signals, notify
  service.js             # config/state restore, engine start, socket accept loop
  loop.js                # dx_poll over listeners, client sockets, dxa_fd, timers
  state.js               # Pulse clients/streams/sinks/sources/cards/module records, events
  dbus.js                # optional org.dominux.Audio interface via src/dbus
  persistence.js         # state.json load/save, stream/device restore policy
```

`src/backend/shim.js` / `src/backend/sock.js` add base-shim wrappers (`dx_peer_cred`,
`dx_shutdown`, plus foundation `dx_socket_dgram_unix`/`dx_dup3` where not already present) and a
shared `open_native(name)` resolver used by `src/audio/backend.js`, `src/backend/shim.js` and
`src/wayland/display.js`; only these files name native symbols. The audio worker uses the base
shim's `dx_socket_unix`/`dx_accept`/`dx_recv_fds`/`dx_send_fds`/`dx_poll`/`dx_memfd_create` for
self-bind, protocol sockets and fd passing, and the new `dx_peer_cred` for auth.

### 5.2 Native, vendors and build staging

```
native/audio/
  audio.h                # public dxa_* ABI, constants, dxa_event, ownership notes
  audio.map              # global: dxa_*; local: *;
  audio.c                # lifecycle, state, mutex, versioned snapshot, event ring
  audio_alsa.c           # dlopen("libasound.so.2") table, PCM/control/mixer helpers
  audio_device.c         # cards/PCM enumeration, stable names, profiles/ports
  audio_worker.c         # device playback/capture threads, timerfd/poll, xrun recovery
  audio_mix.c            # float32 mix graph, channel remap, volume/mute, peaks
  audio_convert.c        # format conversions S16/S24_32/S32/F32 (+dither)
  audio_resample.c       # speexdsp binding (per-stream state)
  audio_ring.c           # memfd rings, mapping, atomic positions
  audio_clock.c          # ALSA delay/htimestamp latency model
  audio_hotplug.c        # netlink uevent/sysfs watcher
  audio_json.c           # snapshot/events JSON into fixed buffer
  audio_none.c           # degraded/null backend when ALSA is absent
  README.md              # rungs (b/e/c), upstream/sha, exclusions, fallback behavior
native/vendor/speexdsp/
  SOURCE LICENSE README.md include/ src/   # pinned upstream subset, deterministic .a
native/libs.manifest     # audio entry: name, aliases, hash, feature, linkage, symbols, license
native/budget.json       # audio feature <= 1.5 MiB stripped; total native <= 4 MiB
native/layout.c          # shared struct offsets (dxa_event) checked against JS tables
```

- `native/Makefile`: add `FEATURES` target `audio`, hidden visibility,
  version script, SONAME, `-Wl,--exclude-libs,ALL -Wl,--gc-sections -Wl,-z,defs`, deterministic
  `ar rcsD`, `native/build/`, `check-exports`, `check-needed`, `size-report`; base shim remains
  syscall-only and loses optional link dependencies per VENDORING M0/M1.
- `scripts/build-release.sh`: read `native/libs.manifest`; stage `libdominux-audio.so.1` (and
  other manifest libs) only when the `audio` feature is enabled; copy `THIRD_PARTY_NOTICES.md`,
  speexdsp `LICENSE`/`SOURCE`, and jsrex notices; export `SOURCE_DATE_EPOCH`; run
  `scripts/audit-native.sh`, `scripts/license-check.sh`, `scripts/size-budget.sh`; record
  per-lib sizes/hashes/NEEDED in `audit.log`. `scripts/build-standalone.sh` uses the same staging.
- `tools/cli/layout.js`: read manifest / `NATIVE_LIBS` and materialize all entries with hash
  checks; expose `open_native('libdominux-audio.so.1')` and `DOMINUX_AUDIO_LIB` for tests/dev;
  `tools/cli/install.js` copies manifest libs; `tools/cli/doctor.js` adds `native-libs`,
  `optional-deps` (ALSA present/degraded), `audio` (`/dev/snd`, audio group, service health) rows;
  `tools/cli/update.js`/`verify` cover materialized hashes.
- `scripts/standalone.js` statically imports `src/service/worker.js` (and therefore
  `src/subsystems/index.js` with `audio`); `tools/dominux.js` registers `subsystem` and `audio`
  commands; `tools/cli/help.js` documents `service exec` and `audio`.
- `tools/service/catalog/audio.js` (+ external helper definitions), `tools/service/resolve.js`,
  `tools/session/components.js`/`probe.js` updates per `SUBSYSTEMS.md`; `systemd/dominux-audio.
  {service,socket}` canonical templates rendered by `tools/service/render.js`.
- `kernel/dominux.config`: enable `CONFIG_SOUND=y`, `CONFIG_SND=y`, `CONFIG_SND_PCM=y`,
  `CONFIG_SND_TIMER=y`, `CONFIG_SND_HDA_INTEL=y` + HDA codec options, `CONFIG_SND_USB_AUDIO=y`,
  `CONFIG_SND_VIRTIO=y`, `CONFIG_SND_DUMMY=y`, `CONFIG_SND_ALOOP=y` for hardware-free rig tests.
- Docs/notices: new `docs/AUDIO.md` (config, devices, compatibility matrix, troubleshooting,
  non-goals); update `native/README.md`, `docs/BACKEND.md`, `docs/RELEASE.md`, `docs/BUNDLES.md`,
  `docs/CLI.md`, `docs/TRAY.md`, `docs/ARCHITECTURE.md`, `contrib/bundle/README.md`,
  `README.md`, `ROADMAP.md`, `THIRD_PARTY_NOTICES.md`.

### 5.3 Foundation alignment (incorporated)

ADR-0002/0003 and VENDORING §4.5/§5.3 now use the feature name `audio`
(`libdominux-audio.so.1`, `dxa_*`, `native/audio/`) and this spec's split: the Pulse wire
codec/session state lives in JS (`src/audio/pulse/*`) with the native `.so` owning
ALSA/mixing/resampling/rings. That matches the catalog service name, component, and directories,
and keeps wire codecs pure and JSON/byte-testable (`src/dbus`, X11 protocol) with pure `jsrex
test` codec/state tests; the C engine remains the only real-time audio path. If reviewers prefer
a C-side Pulse codec later, the same `dxa_*` ABI can host it with the names changed in
`native/libs.manifest`, `audio.map` and `audio.h`; no behavioral contract changes.

---

## 6. Milestones, acceptance tests and risks

All unit tests run under `jsrex test 'projects/dominux/tests/**/*.test.js'` and `sh scripts/check.sh`.
Unit tests never require systemd, X, a real D-Bus daemon, a sound card, or PipeWire: engine,
sockets, bus, clock and device probes are injectable, with fake engine/shim fixtures. Real-client
tests are opt-in scripts (skip cleanly when tools/devices are absent) and run on the rig with ALSA
`null`/`snd-dummy` or QEMU `intel-hda`/`virtio-snd`.

### 6.1 Milestones

**M0 — service skeleton and ABI stub**
- Add the `audio` catalog record and external `audio-session`/`audio-pulse` helpers; wire
  `audio: run_audio` into `src/subsystems/index.js` and static compile reachability.
- Worker `src/subsystems/audio/{index,service,loop}.js`: activation fd parsing, standalone
  self-bind, readiness/status/stopping notify, signal/exit-code handling, env/path usage.
- Base shim additions (`dx_peer_cred`, `dx_shutdown`) in `native/dominux_shim.{c,h}` and
  `src/backend/{shim,sock}.js`; shared `open_native` resolver.
- `native/audio/` skeleton and `libdominux-audio.so.1` with `dxa_abi`/start/stop/fd/dispatch/
  snapshot/error, hidden visibility/version script, no optional NEEDED; `src/audio/backend.js`
  adapter; manifest/budget/build/layout/install/doctor staging; kernel config additions.
- Acceptance: catalog/render/resolution tests (`inherit`/`builtin`/`system`/`bundle`/`disabled`/
  `missing`, `--inherit`/`--builtin`/`--system`/`--bundle`); worker fixture test with activation
  fds and standalone self-bind; missing-library/missing-symbol/ABI-mismatch fallback tests; no
  change to nested/inherit host behavior.

**M1 — PulseAudio playback/capture over ALSA**
- C engine: ALSA `dlopen` table and PCM configuration, device scan, worker threads with mmap,
  period/timerfd pacing and xrun recovery; float32 mix graph, format conversion, volume/mute,
  vendored speexdsp resampling, memfd rings, latency/clock, levels, snapshot/events; degraded
  no-libasound mode.
- JS Pulse protocol: tagstruct/pstream/proplist/sample/auth codec and session/stream/dispatch
  handlers; server info/stat, client naming/info, sink/source/stream introspection, defaults,
  volume/mute, create/delete/cork/flush/drain/prebuf/trigger/latency, subscribe, monitor source,
  memfd SHM + socket fallback, S16LE/S24_32LE/S32LE/FLOAT32LE, mono/stereo, arbitrary rates.
- Config/state persistence (`audio.json`, worker `state.json`), cubic volume mapping, per-stream
  volume, worker readiness/status/logging, optional `org.dominux.Audio` D-Bus interface, tray
  selector + CLI, existing `dxpw_*` preserved.
- Acceptance: pure codec golden-byte tests, state/policy tests, fake-engine adapter tests, worker
  activation/standalone/fallback tests; integration on ALSA `null`/`snd-dummy` and real host:
  `pactl info/list`, `paplay`, `parec`, `pactl subscribe`, volume/mute/default; manual
  Firefox/Chromium/SDL/mpv `--ao=pulse` checklist recorded in `docs/AUDIO.md`.

**M2 — cards, routing and desktop compatibility**
- C: multi-card devices with stable names, profiles/ports via ALSA control/mixer/UCM, jack/ELD
  presence, profile/port switching; hotplug netlink/sysfs; suspend-on-idle, move stream, buffer
  attrs, more formats and surround remap, xrun counters, null sink/source.
- JS: card/module handlers (`GET_CARD_INFO/LIST`, `SET_CARD_PROFILE`, `SET_SINK_PORT`,
  `SET_SOURCE_PORT`, module list/load/unload for null sink/source), move/kill, full subscription
  events, flat-volume option, per-app restore, tray device menu actions and CLI.
- ALSA compatibility docs/config (host pulse plugin; optional own ALSA config/plugin decision),
  doctor audio rows, documentation and bundle policy updates.
- Acceptance: fake cards/profiles/ports/hotplug/module tests; integration `pactl list cards`,
  `set-card-profile`, `set-sink-port`, `move-sink-input`, `load-module module-null-sink`,
  `subscribe`; QEMU `intel-hda`/`virtio-snd` hotplug; browser/SDL/mpv device-switch checklist;
  long-run xrun/idle test.

**M3 — PipeWire native protocol subset**
- PipeWire native server on inherited `pipewire-0` fd: framing/version negotiation, core
  hello/sync/done/error, registry globals/remove/bind, factory link creation, node/port/link/
  client/metadata info and SPA pod params, client-node/client-stream memfd/SPA-buffer transport,
  internal autoconnect/link policy and default metadata; no WirePlumber process.
- Acceptance: pure framing/SPA pod tests; fake-engine stream/link tests; integration `pw-cli
  info`, `pw-dump`, `pw-play`, `pw-record`, `pw-cat`, `pw-link`, `mpv --ao=pipewire` when present;
  assert `wpctl` is documented unsupported; full Pulse regression suite; no embedded PipeWire
  daemon.

**M4 — Bluetooth A2DP**
- Integrate with the Bluetooth subsystem/`BLUETOOTH.md`: register A2DP MediaEndpoint on the
  BlueZ-compatible bus, acquire transport fd, expose BT sink/source nodes, SBC codec (own code
  preferred; libsbc only per VENDORING if used), route/default policy, disconnect handling.
- Acceptance: codec fixture tests, fake transport/bus add/remove tests, optional real/QEMU
  `paplay`/`parec` to BT sink/source; document HFP/SCO and non-SBC codecs out of scope.

**M5 — low-latency polish**
- Period presets (64/128/256 frames), ALSA min-period constraints, RT scheduling attempt and
  documented fallback, preallocated/mlock option, pro-audio profile, optional soxr system
  `dlopen` only, evaluation of kernel PCM rung a/b fallback for hosts without libasound.
- Acceptance: latency/xrun measurement and stream-churn/fd/memory leak tests; budget/audit
  unchanged or improved; documentation of DAW limits and explicit non-goals.

### 6.2 Risks and open questions

1. **Naming / codec placement (§5.3).** Resolved: foundation documents use `audio`/`dxa_*`/
   `native/audio/` and the JS Pulse codec/state split; the manifest, header and version script
   must agree at implementation time.
2. **Pulse protocol fidelity.** Browsers and libpulse rely on timing flags, buffer attrs, stream
   event ordering, SHM memblock semantics and device-change subscriptions. Pin the protocol
   version, use PipeWire's MIT `module-protocol-pulse` and libpulse headers as references only,
   test exact bytes, and keep a compatibility matrix with `paplay`/`parec`/`pactl` and browser
   smoke checks; avoid claiming full PulseAudio parity.
3. **PipeWire subset cost.** client-node/client-stream, SPA pod formats and version negotiation
   are a large surface; `wpctl`, WirePlumber policies, portals and JACK remain out. Reconfirm the
   M3 scope before investing; host/inherit PipeWire via `dxpw_*` stays the fallback. No embedded
   PipeWire/WirePlumber daemon is permitted by ADR-0002/VENDORING.
4. **ALSA-lib availability and permissions.** `libasound.so.2` may be absent on minimal hosts or
   the initramfs; the service must degrade (`DXA_NO_LIB`) with a clear status and still serve
   Pulse error replies. `/dev/snd` access follows logind `uaccess` or the `audio` group; `doctor`
   must explain both. The kernel rig currently disables `CONFIG_SOUND` and needs the listed
   options and a QEMU sound device (`intel-hda`, `virtio-snd`) or `snd-dummy`.
5. **Service model coupling.** This spec depends on SUBSYSTEMS M0/M1 (catalog, resolver,
   supervisor, activation, notify, worker entry, logging, control plane) and on the VENDORING
   manifest/staging/audit work. Until those land, implement against their interfaces, not
   temporary ad-hoc spawning; do not add a second launch path from `src/bar` or session helper.
6. **Tray D-Bus dependency.** `org.dominux.Audio` is optional (`wants dbus`); when the session bus
   is absent or not ready, the tray must still fall back to `dxpw_*`/dim and retry, and audio
   clients must be unaffected. Confirm the TRAY spec accepts the D-Bus selector contract or
   replace it with a declared control socket via an amendment.
7. **Session/user scope and multiseat.** `SUBSYSTEMS.md` defaults audio to session scope; a
   per-user single server for multi-seat is reserved for `MULTISEAT-MESH`. Keep all paths derived
   from `DOMINUX_RUNTIME_DIR` so a scope change is configuration, not a rewrite.
8. **Long Unix socket paths.** `AF_UNIX` paths are limited (~108 bytes); `<STATE_DIR>/runtime/
   <session-id>/pulse/native` can approach the limit with deep `$HOME`. Verify in a test and
   provide a short runtime option/fallback if needed; session systemd `%t` paths are shorter.
9. **Cookie path and out-of-session clients.** The standard `$XDG_CONFIG_HOME/pulse/cookie` may be
   shared with a host server; never overwrite it, respect `PULSE_COOKIE`, and document that
   out-of-session launches need `PULSE_SERVER`/`PIPEWIRE_RUNTIME_DIR` to reach the session service.
10. **Hardware mixer and flat volumes.** Software volume/mute is authoritative; decide whether to
    keep ALSA mixer at unity or mirror value (and restore on exit), and confirm `flat_volumes`
    default off. Record the choice in `docs/AUDIO.md` and config docs.
11. **`rt-audio`/cpal and ALSA-only apps.** jsrex Web Audio currently prefers PipeWire in cpal and
    falls back to ALSA, which would bypass the builtin Pulse server; decide whether to enable
    cpal's pulse client, route ALSA `default` via the host pulse plugin/our config, or wait for
    M3. Do not silently change the jsrex crate in this spec.
12. **Bluetooth dependency.** A2DP needs the `BLUETOOTH` subsystem's BlueZ-compatible D-Bus API
    (system bus) and its service ordering; the audio catalog deliberately only `wants/after`
    session `dbus`. Cross-scope dependencies are resolved through the bus, matching
    `SUBSYSTEMS.md` §12.2; SBC codec licensing is resolved per VENDORING (own code preferred,
    libsbc only with conditional-LGPL mechanics).
13. **Foundation wording check.** `SUBSYSTEMS.md` §3.1 says user/group/groups are system-scope
    only while the `audio` record and §11 allow supplementary `groups: ['audio']` in session
    scope. This spec follows the audio record/§11 and treats `user`/`group`/`capabilities` as the
    rejected session-scope fields (matching §3.1's validation sentence).

---

## Milestone checklist

### M0 — service skeleton and ABI stub

- [ ] Add `audio` catalog record (session scope, `provides: ['pulse', 'pipewire']`, eager `pulse/native` and `pipewire-0` sockets, `groups: ['audio']`, `/dev/snd`, notify readiness, `wants`/`after: ['dbus']`, env, health, `enabledBy: ['dominux']`) plus external `audio-session`/`audio-pulse` helpers.
- [ ] Register `audio: run_audio` in `src/subsystems/index.js` and add `src/subsystems/audio/{index,service,loop}.js` with activation-fd parsing, standalone self-bind, `READY`/`STATUS`/`STOPPING` notify, signals and exit codes.
- [ ] Add `dx_peer_cred` and `dx_shutdown` to `native/dominux_shim.{c,h}` and `src/backend/{shim,sock}.js`, plus shared `open_native` resolution.
- [ ] Create `native/audio/` skeleton and `libdominux-audio.so.1` (`dxa_abi`, start/stop/fd/dispatch/snapshot/error, hidden visibility, version script, no optional NEEDED) and `src/audio/backend.js` single adapter with `DOMINUX_AUDIO_LIB` fallback.
- [ ] Add `native/libs.manifest` entry, `native/budget.json` sound cap ≤ 1.5 MiB, Makefile feature target, staging in `scripts/build-release.sh`, and layout/install/doctor hooks.
- [ ] Add audio resolution tests (`inherit`/`builtin`/`system`/`bundle`/`disabled`/`missing`, CLI overrides) and worker/ABI missing-library fallback tests.
- [ ] Add `kernel/dominux.config` sound/HDA/USB/virtio/dummy options and ALSA `null`/dummy test fixture documentation.

### M1 — PulseAudio playback/capture over ALSA

- [ ] Implement ALSA rung-e `dlopen("libasound.so.2")` symbol table and PCM open/hw_params/mmap/period/poll/recover/close paths, with degraded no-libasound mode.
- [ ] Implement float32 mix graph, format conversion, volume/mute, vendored speexdsp resampling, memfd rings, latency/clock, levels, snapshot/events and the full `dxa_*` stream/control ABI.
- [ ] Implement pure JS Pulse native codec (`src/audio/pulse/{constants,tagstruct,pstream,proplist,sample,auth}.js`) and golden-byte codec tests.
- [ ] Implement Pulse session/handlers (server info/stat, client naming/info, sink/source/stream info, defaults, volume/mute, stream create/delete/cork/flush/drain/prebuf/trigger/latency, subscribe, monitor source, memfd SHM + socket fallback) and worker loop.
- [ ] Implement `audio.json` config, `state.json` persistence, cubic volume mapping, per-stream volume, readiness/status logging, and optional `org.dominux.Audio` D-Bus interface.
- [ ] Add tray backend selector with service D-Bus backend (keep `dxpw_*` in `backend_pipewire.js`) and `tools/cli/audio.js`.
- [ ] Add codec/state/fake-engine/worker/fallback tests; integration `pactl info/list`, `paplay`, `parec`, `pactl subscribe` on ALSA `null`/`snd-dummy` and a real device; record Firefox/Chromium/SDL/mpv `--ao=pulse` checklist.

### M2 — cards, routing and desktop compatibility

- [ ] Add multi-card devices with stable sysfs names, profiles/ports via ALSA control/mixer/UCM, jack/ELD presence, and profile/port switching.
- [ ] Add netlink/sysfs hotplug with debounce, suspend-on-idle, move stream, buffer attributes, extended formats/channel maps/remix, xrun counters and null sink/source.
- [ ] Implement card/module Pulse handlers (`GET_CARD_INFO/LIST`, `SET_*_PROFILE`, `SET_*_PORT`, module list/load/unload for null sink/source) and full subscription events.
- [ ] Add flat-volume option (default off), per-app/device restore, default-by-stable-name persistence, tray device menu actions and CLI verbs.
- [ ] Add ALSA client compatibility docs/config, `doctor` audio rows and documentation updates (`docs/AUDIO.md`, `BUNDLES.md`, `CLI.md`, `TRAY.md`, `RELEASE.md`, `native/README.md`, `BACKEND.md`).
- [ ] Add fake card/profile/port/hotplug/module tests and integration `pactl list cards`, set-card-profile, set-sink-port, move-sink-input, load-module, subscribe, QEMU sound hotplug and browser/SDL/mpv reroute checks.

### M3 — PipeWire native protocol subset

- [ ] Implement PipeWire native framing/version negotiation, core hello/sync/done/error, registry global/remove/bind, factory link creation, node/port/link/client/metadata info and SPA pod params.
- [ ] Implement client-node/client-stream memfd/SPA-buffer transport, internal autoconnect/link policy and default metadata; serve the inherited `pipewire-0` fd.
- [ ] Add pure framing/SPA pod tests and fake engine stream/link tests.
- [ ] Integration-test `pw-cli info`, `pw-dump`, `pw-play`, `pw-record`, `pw-cat`, `pw-link` and `mpv --ao=pipewire` when available; document `wpctl` unsupported and confirm no embedded PipeWire/WirePlumber daemon.

### M4 — Bluetooth A2DP

- [ ] Integrate with the Bluetooth subsystem/BlueZ-compatible D-Bus: register A2DP MediaEndpoint, acquire transport fd, expose BT sink/source nodes and route/default policy.
- [ ] Add SBC codec (own code preferred; libsbc only with VENDORING conditional mechanics) and disconnect/hotplug handling.
- [ ] Add codec fixture tests, fake transport/bus tests and optional real/QEMU `paplay`/`parec` BT sink/source checks; document HFP/SCO and non-SBC codecs out of scope.

### M5 — low-latency polish

- [ ] Add period presets (64/128/256 frames), ALSA min-period handling, RT scheduling attempt/fallback, preallocated/mlock option and pro-audio profile.
- [ ] Add latency/xrun diagnostics, optional soxr system `dlopen` only, and evaluate kernel PCM rung a/b fallback for hosts without libasound.
- [ ] Add latency measurement, stream-churn/fd/memory leak and suspend/resume tests; keep size budget/audit clean.
- [ ] Document DAW limits and explicit non-goals (JACK, sndio, `wpctl`, embedded PipeWire) in `docs/AUDIO.md`.
