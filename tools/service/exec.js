import { execPath } from 'rt:process'
import { exe_path, is_compiled, SOURCE_SHARE } from '../cli/layout.js'
const invocation_info = async (options = {}) => {
  const share = options.share ?? SOURCE_SHARE
  if (options.compiled ?? is_compiled()) return { compiled: true, exe: options.exe ?? await exe_path(), share }
  return { compiled: false, exe: options.exe ?? execPath(), share }
}
export const builtin_argv = (worker, options = {}) => {
  const exe = options.exe ?? 'dominux'
  if (options.compiled === true) return [exe, 'service', 'exec', worker]
  return [exe, 'run', `${options.share ?? SOURCE_SHARE}/tools/dominux.js`, 'service', 'exec', worker]
}
export const argv_for_exec = async (exec, options = {}) => {
  if (exec === null || exec === undefined) return null
  if (typeof exec.builtin === 'string' && exec.builtin !== '') {
    return builtin_argv(exec.builtin, await invocation_info(options))
  }
  if (typeof exec.binary === 'string' && exec.binary !== '') return [exec.binary, ...(exec.args ?? []).map(String)]
  return null
}
export const service_argv = (definition, options = {}) => argv_for_exec(definition?.exec ?? null, options)
