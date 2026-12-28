import { stat, mkdir, chmod } from 'rt:io'
import { parse_notify } from './notify.js'

export { parse_notify }

const the_error = (error) => error

export const manager_of = (unit) => {
  if (unit.manager !== undefined && unit.manager !== null) return unit.manager
  if (unit.definition.kind === 'inproc') return 'in-server'
  if (unit.mode === 'inherit') return 'host'
  return 'session'
}

export const fatal_of = (definition) => definition.fatal === true || definition.kind === 'session'


export const backoff_delay = (definition, attempt) => {
  const backoff = definition.backoff ?? {}
  const initial = Number(backoff.initialMs ?? 500)
  const factor = Number(backoff.factor ?? 2)
  const maximum = Number(backoff.maxMs ?? 8000)
  return Math.min(initial * Math.pow(factor, Math.max(0, attempt - 1)), maximum)
}

export const should_restart = (definition, status) => {
  if (definition.restart === 'always') return true
  if (definition.restart === 'on-failure') return status?.success !== true
  return false
}

const stat_exists = async (path) => !((await stat(path).catch(the_error)) instanceof Error)

export const default_probe = Object.freeze({
  exists: stat_exists,
  socket: stat_exists,
})

export const default_ensure = async (path) => {
  await mkdir(path).catch(the_error)
  await chmod(path, 0o700).catch(the_error)
}

export const result_code = (result, service = false) => {
  if (result?.stopped === true) return 0
  if (service) return result?.status?.success === true ? 0 : 1
  return result?.status?.code ?? 1
}
