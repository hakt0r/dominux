// backend — the flat `dxpw_*` ABI exported by libdominux.so.1. The library
// owns the PipeWire thread loop and publishes one JSON snapshot per change;
// JS never polls the daemon itself.

import { readMemory } from 'rt:ffi'
import { load_shim } from '../../backend/shim.js'

const ERROR_BYTES = 512
const MILLI = 1000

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

const cstring = async (pointer) => {
  const bytes = await readMemory(pointer, ERROR_BYTES)
  const end = bytes.indexOf(0)
  return new TextDecoder().decode(end < 0 ? bytes : bytes.subarray(0, end)).trim()
}

export const create_native_backend = async () => {
  const shim = await load_shim()
  const call = await bind_symbols(shim.lib)
  let live = false
  let buffer = null

  const error_text = async () => {
    const pointer = await call.error().catch(the_error)
    if (pointer instanceof Error) return ''
    return cstring(pointer).catch(as_empty)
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
    const bytes = await readMemory(buffer, length).catch(the_error)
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

  const close = async () => {
    if (!live) return null
    live = false
    buffer = null
    await call.close().catch(noop)
    return null
  }

  return { open, poll, reconcile, close, set_default, set_volume, set_mute, set_profile, set_port }
}
