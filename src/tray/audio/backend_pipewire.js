// backend_pipewire — the flat `dxpw_*` ABI exported by libdominux.so.1. The
// library owns the PipeWire thread loop and publishes one JSON snapshot per
// change; JS never polls the daemon itself.

import { readMemory } from 'rt:ffi'
import { load_shim } from '../../backend/shim.js'

const ERROR_BYTES = 512
const MILLI = 1000
const LEVEL_COUNT = 4
const LEVEL_BYTES = LEVEL_COUNT * 4

const SYMBOLS = Object.freeze([
  ['open', 'dxpw_open', 'i32()'],
  ['close', 'dxpw_close', 'void()'],
  ['buffer', 'dxpw_buffer', 'ptr()'],
  ['snapshot', 'dxpw_snapshot', 'i32()'],
  ['reconcile', 'dxpw_reconcile', 'i32()'],
  ['error', 'dxpw_error', 'ptr()'],
  ['set_default', 'dxpw_set_default', 'i32(str,i32)'],
  ['set_volume', 'dxpw_set_volume', 'i32(i32,i32)'],
  ['set_mute', 'dxpw_set_mute', 'i32(i32,i32)'],
  ['set_profile', 'dxpw_set_profile', 'i32(i32,i32)'],
  ['set_port', 'dxpw_set_port', 'i32(i32,i32)'],
  ['levels', 'dxpw_levels', 'i32(ptr,i32)'],
])

const the_error = (error) => error
const as_empty = () => ''
const noop = () => {}

const parse_json = (bytes) => {
  const text = new TextDecoder().decode(bytes)
  try {
    return JSON.parse(text)
  } catch (error) {
    const match = /position (\d+)/.exec(String(error?.message ?? ''))
    const at = match === null ? 0 : Number(match[1])
    console.error('dominux audio: snapshot parse failed', error?.message ?? error,
      JSON.stringify(text.slice(Math.max(0, at - 120), at + 120)))
    return null
  }
}

const bind_symbols = async (library) => {
  const entries = await Promise.all(
    SYMBOLS.map(async ([key, name, signature]) => [key, await library.symbol(name, signature)]),
  )
  return Object.fromEntries(entries.map(([key, symbol]) => [key, (...args) => symbol.call(...args)]))
}

const cstring = async (read, pointer) => {
  const bytes = await Promise.resolve().then(() => read(pointer, ERROR_BYTES)).catch(the_error)
  if (bytes instanceof Error || !(bytes instanceof Uint8Array)) return ''
  const end = bytes.indexOf(0)
  return new TextDecoder().decode(end < 0 ? bytes : bytes.subarray(0, end)).trim()
}

const to_levels = (bytes) => {
  const values = new Float32Array(bytes.slice(0, LEVEL_BYTES).buffer)
  return { sink: [values[0], values[1]], source: [values[2], values[3]] }
}

export const create_native_backend = async (options = {}) => {
  const shim = options.shim ?? await load_shim()
  const read = typeof options.readMemory === 'function' ? options.readMemory : readMemory
  const call = await bind_symbols(shim.lib)
  let live = false
  let buffer = null
  let scratch = null

  const error_text = async () => {
    const pointer = await call.error().catch(the_error)
    if (pointer instanceof Error) return ''
    return cstring(read, pointer)
  }

  const detail = async () => {
    const text = await error_text()
    return text === '' ? '' : `: ${text}`
  }

  const open = async () => {
    if (live) return null
    const code = await call.open().catch(the_error)
    if (code instanceof Error) return code
    if (code < 0) return new Error(`audio: pipewire unavailable${await detail()}`)
    buffer = await call.buffer()
    live = true
    return null
  }

  const poll = async () => {
    const failure = await open()
    if (failure !== null) return failure
    const length = await call.snapshot().catch(the_error)
    if (length instanceof Error) return length
    if (length === 0) return null
    if (length < 0) {
      live = false
      return new Error(`audio: snapshot failed${await detail()}`)
    }
    const bytes = await Promise.resolve().then(() => read(buffer, length)).catch(the_error)
    return bytes instanceof Error ? bytes : parse_json(bytes)
  }

  const checked = async (promise, what) => {
    const code = await promise.catch(the_error)
    if (code instanceof Error) return code
    return code < 0 ? new Error(`audio: ${what} failed${await detail()}`) : null
  }

  const reconcile = async () => {
    if (!live) return null
    return checked(call.reconcile(), 'reconcile')
  }

  const set_default = async (name, source) => checked(call.set_default(name, source ? 1 : 0), 'switch device')
  const set_volume = async (id, linear) => checked(call.set_volume(id, Math.round(linear * MILLI)), 'set volume')
  const set_mute = async (id, mute) => checked(call.set_mute(id, mute ? 1 : 0), 'set mute')
  const set_profile = async (id, profile) => checked(call.set_profile(id, profile), 'set profile')
  const set_port = async (id, index) => checked(call.set_port(id, index), 'set port')

  const scratch_buffer = async () => {
    if (scratch === null) scratch = shim.alloc(LEVEL_BYTES).catch(the_error)
    const pointer = await scratch
    if (!(pointer instanceof Error)) return pointer
    scratch = null
    return null
  }

  const readLevels = async () => {
    if (!live) return null
    const levels = await scratch_buffer()
    if (levels === null) return null
    const count = await call.levels(levels, LEVEL_COUNT).catch(the_error)
    if (count instanceof Error || count !== LEVEL_COUNT) return null
    const bytes = await Promise.resolve().then(() => read(levels, LEVEL_BYTES)).catch(the_error)
    return bytes instanceof Error ? null : to_levels(bytes)
  }

  const release_scratch = async () => {
    const pointer = scratch === null ? null : await scratch
    scratch = null
    if (pointer !== null && !(pointer instanceof Error)) await shim.free(pointer).catch(noop)
  }

  const close = async () => {
    live = false
    buffer = null
    await release_scratch()
    await call.close().catch(noop)
    return null
  }

  return {
    name: 'pipewire',
    open,
    poll,
    reconcile,
    close,
    readLevels,
    set_default,
    set_volume,
    set_mute,
    set_profile,
    set_port,
  }
}
