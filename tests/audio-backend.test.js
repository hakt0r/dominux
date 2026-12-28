// audio backend — dxa_* symbol table, FFI marshalling, snapshot/events and error mapping.

import { test, assert } from 'test:runner'
import {
  AUDIO_ALIASES,
  AUDIO_ENV,
  AUDIO_LIBRARY,
  AUDIO_SYMBOLS,
  DXA,
  candidate_libraries,
  open_audio_backend,
} from '../src/backend/audio.js'

const encoder = new TextEncoder()

const fake_memory = () => {
  let next = 1
  const blocks = new Map()
  const memory = {
    blocks,
    alloc: async (size) => {
      const ptr = next
      next += 1
      blocks.set(ptr, new Uint8Array(size))
      return ptr
    },
    free: async (ptr) => {
      blocks.delete(ptr)
      return null
    },
    read: async (ptr, length) => {
      const block = blocks.get(ptr)
      if (block === undefined) throw new Error(`bad read pointer ${ptr}`)
      return block.slice(0, Math.min(length, block.length))
    },
    write: async (ptr, bytes) => {
      const block = blocks.get(ptr)
      if (block === undefined) throw new Error(`bad write pointer ${ptr}`)
      block.set(bytes.subarray(0, block.length))
      return null
    },
  }
  memory.byte_at = (ptr, index) => blocks.get(ptr)[index]
  memory.view = (ptr) => new DataView(blocks.get(ptr).buffer, blocks.get(ptr).byteOffset, blocks.get(ptr).byteLength)
  memory.bytes = (ptr) => blocks.get(ptr)
  return memory
}

const write_cstring = (memory, ptr, text) => {
  const block = memory.bytes(ptr)
  const encoded = encoder.encode(text)
  const count = Math.min(encoded.length, block.length - 1)
  block.set(encoded.subarray(0, count), 0)
  block[count] = 0
  return count
}

const fake_native = (memory, options = {}) => {
  const calls = []
  const state = { ...options }
  const lib = {
    calls,
    closed: 0,
    symbol: async (name, signature) => ({
      call: async (...args) => {
        calls.push({ name, signature, args })
        const handler = options.handlers?.[name]
        if (handler !== undefined) return handler(...args)
        if (name === 'dxa_abi') return DXA.ABI_VERSION
        if (name === 'dxa_init') return 0
        if (name === 'dxa_close') return undefined
        if (name === 'dxa_error') return write_cstring(memory, args[0], state.error_text ?? 'engine failure')
        if (name === 'dxa_event_fd') return 7
        if (name === 'dxa_events') {
          const events = state.events ?? []
          const count = Math.min(events.length, args[1])
          const block = memory.bytes(args[0])
          const view = new DataView(block.buffer, block.byteOffset, block.byteLength)
          events.slice(0, count).forEach((event, index) => {
            const at = index * 32
            view.setInt32(at, event.kind, true)
            view.setUint32(at + 4, event.id, true)
            view.setBigInt64(at + 8, BigInt(event.a), true)
            view.setBigInt64(at + 16, BigInt(event.b), true)
            view.setUint32(at + 24, event.flags ?? 0, true)
          })
          return count
        }
        if (name === 'dxa_snapshot') {
          if (state.snapshot_text === null) return 0
          const text = state.snapshot_text ?? '{"abi":1}'
          const count = write_cstring(memory, args[0], text)
          return count
        }
        if (name === 'dxa_levels') {
          if (state.levels === null) return 0
          const levels = state.levels ?? [0.1, 0.2, 0.3, 0.4]
          const view = new DataView(memory.bytes(args[0]).buffer)
          levels.forEach((value, index) => view.setFloat32(index * 4, value, true))
          return 4
        }
        if (name === 'dxa_stream_new') {
          memory.view(args[5]).setUint32(0, 42, true)
          return 0
        }
        if (name === 'dxa_stream_push') return state.pushed_frames ?? args[2]
        if (name === 'dxa_stream_pull') {
          const bytes = state.pull_bytes ?? new Uint8Array(8)
          memory.bytes(args[1]).set(bytes.subarray(0, memory.bytes(args[1]).length))
          return state.pulled_frames ?? 2
        }
        if (name === 'dxa_stream_latency') {
          memory.view(args[1]).setBigInt64(0, 12345n, true)
          return 0
        }
        if (name === 'dxa_stream_position') {
          memory.view(args[1]).setBigInt64(0, 678n, true)
          return 0
        }
        return 0
      },
    }),
    close: async () => {
      lib.closed += 1
    },
  }
  return lib
}

