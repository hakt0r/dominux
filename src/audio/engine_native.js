import { attempt } from '../async.js'
import { open_audio_backend } from '../backend/audio.js'
import { load_shim } from '../backend/shim.js'
import { is_object } from './guards.js'
import { create_native_shm } from './native_shm.js'
import { create_engine_adapter } from './engine_native_adapter.js'
export const create_native_engine = async (options = {}) => {
  const backend = options.backend ?? await attempt(() => open_audio_backend(options))
  if (backend instanceof Error) return backend
  if (!is_object(backend) || typeof backend.init !== 'function' || typeof backend.snapshot !== 'function') {
    return new Error('audio: native backend is unavailable')
  }
  const shim = options.shim !== undefined
    ? options.shim
    : (options.backend === undefined && options.shm !== false ? await attempt(() => load_shim()) : null)
  return create_engine_adapter(backend, options, create_native_shm(shim instanceof Error ? null : shim))
}
