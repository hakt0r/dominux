import { assert, test } from 'test:runner'
import { DXA } from '../src/backend/audio.js'
import { connect_native, create_engine, engine_mode } from '../src/audio/engine.js'
import { create_native_engine } from '../src/audio/engine_native.js'
import {
  CHANNEL_POSITION_FRONT_LEFT,
  CHANNEL_POSITION_FRONT_RIGHT,
  SAMPLE_FLOAT32LE,
  SAMPLE_S16LE,
} from '../src/audio/pulse/constants.js'

export const initial_snapshot = () => ({
  abi: 1,
  version: 10,
  alsa: false,
  status: 'degraded: ALSA disabled',
  error: 'ALSA disabled by DXA_NO_ALSA',
  config: {
    sample_rate: 48000,
    period_frames: 1024,
    periods: 3,
    suspend_timeout_ms: 5000,
    flat_volumes: false,
    latency_preset: 'normal',
  },
  default_sink: 'alsa_output.hw_0_0',
  default_source: 'alsa_input.hw_0_0',
  devices: [
    {
      id: 1,
      direction: 1,
      name: 'alsa_output.hw_0_0',
      description: 'Analog Output',
      hw: 'hw:0,0',
      profile: 1,
      port: 0,
      mute: false,
      suspended: false,
      active: true,
      channels: 2,
      volume: [0.5, 0.25],
    },
    {
      id: 2,
      direction: 2,
      name: 'alsa_input.hw_0_0',
      description: 'Analog Input',
      hw: 'hw:0,0',
      profile: 1,
      port: 0,
      mute: true,
      suspended: true,
      active: true,
      channels: 1,
      volume: [0.75],
    },
  ],
  streams: [],
  levels: [0.25, 0.5, 0.75, 1],
  events: 0,
})

