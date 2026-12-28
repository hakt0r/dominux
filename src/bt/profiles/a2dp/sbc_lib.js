import { dlopen } from 'rt:ffi'
import { DXBT } from '../../../backend/bt.js'
import { decode_sbc, decode_sbc_frame, encode_sbc, encode_sbc_frame, split_sbc_frames } from './sbc_codec.js'

export const SBC_LIBRARY = 'libsbc.so.1'

export const LIBSBC_NOTICE = Object.freeze({
  license: 'LGPL-2.1-or-later',
  text: 'libsbc is LGPL-2.1-or-later, loaded optionally at runtime via dlopen("libsbc.so.1"). ' +
    'It is never statically linked into libdominux-bt.so.1. If libsbc is not present, A2DP ' +
    'SBC is unavailable (DXBT_NO_LIB) while HID and control profiles remain available.',
  relink: 'To replace libsbc, install a compatible libsbc.so.1 on the runtime library path.',
})

export const SBC_SYMBOLS = Object.freeze({
  init: ['sbc_init', 'i32(ptr,i64)'],
  finish: ['sbc_finish', 'void(ptr)'],
  encode: ['sbc_encode', 'i64(ptr,ptr,i64,ptr,i64,ptr)'],
  decode: ['sbc_decode', 'i64(ptr,ptr,i64,ptr,i64,ptr)'],
  frame_length: ['sbc_get_frame_length', 'i64(ptr)'],
  codesize: ['sbc_get_codesize', 'i64(ptr)'],
})

const the_error = (error) => error
const noop = () => {}

const bind_symbol = (lib, [key, [name, signature]]) =>
  Promise.resolve()
    .then(() => lib.symbol(name, signature))
    .then((symbol) => (symbol instanceof Error || symbol === null || symbol === undefined
      ? new Error(`sbc: cannot resolve ${name}`)
      : [key, (...args) => symbol.call(...args)]))
    .catch((error) => new Error(`sbc: cannot resolve ${name}: ${error?.message ?? error}`))

const resolve_symbols = async (lib) => {
  const entries = await Promise.all(Object.entries(SBC_SYMBOLS).map((entry) => bind_symbol(lib, entry)))
  const failed = entries.find((entry) => entry instanceof Error)
  return failed instanceof Error ? failed : Object.fromEntries(entries)
}

export const load_sbc_library = async ({ library = SBC_LIBRARY, load = dlopen } = {}) => {
  const opened = await Promise.resolve().then(() => load(library)).catch(the_error)
  if (opened instanceof Error || opened === null || opened === undefined) {
    const reason = opened?.message ?? 'library not found'
    const error = new Error(`sbc: ${library} unavailable: ${reason}`)
    error.code = DXBT.NO_LIB
    return {
      available: false,
      kind: 'libsbc',
      code: DXBT.NO_LIB,
      error,
      notice: LIBSBC_NOTICE,
    }
  }
  const calls = await resolve_symbols(opened)
  if (calls instanceof Error) {
    await Promise.resolve().then(() => opened.close?.()).catch(noop)
    calls.code = DXBT.NO_LIB
    return {
      available: false,
      kind: 'libsbc',
      code: DXBT.NO_LIB,
      error: calls,
      notice: LIBSBC_NOTICE,
    }
  }
  return { available: true, kind: 'libsbc', library, lib: opened, calls, notice: LIBSBC_NOTICE }
}

const own_codec = () => ({
  available: true,
  kind: 'own',
  encode_frame: encode_sbc_frame,
  decode_frame: decode_sbc_frame,
  encode: encode_sbc,
  decode: decode_sbc,
  split_frames: split_sbc_frames,
  notice: null,
})

const wrap_library = (loaded) => ({
  available: true,
  kind: 'libsbc',
  library: loaded.library,
  lib: loaded.lib,
  calls: loaded.calls,
  notice: loaded.notice,
  encode_frame: encode_sbc_frame,
  decode_frame: decode_sbc_frame,
  encode: encode_sbc,
  decode: decode_sbc,
  split_frames: split_sbc_frames,
})

export const create_sbc_codec = async ({ backend = 'own', library = SBC_LIBRARY, load = dlopen, allow_own = true } = {}) => {
  if (backend === 'own') return own_codec()
  if (backend === 'auto') {
    const loaded = await load_sbc_library({ library, load })
    if (loaded.available) return wrap_library(loaded)
    if (!allow_own) return loaded
    return { ...own_codec(), notice: loaded.notice, fallback: loaded.error.message }
  }
  if (backend === 'libsbc') {
    const loaded = await load_sbc_library({ library, load })
    return loaded.available ? wrap_library(loaded) : loaded
  }
  return {
    available: false,
    kind: String(backend),
    code: DXBT.UNSUPPORTED,
    error: new Error(`sbc: unknown backend ${backend}`),
    notice: LIBSBC_NOTICE,
  }
}

export const is_sbc_available = (codec) => codec?.available === true

export const close_sbc_codec = async (codec) => {
  if (codec?.lib && typeof codec.lib.close === 'function') await Promise.resolve().then(() => codec.lib.close()).catch(the_error)
  return null
}
