import { attempt } from '../async.js'
import { env as process_env } from 'rt:io'
import { create_fake_engine } from './fake_engine.js'
import { create_native_engine } from './engine_native.js'
export { DEFAULT_DEVICE, DEFAULT_SINK, DEFAULT_SOURCE } from './engine_model.js'
export { create_fake_engine, create_native_engine }
export const AUDIO_ENGINE_ENV = 'DOMINUX_AUDIO_ENGINE'
const FAKE_MODES = ['fake', 'none', 'off', '0', 'false']
const env_value = (options, key) => {
  if (typeof options.get_env === 'function') {
    const value = options.get_env(key)
    return typeof value === 'string' && value !== '' ? value : null
  }
  if (options.env?.[key] !== undefined && options.env?.[key] !== null) return String(options.env[key])
  const value = process_env(key)
  return typeof value === 'string' && value !== '' ? value : null
}
export const engine_mode = (options = {}) => {
  const raw = typeof options.engine === 'string'
    ? options.engine
    : (options.engine_mode ?? options.engine_kind ?? env_value(options, AUDIO_ENGINE_ENV))
  return FAKE_MODES.includes(String(raw ?? '').trim().toLowerCase()) ? 'fake' : 'native'
}
export const connect_native = async (options = {}) => {
  if (typeof options.connect_native === 'function') return attempt(() => options.connect_native(options))
  if (engine_mode(options) === 'fake') return new Error('audio: fake engine requested')
  return attempt(() => create_native_engine(options))
}
export const create_engine = async (options = {}) => {
  const injected = typeof options.engine === 'string' ? null : options.engine
  if (injected !== undefined && injected !== null) return injected
  if (engine_mode(options) === 'fake') return create_fake_engine(options)
  if (
    options.prefer_native === true || typeof options.connect_native === 'function' || typeof options.engine === 'string'
  ) {
    const native = await connect_native(options)
    if (!(native instanceof Error)) return native
    if (options.fallback_fake === false) return native
    return create_fake_engine(options)
  }
  return create_fake_engine(options)
}