export const fake_backend = (options = {}) => {
  const state = {
    snapshot: options.snapshot ?? initial_snapshot(),
    dirty: options.snapshot !== undefined,
    text: null,
    calls: [],
    next_stream: 100,
    init_result: options.init_result ?? null,
    snapshot_error: options.snapshot_error ?? null,
    push_error: options.push_error ?? null,
    push_moved: options.push_moved ?? null,
    pull_result: options.pull_result ?? new Uint8Array(0),
    latency: options.latency ?? 21333,
    position: options.position ?? 0,
    levels_result: options.levels_result ?? [0.25, 0.5, 0.75, 1],
    events_list: options.events_list ?? [{ kind: 2, id: 5, a: 1024, b: 0, flags: 0, reserved: 0 }],
    fail_target: options.fail_target === true,
    fail_set_mute: options.fail_set_mute ?? null,
  }
  const record = (name, ...args) => {
    state.calls.push([name, ...args])
  }
  const sync = () => {
    state.text = JSON.stringify(state.snapshot)
    state.dirty = true
  }
  const touch = (mutator) => {
    mutator(state.snapshot)
    state.snapshot.version += 1
    sync()
  }
  const find_stream = (id) => state.snapshot.streams.find((entry) => entry.id === id)
  const backend = {
    state,
    init: async (config_json) => {
      record('init', config_json)
      sync()
      return state.init_result
    },
    close: async () => {
      record('close')
      return null
    },
    snapshot: async () => {
      record('snapshot')
      if (state.snapshot_error instanceof Error) return state.snapshot_error
      if (!state.dirty) return null
      state.dirty = false
      return state.text
    },
    event_fd: async () => {
      record('event_fd')
      return 9
    },
    events: async (max) => {
      record('events', max)
      return state.events_list
    },
    levels: async () => {
      record('levels')
      return state.levels_result
    },
    set_default: async (name, source) => {
      record('set_default', name, source)
      touch((snapshot) => {
        if (source) snapshot.default_source = name
        else snapshot.default_sink = name
      })
      return null
    },
    set_volume: async (id, values, channels) => {
      record('set_volume', id, values, channels)
      touch((snapshot) => {
        const device = snapshot.devices.find((entry) => entry.id === id)
        if (device !== undefined) device.volume = [...values]
      })
      return null
    },
    set_mute: async (id, mute) => {
      record('set_mute', id, mute)
      if (state.fail_set_mute instanceof Error) return state.fail_set_mute
      touch((snapshot) => {
        const device = snapshot.devices.find((entry) => entry.id === id)
        if (device !== undefined) device.mute = mute === true
      })
      return null
    },
    set_profile: async (id, profile) => {
      record('set_profile', id, profile)
      touch((snapshot) => {
        const device = snapshot.devices.find((entry) => entry.id === id)
        if (device !== undefined) device.profile = profile
      })
      return null
    },
    set_port: async (id, direction, port) => {
      record('set_port', id, direction, port)
      touch((snapshot) => {
        const device = snapshot.devices.find((entry) => entry.id === id)
        if (device !== undefined) device.port = port
      })
      return null
    },
    suspend: async (id, suspend) => {
      record('suspend', id, suspend)
      touch((snapshot) => {
        const device = snapshot.devices.find((entry) => entry.id === id)
        if (device !== undefined) device.suspended = suspend === true
      })
      return null
    },
    rescan: async () => {
      record('rescan')
      return null
    },
    reconcile: async () => {
      record('reconcile')
      return null
    },
    stream_new: async (direction, format, rate, channels, ring_frames) => {
      record('stream_new', direction, format, rate, channels, ring_frames)
      const id = state.next_stream
      state.next_stream += 1
      touch((snapshot) => {
        snapshot.streams.push({
          id,
          direction,
          format,
          rate,
          channels,
          target: '',
          volume: Array.from({ length: channels }, () => 1),
          mute: false,
          started: false,
          corked: false,
          draining: false,
          drained: false,
          position: 0,
          latency_us: 21333,
          queued: 0,
        })
      })
      return id
    },
    stream_attach_memfd: async (id, fd, size) => {
      record('stream_attach_memfd', id, fd, size)
      return null
    },
    stream_push: async (id, bytes, frames) => {
      record('stream_push', id, [...bytes], frames)
      if (state.push_error instanceof Error) return state.push_error
      const moved = state.push_moved === null ? frames : state.push_moved
      touch((snapshot) => {
        const stream = snapshot.streams.find((entry) => entry.id === id)
        if (stream !== undefined) stream.queued += moved
      })
      return moved
    },
    stream_pull: async (id, frames, frame_size) => {
      record('stream_pull', id, frames, frame_size)
      return state.pull_result instanceof Error ? state.pull_result : state.pull_result
    },
    stream_set_target: async (id, target) => {
      record('stream_set_target', id, target)
      if (state.fail_target) return new Error('audio: target failed')
      touch((snapshot) => {
        const stream = snapshot.streams.find((entry) => entry.id === id)
        if (stream !== undefined) stream.target = target
      })
      return null
    },
    stream_set_volume: async (id, values, channels) => {
      record('stream_set_volume', id, values, channels)
      touch((snapshot) => {
        const stream = snapshot.streams.find((entry) => entry.id === id)
        if (stream !== undefined) stream.volume = [...values]
      })
      return null
    },
    stream_set_mute: async (id, mute) => {
      record('stream_set_mute', id, mute)
      touch((snapshot) => {
        const stream = snapshot.streams.find((entry) => entry.id === id)
        if (stream !== undefined) stream.mute = mute === true
      })
      return null
    },
    stream_start: async (id) => {
      record('stream_start', id)
      touch((snapshot) => {
        const stream = snapshot.streams.find((entry) => entry.id === id)
        if (stream !== undefined) {
          stream.started = true
          stream.corked = false
        }
      })
      return null
    },
    stream_cork: async (id, cork) => {
      record('stream_cork', id, cork)
      touch((snapshot) => {
        const stream = snapshot.streams.find((entry) => entry.id === id)
        if (stream !== undefined) stream.corked = cork === true
      })
      return null
    },
    stream_flush: async (id) => {
      record('stream_flush', id)
      touch((snapshot) => {
        const stream = snapshot.streams.find((entry) => entry.id === id)
        if (stream !== undefined) stream.queued = 0
      })
      return null
    },
    stream_drain: async (id) => {
      record('stream_drain', id)
      touch((snapshot) => {
        const stream = snapshot.streams.find((entry) => entry.id === id)
        if (stream !== undefined) stream.draining = true
      })
      return null
    },
    stream_destroy: async (id) => {
      record('stream_destroy', id)
      touch((snapshot) => {
        snapshot.streams = snapshot.streams.filter((entry) => entry.id !== id)
      })
      return null
    },
    stream_latency: async (id) => {
      record('stream_latency', id)
      return state.latency
    },
    stream_position: async (id) => {
      record('stream_position', id)
      const stream = find_stream(id)
      return stream === undefined ? state.position : stream.position
    },
  }
  return backend
}

export const started = async (options = {}) => {
  const backend = options.backend ?? fake_backend(options.backend_options ?? {})
  const engine = await create_native_engine({ backend })
  assert.ok(!(engine instanceof Error), engine?.message)
  const started_result = await engine.start(options.config ?? {})
  return { engine, backend, started_result }
}

export const shim_backed = () => {
  const buffer = new Uint8Array(128)
  const closed = []
  const shim = {
    buffer,
    closed,
    memfd_create: async () => 5,
    mmap: async () => 1000,
    ptr_offset: async (ptr, offset) => ptr + offset,
    read_bytes: async (ptr, length) => buffer.slice(ptr - 1000, ptr - 1000 + length),
    munmap: async () => null,
    close: async (fd) => {
      closed.push(fd)
      return null
    },
  }
  return shim
}
