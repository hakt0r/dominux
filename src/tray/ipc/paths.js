import { read_env, strip_slash } from '../env.js'
const text = (value) => (typeof value === 'string' ? value.trim() : '')
export const control_env_key = (service) => `DOMINUX_${String(service).toUpperCase()}_CONTROL`
export const configured_control = (service, environment) => text(read_env(environment, control_env_key(service)))
export const runtime_dir = (environment) => text(read_env(environment, 'DOMINUX_RUNTIME_DIR'))
export const control_path = (service, runtime) => {
  const root = strip_slash(text(runtime))
  return root === '' ? '' : `${root}/${service}/control`
}
export const service_control_path = (service, environment) => {
  const explicit = configured_control(service, environment)
  if (explicit !== '') return explicit
  return control_path(service, runtime_dir(environment))
}
