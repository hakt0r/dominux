// audio — the one rt:ffi adapter for libdominux-audio.so.1 (dxa_*).

import { dlopen, isPointer, pointerHandle, readMemory, writeMemory } from 'rt:ffi'
import { candidate_paths, open_native } from './native.js'
import { load_shim } from './shim.js'

export const AUDIO_LIBRARY = 'libdominux-audio.so.1'
export const AUDIO_ALIASES = Object.freeze(['libdominux-audio.so'])
export const AUDIO_ENV = Object.freeze(['DOMINUX_AUDIO_LIB', 'DOMINUX_AUDIO'])
export const AUDIO_ABI_VERSION = 1

export const DXA = Object.freeze({
  ABI_VERSION: 1,
  OK: 0,
  ERR: -1,
  NO_LIB: -2,
  NOT_FOUND: -3,
  BUSY: -4,
  TEXT: 256,
  MAX_CHANNELS: 8,
  MAX_EVENTS: 256,
  SNAPSHOT_MAX: 32768,
  DIRECTION_PLAYBACK: 1,
  DIRECTION_CAPTURE: 2,
  FORMAT_S16LE: 1,
  FORMAT_FLOAT32LE: 2,
  FORMAT_S32LE: 3,
  EVENT_STREAM_REQUEST: 1,
  EVENT_STREAM_POSITION: 2,
  EVENT_STREAM_DRAIN: 3,
  EVENT_XRUN: 4,
  EVENT_DEVICE_ADD: 5,
  EVENT_DEVICE_REMOVE: 6,
  EVENT_DEVICE_PROFILE: 7,
  EVENT_DEVICE_PORT: 8,
  EVENT_STATUS: 9,
  EVENT_SIZE: 32,
})

export const AUDIO_SYMBOLS = Object.freeze({
  abi: ['dxa_abi', 'i32()'],
  init: ['dxa_init', 'i32(str)'],
  close: ['dxa_close', 'void()'],
  error: ['dxa_error', 'i32(ptr,i32)'],
  event_fd: ['dxa_event_fd', 'i32()'],
  events: ['dxa_events', 'i32(ptr,i32)'],
  snapshot: ['dxa_snapshot', 'i32(ptr,i32)'],
  reconcile: ['dxa_reconcile', 'i32()'],
  rescan: ['dxa_rescan', 'i32()'],
  set_default: ['dxa_set_default', 'i32(str,i32)'],
  set_volume: ['dxa_set_volume', 'i32(i32,ptr,i32)'],
  set_mute: ['dxa_set_mute', 'i32(i32,i32)'],
  set_profile: ['dxa_set_profile', 'i32(i32,i32)'],
  set_port: ['dxa_set_port', 'i32(i32,i32,i32)'],
  suspend: ['dxa_suspend', 'i32(i32,i32)'],
  stream_new: ['dxa_stream_new', 'i32(i32,i32,i32,i32,i32,ptr)'],
  stream_attach_memfd: ['dxa_stream_attach_memfd', 'i32(i32,i32,i64)'],
  stream_push: ['dxa_stream_push', 'i32(i32,ptr,i32)'],
  stream_pull: ['dxa_stream_pull', 'i32(i32,ptr,i32)'],
  stream_set_target: ['dxa_stream_set_target', 'i32(i32,str)'],
  stream_set_volume: ['dxa_stream_set_volume', 'i32(i32,ptr,i32)'],
  stream_set_mute: ['dxa_stream_set_mute', 'i32(i32,i32)'],
  stream_start: ['dxa_stream_start', 'i32(i32)'],
  stream_cork: ['dxa_stream_cork', 'i32(i32,i32)'],
  stream_flush: ['dxa_stream_flush', 'i32(i32)'],
  stream_drain: ['dxa_stream_drain', 'i32(i32)'],
  stream_destroy: ['dxa_stream_destroy', 'i32(i32)'],
  stream_latency: ['dxa_stream_latency', 'i32(i32,ptr)'],
  stream_position: ['dxa_stream_position', 'i32(i32,ptr)'],
  levels: ['dxa_levels', 'i32(ptr,i32)'],
})

