import { stat } from 'rt:io'
import { as_false, the_error } from '../../async.js'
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
const nonempty = (value) => (typeof value === 'string' && value !== '' ? value : '')
const socket_exists = async (path) =>
  !((await Promise.resolve().then(() => stat(path)).catch(the_error)) instanceof Error)
const named = (backend, name) =>
  backend === null || typeof backend !== 'object' || typeof backend.name === 'string' ? backend : { ...backend, name }
const selected_socket = (options) => nonempty(options.socket) || service_socket_path(options.env)
export const select_backend = async (options = {}) => {
  const mode = service_mode(options.env)
  if (is_service_mode(mode)) return { name: 'audio', socket: selected_socket(options) }
  if (is_pipewire_mode(mode)) return { name: 'pipewire', socket: '' }
  const explicit = nonempty(options.socket) ? options.socket : configured_socket(options.env)
  if (explicit !== '') return { name: 'audio', socket: explicit }
  const path = service_socket_path(options.env)
  if (path === '') return { name: 'pipewire', socket: '' }
  const check = typeof options.exists === 'function' ? options.exists : socket_exists
  const present = await Promise.resolve().then(() => check(path)).catch(as_false)
  return present === true ? { name: 'audio', socket: path } : { name: 'pipewire', socket: '' }
}
export const create_audio_backend = async (options = {}) => {
  const selected = await select_backend(options).catch(the_error)
  if (selected instanceof Error) return selected
  if (selected.name === 'audio') {
    const factory = typeof options.service === 'function' ? options.service : create_service_backend
    const made = await Promise.resolve()
      .then(() => factory({ env: options.env, socket: selected.socket, ...(options.service_options ?? {}) }))
      .catch(the_error)
    return made instanceof Error ? made : named(made, 'audio')
  }
  const factory = typeof options.pipewire === 'function' ? options.pipewire : create_native_backend
  const made = await Promise.resolve().then(() => factory(options.pipewire_options ?? {})).catch(the_error)
  return made instanceof Error ? made : named(made, 'pipewire')
}
