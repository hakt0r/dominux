import { env } from 'rt:io'
import { exe_path, server_bin, SOURCE_SHARE } from '../cli/layout.js'
import { bar_argv } from '../session/plan.js'
import { seat_server_args } from './seat.js'
export const SERVER_ENTRY = `${SOURCE_SHARE}/src/main.js`
export const SERVER_FLAG = '--server'
const RUNTIME_BINARY = 'jsrex'
const CLI_ENTRY = `${SOURCE_SHARE}/tools/dominux.js`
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
export const inspect_args = (config, read_env = env) => {
  const configured = typeof config?.inspect === 'string' && config.inspect !== ''
  const chosen = configured ? config.inspect : read_env('DOMINUX_SERVER_INSPECT')
  const value = typeof chosen === 'string' ? chosen.trim() : ''
  if (value === '') return []
  return [value.startsWith('--inspect') ? value : `--inspect=${value}`]
}
const server_argv = (binary, display, config, marker = [], seat = null, inspect = []) => [
  binary,
  ...inspect,
  ...marker,
  '--',
  `:${display}`,
  ...server_options(config, seat),
]
const is_runtime = (path) => path.split('/').pop() === RUNTIME_BINARY
export const server_invocation = ({ binary, exe }, display, config, seat = null) => {
  const inspect = inspect_args(config)
  if (binary !== null) return server_argv(binary, display, config, [], seat, inspect)
  if (is_runtime(exe)) {
    return [exe, ...inspect, 'run', SERVER_ENTRY, '--', `:${display}`, ...server_options(config, seat)]
  }
  return server_argv(exe, display, config, [SERVER_FLAG], seat, inspect)
}
export const server_command = async (display, config, seat = null) => {
  const targets = { binary: await server_bin(), exe: await exe_path() }
  return server_invocation(targets, display, config, seat)
}
export const bar_invocation = async () => {
  const exe = await exe_path()
  return is_runtime(exe) ? [exe, 'run', CLI_ENTRY] : [exe]
}
export const bar_command = async (display) => bar_argv(await bar_invocation(), display)