const open_fake = async (options = {}) => {
  const memory = options.memory ?? fake_memory()
  const lib = options.lib ?? fake_native(memory, options.native)
  const opened = await open_audio_backend({
    library: '/fake/libdominux-audio.so.1',
    load: async () => lib,
    memory,
    ...options.backend,
  })
  return { opened, lib, memory }
}

test('symbol table mirrors audio.h and names only dxa_* exports', () => {
  assert.equal(AUDIO_LIBRARY, 'libdominux-audio.so.1')
  assert.deepEqual(AUDIO_ALIASES, ['libdominux-audio.so'])
  assert.ok(AUDIO_ENV.includes('DOMINUX_AUDIO_LIB'))
  const entries = Object.entries(AUDIO_SYMBOLS)
  assert.equal(entries.length, 30)
  for (const [key, [name, signature]] of entries) {
    assert.ok(name.startsWith('dxa_'), `${key} uses a dxa_ symbol`)
    assert.equal(typeof signature, 'string')
  }
  assert.deepEqual(AUDIO_SYMBOLS.abi, ['dxa_abi', 'i32()'])
  assert.deepEqual(AUDIO_SYMBOLS.init, ['dxa_init', 'i32(str)'])
  assert.deepEqual(AUDIO_SYMBOLS.stream_push, ['dxa_stream_push', 'i32(i32,ptr,i32)'])
  assert.deepEqual(AUDIO_SYMBOLS.stream_latency, ['dxa_stream_latency', 'i32(i32,ptr)'])
})

test('missing library, missing symbol and ABI mismatch return Errors and close handles', async () => {
  const missing = await open_audio_backend({
    library: '/nonexistent/libdominux-audio.so.1',
    load: async () => {
      throw new Error('not found')
    },
    memory: fake_memory(),
  })
  assert.ok(missing instanceof Error)

  const memory = fake_memory()
  const broken = {
    closed: 0,
    symbol: async (name) => {
      if (name === 'dxa_suspend') throw new Error('missing symbol')
      return { call: async () => (name === 'dxa_abi' ? DXA.ABI_VERSION : 0) }
    },
    close: async () => {
      broken.closed += 1
    },
  }
  const failed_symbol = await open_audio_backend({
    library: '/fake/libdominux-audio.so.1',
    load: async () => broken,
    memory,
  })
  assert.ok(failed_symbol instanceof Error)
  assert.ok(failed_symbol.message.includes('dxa_suspend'))
  assert.equal(broken.closed, 1)

  const wrong_abi = await open_audio_backend({
    library: '/fake/libdominux-audio.so.1',
    load: async () => fake_native(memory, { handlers: { dxa_abi: () => DXA.ABI_VERSION + 1 } }),
    memory,
  })
  assert.ok(wrong_abi instanceof Error)
  assert.match(wrong_abi.message, /ABI mismatch/)
})

test('init, error text and command failures map negative codes to Error values', async () => {
  const { opened, lib, memory } = await open_fake({
    native: {
      error_text: 'ALSA disabled by DXA_NO_ALSA',
      handlers: {
        dxa_init: () => DXA.NO_LIB,
        dxa_set_mute: () => DXA.NOT_FOUND,
        dxa_stream_start: () => {
          throw new Error('ffi boom')
        },
      },
    },
  })
  assert.ok(!(opened instanceof Error), opened?.message)
  const init = await opened.init('{"sample_rate":48000}')
  assert.ok(init instanceof Error)
  assert.equal(init.code, DXA.NO_LIB)
  assert.ok(init.message.includes('ALSA disabled'))
  const init_call = lib.calls.find((entry) => entry.name === 'dxa_init')
  assert.equal(init_call.args[0], '{"sample_rate":48000}')
  const mute = await opened.set_mute(3, true)
  assert.ok(mute instanceof Error)
  assert.equal(mute.code, DXA.NOT_FOUND)
  assert.equal((await opened.set_default('sink', false)), null)
  const start = await opened.stream_start(1)
  assert.ok(start instanceof Error)
  assert.match(start.message, /ffi boom/)
  assert.equal(await opened.error(), 'ALSA disabled by DXA_NO_ALSA')
  assert.equal(await opened.unload(), null)
  assert.equal(lib.closed, 1)
})

