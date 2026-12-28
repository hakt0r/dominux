import { SOURCE_SHARE, exe_path, server_bin } from '../cli/layout.js'
import { bar_argv } from '../session/plan.js'
import { seat_server_args } from './seat.js'

export const SERVER_ENTRY = `${SOURCE_SHARE}/src/main.js`
export const SERVER_FLAG = '--server'
const RUNTIME_BINARY = 'jsrex'

export const server_options = (config, seat = null) => {
  const options = []
  if (config.noauth !== false) options.push('-noauth')
  if (config.nested) options.push('-nested')
  if (config.headless) options.push('-headless')
  if (config.refresh !== null && config.refresh !== undefined) options.push('-refresh', String(config.refresh))
  for (const arg of config.serverArgs ?? []) options.push(String(arg))
  if (seat !== null && seat !== undefined) options.push(...seat_server_args(seat))
  return options
}

const server_argv = (binary, display, config, marker = [], seat = null) =>
  [binary, ...marker, '--', `:${display}`, ...server_options(config, seat)]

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
