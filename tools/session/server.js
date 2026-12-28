import { exe_path, server_bin, SOURCE_SHARE } from '../cli/layout.js'
import { bar_argv } from '../session/plan.js'
import { seat_server_args } from './seat.js'
export const SERVER_ENTRY = `${SOURCE_SHARE}/src/main.js`
export const SERVER_FLAG = '--server'
const RUNTIME_BINARY = 'jsrex'
const option_flags = (config) => [
  ...(config.noauth !== false ? ['-noauth'] : []),
  ...(config.nested ? ['-nested'] : []),
  ...(config.headless ? ['-headless'] : []),
  ...(config.refresh !== null && config.refresh !== undefined ? ['-refresh', String(config.refresh)] : []),
  ...(config.serverArgs ?? []).map(String),
]
export const server_options = (config, seat = null) => [
  ...option_flags(config),
  ...(seat !== null && seat !== undefined ? seat_server_args(seat) : []),
]
const server_argv = (binary, display, config, marker = [], seat = null) => [
  binary,
  ...marker,
  '--',
  `:${display}`,
  ...server_options(config, seat),
]
const is_runtime = (path) => path.split('/').pop() === RUNTIME_BINARY
export const server_command = async (display, config, seat = null) => {
  const binary = await server_bin()
  if (binary !== null) return server_argv(binary, display, config, [], seat)
  const exe = await exe_path()
  if (is_runtime(exe)) return [exe, 'run', SERVER_ENTRY, '--', `:${display}`, ...server_options(config, seat)]
  return server_argv(exe, display, config, [SERVER_FLAG], seat)
}
const CLI_ENTRY = `${SOURCE_SHARE}/tools/dominux.js`
export const bar_invocation = async () => {
  const exe = await exe_path()
  return is_runtime(exe) ? [exe, 'run', CLI_ENTRY] : [exe]
}
export const bar_command = async (display) => bar_argv(await bar_invocation(), display)
