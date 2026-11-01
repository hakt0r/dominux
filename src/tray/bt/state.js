// state — read BlueZ through bluetoothctl and apply one menu action. The shape
// is plain data the provider can render synchronously.

import {
  DEVICES,
  DEVICES_CONNECTED,
  MISSING_CODE,
  SHOW,
  connect_argv,
  disconnect_argv,
  info_argv,
  pair_argv,
  power_argv,
  safe_run,
  scan_argv,
} from './commands.js'
import { normalize_address, parse_devices, parse_info, parse_show } from './parse.js'

const MAX_DETAILS = 8
const DEVICE_ACTION = /^device:([0-9a-f:]{17}):(connect|disconnect|pair)$/i
const DEVICE_COMMANDS = Object.freeze({ connect: connect_argv, disconnect: disconnect_argv, pair: pair_argv })

export const NO_STATE = Object.freeze({ tool: true, controller: null, connected: [], paired: [], error: '' })

export const action_argv = (action) => {
  const text = String(action ?? '')
  if (text === 'power:on') return power_argv(true)
  if (text === 'power:off') return power_argv(false)
  if (text === 'scan:start') return scan_argv()
  const match = text.match(DEVICE_ACTION)
  if (match === null) return null
  return DEVICE_COMMANDS[match[2].toLowerCase()](normalize_address(match[1]))
}

export const apply = async (runner, action) => {
  const argv = action_argv(action)
  if (argv === null) return null
  const result = await safe_run(runner, argv)
  const next = await read_state(runner)
  return { ...next, error: result.code === 0 ? '' : failure_text(result) }
}

const failure_text = (result) => {
  const line = result.stderr
    .split('\n')
    .map((entry) => entry.trim())
    .find((entry) => entry !== '')
  return line ?? `bluetoothctl exited ${result.code ?? 'unknown'}`
}

export const read_state = async (runner) => {
  const show = await safe_run(runner, SHOW)
  if (show.code === MISSING_CODE || show.code === null) return { ...NO_STATE, tool: false }
  const controller = parse_show(show.stdout)
  if (controller === null) return NO_STATE
  return collect_state(runner, controller)
}

const collect_state = async (runner, controller) => {
  const known = await devices_of(runner, DEVICES)
  const online = controller.powered ? await devices_of(runner, DEVICES_CONNECTED) : []
  const devices = unique_devices([...online, ...known])
  const details = await details_of(runner, devices)
  return { tool: true, controller, ...classify(devices, online, details, controller.powered), error: '' }
}

const devices_of = async (runner, argv) => {
  const result = await safe_run(runner, argv)
  return parse_devices(result.stdout)
}

const unique_devices = (devices) => {
  const seen = new Set()
  const unique = []
  for (const device of devices) {
    if (seen.has(device.address)) continue
    seen.add(device.address)
    unique.push(device)
  }
  return unique
}

const details_of = async (runner, devices) => {
  const rows = await Promise.all(devices.slice(0, MAX_DETAILS).map((device) => info_of(runner, device.address)))
  return new Map(rows.filter((row) => row !== null).map((row) => [row.address, row]))
}

const info_of = async (runner, address) => {
  const result = await safe_run(runner, info_argv(address))
  if (result.code !== 0) return null
  const info = parse_info(result.stdout)
  return { ...info, address: info.address ?? address }
}

const classify = (devices, online, details, powered) => {
  const rows = devices.map((device) => decorate(device, details))
  const online_addresses = new Set(online.map((device) => device.address))
  const connected = rows.filter((row) => online_addresses.has(row.address) || (powered && row.connected))
  const connected_addresses = new Set(connected.map((row) => row.address))
  const paired = rows.filter((row) => !connected_addresses.has(row.address) && row.paired)
  return { connected, paired }
}

const decorate = (device, details) => {
  const info = details.get(device.address)
  return {
    address: device.address,
    name: info?.name || device.name || device.address,
    icon: info?.icon ?? '',
    battery: info?.battery ?? null,
    connected: info?.connected === true,
    paired: info?.paired ?? true,
  }
}