const DECODER = new TextDecoder()
const the_error = (error) => error
const noop = () => {}

const to_number = (value) => (typeof value === 'bigint' ? Number(value) : Number(value))
const flag = (value) => (value === true || value === 1 ? 1 : 0)
const is_null_handle = (value) =>
  value === null || value === undefined || value === 0 ||
  (isPointer(value) && pointerHandle(value) === 0)

const memory_calls = (memory) => ({
  alloc: (size) => Promise.resolve().then(() => memory.alloc(size)).catch(the_error),
  free: (ptr) => Promise.resolve().then(() => memory.free(ptr)).catch(the_error),
  read: (ptr, length) => Promise.resolve().then(() => memory.read(ptr, length)).catch(the_error),
  write: (ptr, bytes) => Promise.resolve().then(() => memory.write(ptr, bytes)).catch(the_error),
})

const default_memory = async (options) => {
  if (options.memory !== undefined && options.memory !== null) return memory_calls(options.memory)
  const shim = options.shim ?? await load_shim().catch(the_error)
  if (shim instanceof Error) return shim
  return memory_calls({
    alloc: (size) => shim.alloc(size),
    free: (ptr) => shim.free(ptr),
    read: (ptr, length) => readMemory(ptr, length),
    write: (ptr, bytes) => writeMemory(ptr, bytes),
  })
}

const with_alloc = async (memory, size, body) => {
  const capacity = Number.isInteger(size) && size > 0 ? size : 1
  const ptr = await memory.alloc(capacity)
  if (ptr instanceof Error) return ptr
  if (is_null_handle(ptr)) return new Error('dominux audio: buffer allocation failed')
  const result = await Promise.resolve().then(() => body(ptr)).catch(the_error)
  await memory.free(ptr).catch(noop)
  return result
}

const write_bytes = async (memory, ptr, bytes) => {
  const written = await memory.write(ptr, bytes)
  return written instanceof Error ? written : null
}

const read_bytes = async (memory, ptr, length) => {
  if (length <= 0) return new Uint8Array(0)
  const bytes = await memory.read(ptr, length)
  if (bytes instanceof Error) return bytes
  return bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes ?? 0)
}

const volume_bytes = (linear, channels) => {
  const count = Number(channels)
  if (!Number.isInteger(count) || count < 1 || count > DXA.MAX_CHANNELS) {
    return new Error('dominux audio: invalid volume channel count')
  }
  const values = Array.isArray(linear) ? linear : [linear]
  const bytes = new Uint8Array(count * 4)
  const view = new DataView(bytes.buffer)
  for (let index = 0; index < count; index += 1) {
    const value = Number(values[index] ?? values[0] ?? 1)
    if (!Number.isFinite(value)) return new Error('dominux audio: invalid volume value')
    view.setFloat32(index * 4, value, true)
  }
  return bytes
}

const parse_events = (bytes, count) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const list = []
  const total = Math.min(count, Math.floor(bytes.byteLength / DXA.EVENT_SIZE))
  for (let index = 0; index < total; index += 1) {
    const at = index * DXA.EVENT_SIZE
    list.push({
      kind: view.getInt32(at, true),
      id: view.getUint32(at + 4, true),
      a: Number(view.getBigInt64(at + 8, true)),
      b: Number(view.getBigInt64(at + 16, true)),
      flags: view.getUint32(at + 24, true),
      reserved: view.getUint32(at + 28, true),
    })
  }
  return list
}

const bind_entry = async (lib, [key, [name, signature]]) => {
  const symbol = await lib.symbol(name, signature).catch(the_error)
  if (symbol instanceof Error) return new Error(`dominux audio: cannot resolve ${name}: ${symbol.message}`)
  return [key, (...args) => Promise.resolve().then(() => symbol.call(...args))]
}

