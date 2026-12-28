import { execPath } from 'rt:process'
import { SOURCE_SHARE, exe_path, is_compiled } from '../cli/layout.js'

export const invocation_info = async (options = {}) => {
  const compiled = options.compiled ?? is_compiled()
  const share = options.share ?? SOURCE_SHARE
  if (compiled) return { compiled: true, exe: options.exe ?? await exe_path(), share }
  return { compiled: false, exe: options.exe ?? execPath(), share }
}

export const builtin_argv = (worker, options = {}) => {
  const compiled = options.compiled === true
  const exe = options.exe ?? 'dominux'
  const share = options.share ?? SOURCE_SHARE
  if (compiled) return [exe, 'service', 'exec', worker]
  return [exe, 'run', `${share}/tools/dominux.js`, 'service', 'exec', worker]
}

export const argv_for_exec = async (exec, options = {}) => {
  if (exec === null || exec === undefined) return null
  if (typeof exec.builtin === 'string' && exec.builtin !== '') {
    const info = await invocation_info(options)
    return builtin_argv(exec.builtin, info)
  }
  if (typeof exec.binary === 'string' && exec.binary !== '') {
    return [exec.binary, ...(exec.args ?? []).map(String)]
  }
  return null
}

export const service_argv = (definition, options = {}) =>
  argv_for_exec(definition?.exec ?? null, options)
