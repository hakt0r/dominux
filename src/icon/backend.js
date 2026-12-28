import { the_error } from '../async.js'
export const ICON_BACKEND_ABI = 1
export const NO_BACKEND = 'icon: native decoder unavailable'
const callback_of = (source) => {
  if (typeof source === 'function') return source
  if (source === null || source === undefined || typeof source !== 'object') return null
  const candidate = source.decode ?? source.decode_rgba ?? source.decode_bytes ?? null
  return typeof candidate === 'function' ? candidate.bind(source) : null
}
const abi_of = (source) => {
  if (source === null || source === undefined || typeof source !== 'object') return null
  const value = typeof source.abi === 'function' ? source.abi() : source.abi
  return value === undefined || value === null ? null : Number(value)
}
const pixels_of = (result) => {
  if (result === null || typeof result !== 'object') return null
  if (result instanceof Error) return result
  const width = Math.trunc(Number(result.width))
  const height = Math.trunc(Number(result.height))
  if (!(width > 0) || !(height > 0)) return new Error('icon: decoder returned an invalid size')
  const raw = result.rgba ?? result.data ?? null
  if (raw === null) return new Error('icon: decoder returned no pixels')
  const rgba = raw instanceof Uint8Array ? raw : Uint8Array.from(raw)
  if (rgba.length < width * height * 4) return new Error('icon: decoder returned truncated pixels')
  return { width, height, rgba, format: result.format ?? null }
}
export const create_icon_backend = ({ native = null, decode = null, abi = null, decodeFn = null } = {}) => {
  const source = native ?? decode ?? decodeFn
  const callback = callback_of(source)
  const version = abi === null || abi === undefined ? abi_of(source) ?? ICON_BACKEND_ABI : Number(abi)
  const available = callback !== null && version === ICON_BACKEND_ABI
  const run = async (bytes, options = {}) => {
    if (!available) return new Error(NO_BACKEND)
    const result = await Promise.resolve().then(() => callback(bytes, options)).catch(the_error)
    return result instanceof Error ? result : pixels_of(result)
  }
  return Object.freeze({
    version,
    get available() {
      return available
    },
    decode: run,
    probe: async (bytes, options = {}) => !((await run(bytes, options)) instanceof Error),
  })
}
export const create_stub_backend = (options = {}) => create_icon_backend({ ...options, native: null, decode: null })
export const create_default_backend = () => {
  let loading = null
  const backend_of = () => {
    if (loading === null) {
      loading = import('../backend/icon.js').then((module) => module.load_icon_native())
        .then(
          (native) => (native instanceof Error ? create_stub_backend() : create_icon_backend({ native })),
          the_error,
        )
        .then((value) => (value instanceof Error ? create_stub_backend() : value))
    }
    return loading
  }
  return Object.freeze({
    version: ICON_BACKEND_ABI,
    get available() {
      return true
    },
    async decode(bytes, options = {}) {
      return (await backend_of()).decode(bytes, options)
    },
    async probe(bytes, options = {}) {
      return (await backend_of()).probe(bytes, options)
    },
  })
}