const bind_symbols = async (lib) => {
  const entries = await Promise.all(Object.entries(AUDIO_SYMBOLS).map((entry) => bind_entry(lib, entry)))
  const failure = entries.find((entry) => entry instanceof Error)
  return failure instanceof Error ? failure : Object.fromEntries(entries)
}

const open_with_loader = async (options, candidates) => {
  let failure = null
  for (const candidate of candidates) {
    const lib = await Promise.resolve().then(() => options.load(candidate)).catch(the_error)
    if (lib instanceof Error || lib === null || lib === undefined) {
      failure = lib instanceof Error ? lib : new Error(`dominux audio: cannot open ${candidate}`)
      continue
    }
    const symbols = await bind_symbols(lib)
    if (symbols instanceof Error) {
      await lib.close().catch(noop)
      return symbols
    }
    return { lib, path: candidate, symbols }
  }
  return failure instanceof Error ? failure : new Error(`dominux audio: cannot open ${AUDIO_LIBRARY}`)
}

const open_library = async (options) => {
  if (typeof options.open_native === 'function') {
    const opened = await Promise.resolve().then(() => options.open_native(AUDIO_LIBRARY, {
      env: options.env ?? AUDIO_ENV,
      aliases: options.aliases ?? AUDIO_ALIASES,
      symbols: AUDIO_SYMBOLS,
      get_env: options.get_env,
      dirs: options.dirs,
    })).catch(the_error)
    if (opened instanceof Error) return opened
    return { lib: opened.lib, path: opened.path ?? null, symbols: opened.symbols }
  }
  if (typeof options.library === 'string' && options.library !== '') {
    return open_with_loader({ load: options.load ?? dlopen }, [options.library])
  }
  if (typeof options.load === 'function') {
    const candidates = Array.isArray(options.candidates)
      ? options.candidates
      : await candidate_paths(AUDIO_LIBRARY, {
          env: options.env ?? AUDIO_ENV,
          aliases: options.aliases ?? AUDIO_ALIASES,
          get_env: options.get_env,
          dirs: options.dirs,
        })
    return open_with_loader(options, candidates)
  }
  const opened = await open_native(AUDIO_LIBRARY, {
    env: options.env ?? AUDIO_ENV,
    aliases: options.aliases ?? AUDIO_ALIASES,
    get_env: options.get_env,
    dirs: options.dirs,
    symbols: AUDIO_SYMBOLS,
  }).catch(the_error)
  if (opened instanceof Error) return opened
  return { lib: opened.lib, path: opened.path ?? null, symbols: opened.symbols }
}

const check_abi = async (symbols) => {
  const value = await Promise.resolve().then(() => symbols.abi()).catch(the_error)
  if (value instanceof Error) return value
  const abi = to_number(value)
  if (abi !== AUDIO_ABI_VERSION) {
    return new Error(`dominux audio: ABI mismatch: library ${abi}, expected ${AUDIO_ABI_VERSION}`)
  }
  return null
}

