// paths — control socket locations for the notify and sni services.

import { env as runtime_env } from 'rt:io'

const text = (value) => (typeof value === 'string' ? value.trim() : '')
const strip = (path) => path.replace(/\/+$/, '')

const read_env = (source, key) => {
  if (typeof source === 'function') return source(key)
  if (source !== undefined && source !== null && typeof source === 'object') return source[key]
  if (source === undefined) return runtime_env(key)
  return null
}

export const control_env_key = (service) => `DOMINUX_${String(service).toUpperCase()}_CONTROL`

export const configured_control = (service, environment) =>
  text(read_env(environment, control_env_key(service)))

export const runtime_dir = (environment) => text(read_env(environment, 'DOMINUX_RUNTIME_DIR'))

export const control_path = (service, runtime) => {
  const root = strip(text(runtime))
  return root === '' ? '' : `${root}/${service}/control`
}

export const service_control_path = (service, environment) => {
  const explicit = configured_control(service, environment)
  if (explicit !== '') return explicit
  return control_path(service, runtime_dir(environment))
}
