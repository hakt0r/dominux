// icon — the one rt:ffi adapter for libdominux-icon.so.1 (dxicon_*).

import { isPointer, pointerHandle, readMemory, writeMemory } from 'rt:ffi'
import { candidate_paths, open_native } from './native.js'
import { load_shim } from './shim.js'

export const ICON_LIBRARY = 'libdominux-icon.so.1'
export const ICON_ALIASES = Object.freeze(['libdominux-icon.so'])
export const ICON_ENV = Object.freeze(['DOMINUX_ICON_LIB', 'DOMINUX_ICON'])
export const ICON_ABI_VERSION = 1
export const ICON_ERROR_BYTES = 256
export const DEFAULT_MAX_SIDE = 512
export const DEFAULT_MAX_PIXELS = 1_000_000

export const DXICON = Object.freeze({
  OK: 0,
  ERR: -1,
  FORMAT: -2,
  LIMIT: -3,
  MEMORY: -4,
  INPUT: -5,
})

export const ICON_SYMBOLS = Object.freeze({
  abi: ['dxicon_abi', 'i32()'],
  decode: ['dxicon_decode', 'i32(ptr,i32,str,i32,i32,i32)'],
  width: ['dxicon_width', 'i32()'],
  height: ['dxicon_height', 'i32()'],
  data: ['dxicon_data', 'ptr()'],
  error: ['dxicon_error', 'ptr()'],
})

const DECODER = new TextDecoder()
const the_error = (error) => error
const noop = () => {}

const to_number = (value) => (typeof value === 'bigint' ? Number(value) : Number(value))
const has_options = (options) => options !== null && typeof options === 'object' && Object.keys(options).length > 0

const positive_int = (value, fallback) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : fallback
}

const nonnegative_int = (value) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : 0
}

const null_pointer = (value) => !isPointer(value) || pointerHandle(value) === 0

const error_text = async (calls) => {
  const pointer = await Promise.resolve().then(() => calls.error()).catch(the_error)
  if (pointer instanceof Error || null_pointer(pointer)) return ''
  const bytes = await readMemory(pointer, ICON_ERROR_BYTES).catch(the_error)
  if (bytes instanceof Error) return ''
  const end = bytes.indexOf(0)
  return DECODER.decode(end < 0 ? bytes : bytes.subarray(0, end)).trim()
}

const failure = async (calls, what, code) => {
  const detail = await error_text(calls)
  return new Error(`dominux icon: ${what} failed (${code})${detail === '' ? '' : `: ${detail}`}`)
}

const check_abi = async (calls) => {
  const value = await Promise.resolve().then(() => calls.abi()).catch(the_error)
  if (value instanceof Error) return value
  const version = to_number(value)
  if (version !== ICON_ABI_VERSION) {
    return new Error(`dominux icon: ABI mismatch: library ${version}, expected ${ICON_ABI_VERSION}`)
  }
  return null
}

const load_library = async (options) => {
  if (typeof options.open_native === 'function') {
    const opened = await Promise.resolve().then(() => options.open_native(ICON_LIBRARY, {
      env: options.env ?? ICON_ENV,
      aliases: options.aliases ?? ICON_ALIASES,
      symbols: ICON_SYMBOLS,
      get_env: options.get_env,
      dirs: options.dirs,
    })).catch(the_error)
    return opened instanceof Error ? opened : { lib: opened.lib, path: opened.path ?? null, symbols: opened.symbols }
  }
  const opened = await open_native(ICON_LIBRARY, {
    env: options.env ?? ICON_ENV,
    aliases: options.aliases ?? ICON_ALIASES,
    symbols: ICON_SYMBOLS,
    get_env: options.get_env,
    dirs: options.dirs,
  }).catch(the_error)
  if (opened instanceof Error) return opened
  return { lib: opened.lib, path: opened.path ?? null, symbols: opened.symbols }
}