const create_adapter = (lib, path, calls, memory) => {
  const call = (name, ...args) => Promise.resolve().then(() => calls[name](...args)).catch(the_error)

  const error_text = async () => {
    const result = await with_alloc(memory, DXA.TEXT, async (ptr) => {
      const length = await call('error', ptr, DXA.TEXT)
      if (length instanceof Error) return ''
      const count = to_number(length)
      if (!Number.isFinite(count) || count <= 0) return ''
      const bytes = await read_bytes(memory, ptr, Math.min(count, DXA.TEXT - 1))
      if (bytes instanceof Error) return ''
      return DECODER.decode(bytes)
    })
    return typeof result === 'string' ? result.trim() : ''
  }

  const failure = async (what, code) => {
    const detail = await error_text()
    const error = new Error(`dominux audio: ${what} failed (${code})${detail === '' ? '' : `: ${detail}`}`)
    error.code = code
    return error
  }

  const settle = async (value, what) => {
    if (value instanceof Error) return value
    const code = to_number(value)
    if (!Number.isFinite(code)) return new Error(`dominux audio: ${what} returned an invalid code`)
    return code < 0 ? failure(what, code) : code
  }

  const command = async (what, promise) => {
    const value = await promise.catch(the_error)
    const code = await settle(value, what)
    return code instanceof Error ? code : null
  }

  const number_result = async (what, promise) => {
    const value = await promise.catch(the_error)
    return settle(value, what)
  }

  const with_volume = (symbol, what, id, linear, channels) => {
    const bytes = volume_bytes(linear, channels)
    if (bytes instanceof Error) return bytes
    return with_alloc(memory, bytes.length, async (ptr) => {
      const written = await write_bytes(memory, ptr, bytes)
      if (written instanceof Error) return written
      return command(what, call(symbol, id, ptr, Number(channels)))
    })
  }

  return {
    lib,
    path,
    error: error_text,
    unload: () => (typeof lib.close === 'function' ? lib.close().catch(the_error).then((value) => (value instanceof Error ? value : null)) : null),
    abi: () => number_result('abi', call('abi')),
    init: (config_json) => command('init', call('init', typeof config_json === 'string' ? config_json : '')),
    close: () => command_or_null(() => call('close')),
    event_fd: async () => {
      const value = await call('event_fd')
      if (value instanceof Error) return value
      const fd = to_number(value)
      return Number.isFinite(fd) ? fd : new Error('dominux audio: event_fd returned an invalid result')
    },
    events: async (capacity = DXA.MAX_EVENTS) => {
      const max = Number.isInteger(capacity) && capacity > 0 ? Math.min(capacity, DXA.MAX_EVENTS) : DXA.MAX_EVENTS
      return with_alloc(memory, max * DXA.EVENT_SIZE, async (ptr) => {
        const value = await call('events', ptr, max)
        const count = await settle(value, 'events')
        if (count instanceof Error) return count
        if (count === 0) return []
        const bytes = await read_bytes(memory, ptr, count * DXA.EVENT_SIZE)
        return bytes instanceof Error ? bytes : parse_events(bytes, count)
      })
    },
    snapshot: async () => with_alloc(memory, DXA.SNAPSHOT_MAX, async (ptr) => {
      const value = await call('snapshot', ptr, DXA.SNAPSHOT_MAX)
      const code = await settle(value, 'snapshot')
      if (code instanceof Error) return code
      if (code === 0) return null
      const bytes = await read_bytes(memory, ptr, code)
      return bytes instanceof Error ? bytes : DECODER.decode(bytes)
    }),
    reconcile: () => command('reconcile', call('reconcile')),
    rescan: () => command('rescan', call('rescan')),
    set_default: (name, source) => command(
      'set default',
      call('set_default', String(name ?? ''), flag(source)),
    ),
    set_volume: (id, linear, channels) => with_volume('set_volume', 'set volume', id, linear, channels),
    set_mute: (id, mute) => command('set mute', call('set_mute', id, flag(mute))),
    set_profile: (id, profile) => command('set profile', call('set_profile', id, profile)),
    set_port: (id, direction, port) => command('set port', call('set_port', id, direction, port)),
    suspend: (id, suspend) => command('suspend', call('suspend', id, flag(suspend))),
    stream_new: async (direction, format, rate, channels, ring_frames) =>
      with_alloc(memory, 4, async (ptr) => {
        const value = await call('stream_new', direction, format, rate, channels, ring_frames, ptr)
        const code = await settle(value, 'stream new')
        if (code instanceof Error) return code
        const bytes = await read_bytes(memory, ptr, 4)
        if (bytes instanceof Error) return bytes
        return new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true)
      }),
    stream_attach_memfd: (id, fd, size) => command(
      'stream attach memfd',
      call('stream_attach_memfd', id, fd, BigInt(Math.trunc(size))),
    ),
    stream_push: async (id, bytes, frames) => {
      if (!(bytes instanceof Uint8Array)) return new Error('dominux audio: stream push expects bytes')
      if (!Number.isInteger(frames) || frames <= 0) return new Error('dominux audio: invalid frame count')
      return with_alloc(memory, bytes.length, async (ptr) => {
        const written = await write_bytes(memory, ptr, bytes)
        if (written instanceof Error) return written
        return number_result('stream push', call('stream_push', id, ptr, frames))
      })
    },
    stream_pull: async (id, frames, frame_size) => {
      if (!Number.isInteger(frames) || frames <= 0) return new Error('dominux audio: invalid frame count')
      if (!Number.isInteger(frame_size) || frame_size <= 0) return new Error('dominux audio: invalid frame size')
      const size = frames * frame_size
      return with_alloc(memory, size, async (ptr) => {
        const value = await call('stream_pull', id, ptr, frames)
        const moved = await settle(value, 'stream pull')
        if (moved instanceof Error) return moved
        if (moved === 0) return new Uint8Array(0)
        return read_bytes(memory, ptr, Math.min(size, moved * frame_size))
      })
    },
    stream_set_target: (id, target) => command('stream target', call('stream_set_target', id, String(target ?? ''))),
    stream_set_volume: (id, linear, channels) =>
      with_volume('stream_set_volume', 'stream volume', id, linear, channels),
    stream_set_mute: (id, mute) => command('stream mute', call('stream_set_mute', id, flag(mute))),
    stream_start: (id) => command('stream start', call('stream_start', id)),
    stream_cork: (id, cork) => command('stream cork', call('stream_cork', id, flag(cork))),
    stream_flush: (id) => command('stream flush', call('stream_flush', id)),
    stream_drain: (id) => command('stream drain', call('stream_drain', id)),
    stream_destroy: (id) => command('stream destroy', call('stream_destroy', id)),
    stream_latency: (id) => with_alloc(memory, 8, async (ptr) => {
      const value = await call('stream_latency', id, ptr)
      const code = await settle(value, 'stream latency')
      if (code instanceof Error) return code
      const bytes = await read_bytes(memory, ptr, 8)
      if (bytes instanceof Error) return bytes
      return Number(new DataView(bytes.buffer, bytes.byteOffset, 8).getBigInt64(0, true))
    }),
    stream_position: (id) => with_alloc(memory, 8, async (ptr) => {
      const value = await call('stream_position', id, ptr)
      const code = await settle(value, 'stream position')
      if (code instanceof Error) return code
      const bytes = await read_bytes(memory, ptr, 8)
      if (bytes instanceof Error) return bytes
      return Number(new DataView(bytes.buffer, bytes.byteOffset, 8).getBigInt64(0, true))
    }),
    levels: async () => with_alloc(memory, 16, async (ptr) => {
      const value = await call('levels', ptr, 4)
      if (value instanceof Error) return value
      const count = to_number(value)
      if (count === 0) return null
      if (!Number.isFinite(count) || count < 4) return failure('levels', count)
      const bytes = await read_bytes(memory, ptr, 16)
      if (bytes instanceof Error) return bytes
      const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      return [0, 1, 2, 3].map((index) => view.getFloat32(index * 4, true))
    }),
  }
}

const command_or_null = async (invoke) => {
  const value = await Promise.resolve().then(invoke).catch(the_error)
  return value instanceof Error ? value : null
}

export const open_audio_backend = async (options = {}) => {
  const opened = await open_library(options).catch(the_error)
  if (opened instanceof Error) return opened
  const abi = await check_abi(opened.symbols)
  if (abi instanceof Error) {
    await opened.lib.close().catch(noop)
    return abi
  }
  const memory = await default_memory(options)
  if (memory instanceof Error) {
    await opened.lib.close().catch(noop)
    return memory
  }
  return create_adapter(opened.lib, opened.path, opened.symbols, memory)
}

export const candidate_libraries = (options = {}) =>
  candidate_paths(AUDIO_LIBRARY, {
    env: options.env ?? AUDIO_ENV,
    aliases: options.aliases ?? AUDIO_ALIASES,
    get_env: options.get_env,
    dirs: options.dirs,
  })