test('snapshot, events and levels decode typed buffers and honour unchanged codes', async () => {
  const { opened, memory } = await open_fake({
    native: {
      snapshot_text: '{"abi":1,"version":9,"devices":[]}',
      events: [
        { kind: DXA.EVENT_STREAM_POSITION, id: 4, a: 1024, b: 21333, flags: 3 },
        { kind: DXA.EVENT_XRUN, id: 0, a: -5, b: 1 },
      ],
      levels: [0.25, 0.5, 0.75, 1],
    },
  })
  const text = await opened.snapshot()
  assert.equal(text, '{"abi":1,"version":9,"devices":[]}')
  const events = await opened.events(8)
  assert.equal(events.length, 2)
  assert.deepEqual(events[0], { kind: 2, id: 4, a: 1024, b: 21333, flags: 3, reserved: 0 })
  assert.deepEqual(events[1], { kind: 4, id: 0, a: -5, b: 1, flags: 0, reserved: 0 })
  assert.deepEqual(await opened.levels(), [0.25, 0.5, 0.75, 1])
  assert.equal(await opened.event_fd(), 7)
  const empty = await open_fake({
    native: { snapshot_text: null, levels: null, events: [] },
  })
  assert.equal(await empty.opened.snapshot(), null)
  assert.equal(await empty.opened.levels(), null)
  assert.deepEqual(await empty.opened.events(4), [])
  assert.equal(memory.blocks.size, 0)
})

test('stream and control wrappers marshal pointers, floats and i64 values', async () => {
  const memory = fake_memory()
  const seen = []
  const { opened, lib } = await open_fake({
    memory,
    native: {
      pull_bytes: Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]),
      handlers: {
        dxa_set_volume: (id, ptr, channels) => {
          const view = memory.view(ptr)
          seen.push({ id, channels, values: [view.getFloat32(0, true), view.getFloat32(4, true)] })
          return 0
        },
        dxa_stream_push: (id, ptr, frames) => {
          seen.push({ id, frames, bytes: [...memory.bytes(ptr).subarray(0, 4)] })
          return frames
        },
      },
    },
  })
  const id = await opened.stream_new(1, 2, 48000, 2, 1024)
  assert.equal(id, 42)
  assert.equal(await opened.stream_attach_memfd(42, 5, 4096), null)
  const attach = lib.calls.find((entry) => entry.name === 'dxa_stream_attach_memfd')
  assert.equal(attach.args[0], 42)
  assert.equal(attach.args[1], 5)
  assert.equal(attach.args[2], 4096n)
  const pushed = await opened.stream_push(42, Uint8Array.from([9, 8, 7, 6]), 1)
  assert.equal(pushed, 1)
  const pull = await opened.stream_pull(42, 2, 4)
  assert.deepEqual(pull, Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]))
  assert.equal(await opened.stream_latency(42), 12345)
  assert.equal(await opened.stream_position(42), 678)
  assert.equal(await opened.stream_cork(42, true), null)
  const cork = lib.calls.find((entry) => entry.name === 'dxa_stream_cork')
  assert.equal(cork.args[1], 1)
  assert.equal(await opened.set_volume(3, [0.25, 0.5], 2), null)
  const volume = seen.find((entry) => entry.id === 3)
  assert.deepEqual(volume, { id: 3, channels: 2, values: [0.25, 0.5] })
  const pushed_bytes = seen.find((entry) => entry.id === 42)
  assert.deepEqual(pushed_bytes, { id: 42, frames: 1, bytes: [9, 8, 7, 6] })
  assert.equal(await opened.stream_set_volume(42, [1, 0], 2), null)
  assert.equal(await opened.stream_set_target(42, 'sink'), null)
  assert.ok((await opened.set_volume(3, [1], 9)) instanceof Error)
  assert.ok((await opened.set_volume(3, [Number.NaN], 1)) instanceof Error)
  assert.ok((await opened.stream_push(42, Uint8Array.from([1]), 0)) instanceof Error)
  assert.equal(memory.blocks.size, 0)
})

test('candidate_libraries honours the env override and native lib dir', async () => {
  const override = await candidate_libraries({
    get_env: (key) => (key === 'DOMINUX_AUDIO_LIB' ? '/opt/audio/libdominux-audio.so.1' : null),
    dirs: [],
  })
  assert.deepEqual(override, ['/opt/audio/libdominux-audio.so.1', 'libdominux-audio.so.1'])
  const dirs = await candidate_libraries({
    get_env: (key) => (key === 'DOMINUX_NATIVE_LIB_DIR' ? '/opt/dominux/lib' : null),
    dirs: [],
  })
  assert.ok(dirs.includes('/opt/dominux/lib/libdominux-audio.so.1'))
  assert.ok(dirs.includes('/opt/dominux/lib/libdominux-audio.so'))
  assert.ok(dirs.includes('libdominux-audio.so.1'))
})
