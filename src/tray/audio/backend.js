// backend — selects the builtin audio service control socket when configured or
// present on disk, otherwise the native PipeWire client.

import { stat } from 'rt:io'
import { create_native_backend } from './backend_pipewire.js'
import { create_service_backend } from './backend_service.js'
import {
  configured_socket,
  is_pipewire_mode,
  is_service_mode,
  service_mode,
  service_socket_path,
} from './service_env.js'

export { create_native_backend } from './backend_pipewire.js'
export { create_service_backend } from './backend_service.js'
export { service_socket_path } from './service_env.js'

const the_error = (error) => error
const the_false = () => false
const nonempty = (value) => (typeof value === 'string' && value !== '' ? value : '')

const socket_exists = async (path) => {
  const info = await Promise.resolve().then(() => stat(path)).catch(the_error)
  return !(info instanceof Error)
}

const named = (backend, name) => {
  if (backend === null || typeof backend !== 'object' || typeof backend.name === 'string') return backend
  return { ...backend, name }
}

const selected_socket = (options) => {
  if (nonempty(options.socket)) return options.socket
  return service_socket_path(options.env)
}

export const select_backend = async (options = {}) => {
  const mode = service_mode(options.env)
  if (is_service_mode(mode)) return { name: 'audio', socket: selected_socket(options) }
  if (is_pipewire_mode(mode)) return { name: 'pipewire', socket: '' }
  const explicit = nonempty(options.socket) ? options.socket : configured_socket(options.env)
  if (explicit !== '') return { name: 'audio', socket: explicit }
  const path = service_socket_path(options.env)
  if (path === '') return { name: 'pipewire', socket: '' }
  const check = typeof options.exists === 'function' ? options.exists : socket_exists
  const present = await Promise.resolve().then(() => check(path)).catch(the_false)
  return present === true ? { name: 'audio', socket: path } : { name: 'pipewire', socket: '' }
}

export const create_audio_backend = async (options = {}) => {
  const selected = await select_backend(options).catch(the_error)
  if (selected instanceof Error) return selected
  if (selected.name === 'audio') {
    const factory = typeof options.service === 'function' ? options.service : create_service_backend
    const made = await Promise.resolve()
      .then(() => factory({
        env: options.env,
        socket: selected.socket,
        ...(options.service_options ?? {}),
      }))
      .catch(the_error)
    return made instanceof Error ? made : named(made, 'audio')
  }
  const factory = typeof options.pipewire === 'function' ? options.pipewire : create_native_backend
  const made = await Promise.resolve()
    .then(() => factory(options.pipewire_options ?? {}))
    .catch(the_error)
  return made instanceof Error ? made : named(made, 'pipewire')
}