const create_adapter = (lib, path, calls, options) => {
  let shim_loading = null

  const shim_of = async () => {
    if (options.shim !== undefined && options.shim !== null) return options.shim
    if (shim_loading === null) {
      shim_loading = load_shim().catch((error) => {
        shim_loading = null
        return error
      })
    }
    return shim_loading
  }

  const decode = async (bytes, decode_options = {}) => {
    if (!(bytes instanceof Uint8Array)) return new Error('dominux icon: expected a Uint8Array')
    const shim = await shim_of()
    if (shim instanceof Error) return shim
    const ptr = await shim.alloc(Math.max(1, bytes.length)).catch(the_error)
    if (ptr instanceof Error) return ptr
    if (null_pointer(ptr)) return new Error('dominux icon: buffer allocation failed')
    const written = bytes.length === 0
      ? null
      : await writeMemory(ptr, bytes).catch(the_error)
    if (written instanceof Error) {
      await shim.free(ptr).catch(noop)
      return written
    }
    const format = String(decode_options.format ?? '')
    const target = nonnegative_int(decode_options.target)
    const max_side = positive_int(decode_options.max_side, DEFAULT_MAX_SIDE)
    const max_pixels = positive_int(decode_options.max_pixels, DEFAULT_MAX_PIXELS)
    const raw = await Promise.resolve()
      .then(() => calls.decode(ptr, bytes.length, format, target, max_side, max_pixels))
      .catch(the_error)
    await shim.free(ptr).catch(noop)
    if (raw instanceof Error) return raw
    const code = to_number(raw)
    if (!Number.isFinite(code)) return new Error('dominux icon: decode returned an invalid code')
    if (code < 0) return failure(calls, 'decode', code)
    const [width_raw, height_raw, data] = await Promise.all([
      Promise.resolve().then(() => calls.width()).catch(the_error),
      Promise.resolve().then(() => calls.height()).catch(the_error),
      Promise.resolve().then(() => calls.data()).catch(the_error),
    ])
    if (width_raw instanceof Error) return width_raw
    if (height_raw instanceof Error) return height_raw
    if (data instanceof Error) return data
    const width = to_number(width_raw)
    const height = to_number(height_raw)
    if (!(width > 0) || !(height > 0)) return new Error('dominux icon: decoder returned an invalid size')
    if (null_pointer(data)) return new Error('dominux icon: decoder returned no pixels')
    const rgba = await readMemory(data, width * height * 4).catch(the_error)
    if (rgba instanceof Error) return rgba
    return {
      width,
      height,
      rgba: rgba instanceof Uint8Array ? rgba : Uint8Array.from(rgba ?? []),
      format: decode_options.format ?? null,
    }
  }

  const adapter = Object.freeze({
    lib,
    path,
    abi: ICON_ABI_VERSION,
    version: ICON_ABI_VERSION,
    available: true,
    decode,
    probe: async (bytes, decode_options = {}) => !((await decode(bytes, decode_options)) instanceof Error),
    error: () => error_text(calls),
    unload: () => (typeof lib.close === 'function'
      ? Promise.resolve().then(() => lib.close()).catch(the_error).then((value) => (value instanceof Error ? value : null))
      : null),
  })
  return adapter
}

export const open_icon_backend = async (options = {}) => {
  const opened = await load_library(options)
  if (opened instanceof Error) return opened
  const abi = await check_abi(opened.symbols)
  if (abi instanceof Error) {
    await opened.lib.close().catch(noop)
    return abi
  }
  return create_adapter(opened.lib, opened.path, opened.symbols, options)
}

let loading = null

export const load_icon_native = (options = {}) => {
  if (has_options(options)) return open_icon_backend(options)
  if (loading === null) {
    loading = open_icon_backend({}).catch((error) => {
      loading = null
      return error
    })
  }
  return loading
}

export const reset_icon = () => {
  loading = null
}

export const candidate_libraries = (options = {}) =>
  candidate_paths(ICON_LIBRARY, {
    env: options.env ?? ICON_ENV,
    aliases: options.aliases ?? ICON_ALIASES,
    get_env: options.get_env,
    dirs: options.dirs,
  })
