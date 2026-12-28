import { read_env, strip_slash } from '../env.js'
import { text_of } from '../value.js'
const DEFAULT_SOCKET = 'audio/control'
const SERVICE_MODES = new Set(['builtin', 'service', 'audio'])
const PIPEWIRE_MODES = new Set(['pipewire', 'external', 'inherit', 'system', 'bundle', 'off', 'disabled'])
export const configured_socket = (environment) => text_of(read_env(environment, 'DOMINUX_AUDIO_SOCKET'))
export const service_mode = (environment) => text_of(read_env(environment, 'DOMINUX_AUDIO_SERVER')).toLowerCase()
export const is_service_mode = (value) => SERVICE_MODES.has(value)
export const is_pipewire_mode = (value) => PIPEWIRE_MODES.has(value)
export const service_socket_path = (environment) => {
  const explicit = configured_socket(environment)
  if (explicit !== '') return explicit
  const runtime = text_of(read_env(environment, 'DOMINUX_RUNTIME_DIR')) ||
    text_of(read_env(environment, 'XDG_RUNTIME_DIR')) || text_of(read_env(environment, 'PIPEWIRE_RUNTIME_DIR'))
  return runtime === '' ? '' : `${strip_slash(runtime)}/${DEFAULT_SOCKET}`
}
