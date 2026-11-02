import { create_provider, item, menu, section } from '../provider.js'
import {
  RADIO_OFF,
  RADIO_ON,
  READ_DEVICES,
  READ_WIFI,
  RESCAN,
  address_argv,
  connect_argv,
  device_argv,
  disconnect_argv,
  system_runner,
} from './commands.js'
import { parse_address, parse_devices, parse_wifi } from './parse.js'
import {
  access_point_detail,
  active_of,
  build_status,
  describe,
  element_of,
  is_open,
  missing_status,
  signal_tone,
  signal_glyph,
  wifi_radio_on,
  with_error,
} from './status.js'

const ICON = '󰖩'
const TITLE = 'Network'
const DEFAULT_INTERVAL = 6000
const WIFI_PREFIX = 'wifi:'
const DEVICE_PREFIX = 'device:'
const LOOPBACK = 'loopback'
const WIFI = 'wifi'
const CONNECTED = 'connected'
const EMPTY_RESULT = Object.freeze({ code: 0, stdout: '', stderr: '' })
const the_error = (error) => error

const failure = (error) => ({ code: null, stdout: '', stderr: String(error?.message ?? error ?? '') })

const normalize = (result) => ({
  code: result?.code ?? null,
  stdout: String(result?.stdout ?? ''),
  stderr: String(result?.stderr ?? ''),
})

const message_of = (result) => result.stderr.trim() || result.stdout.trim() || 'nmcli failed'

const command_result = (result) => ({ ok: result.code === 0, error: result.code === 0 ? null : message_of(result) })

const runner_of = (runner) => (argv) =>
  Promise.resolve()
    .then(() => runner(argv))
    .then(normalize, failure)

const read_ip = async (run, device) => {
  const result = await run(address_argv(device))
  return result.code === 0 ? parse_address(result.stdout) : ''
}

const read_status = async (run) => {
  const devices_result = await run(READ_DEVICES)
  if (devices_result.code !== 0) return missing_status(message_of(devices_result))
  const devices = parse_devices(devices_result.stdout)
  const has_wifi = devices.some((device) => device.type === WIFI)
  const wifi_result = has_wifi ? await run(READ_WIFI) : EMPTY_RESULT
  const access_points = wifi_result.code === 0 ? parse_wifi(wifi_result.stdout) : []
  const active = active_of(devices)
  const ip = active === null ? '' : await read_ip(run, active.device)
  return build_status({ devices, access_points, ip })
}

const secured = (access_point) => access_point !== undefined && !is_open(access_point.security)

const connect = async (run, status, ssid) => {
  const access_point = status.access_points.find((entry) => entry.ssid === ssid)
  if (access_point === undefined) return { ok: false, error: `unknown network: ${ssid}` }
  // Launching nmcli for a secured network without a key would sit on an
  // interactive prompt, so report it in the menu instead of blocking the bar.
  if (secured(access_point)) return { ok: false, error: `password required for ${ssid}` }
  return command_result(await run(connect_argv(ssid)))
}

const disconnect = async (run, status) =>
  status.active === null
    ? { ok: false, error: 'nothing connected' }
    : command_result(await run(disconnect_argv(status.active.device)))

const device_action = async (run, rest) => {
  const [device, direction] = rest.split(':')
  if (!device || (direction !== 'up' && direction !== 'down')) return { ok: false, error: `unknown action: ${DEVICE_PREFIX}${rest}` }
  return command_result(await run(device_argv(device, direction === 'up')))
}

const apply = async (run, status, action) => {
  if (action === 'radio:on') return command_result(await run(RADIO_ON))
  if (action === 'radio:off') return command_result(await run(RADIO_OFF))
  if (action === 'rescan') return command_result(await run(RESCAN))
  if (action === 'disconnect') return disconnect(run, status)
  if (action.startsWith(WIFI_PREFIX)) return connect(run, status, action.slice(WIFI_PREFIX.length))
  if (action.startsWith(DEVICE_PREFIX)) return device_action(run, action.slice(DEVICE_PREFIX.length))
  return { ok: false, error: `unknown action: ${action}` }
}

const access_point_items = (status) =>
  status.access_points.map((access_point) =>
    item({
      kind: 'radio',
      action: `${WIFI_PREFIX}${access_point.ssid}`,
      label: access_point.ssid,
      detail: access_point_detail(access_point),
      icon: signal_glyph(access_point.signal),
      trailing: `${access_point.signal}%`,
      tone: signal_tone(access_point.signal),
      checked: access_point.in_use,
    }),
  )

const radio_toggle = (status) => {
  const on = wifi_radio_on(status)
  return item({ kind: 'toggle', action: on ? 'radio:off' : 'radio:on', label: 'Wi-Fi', detail: on ? 'on' : 'off', icon: on ? '󰖩' : '󰖪', checked: on })
}

const signal_meter = (status) =>
  status.link !== WIFI || status.signal === null
    ? []
    : [item({ kind: 'meter', label: 'Signal', detail: `${status.signal}%`, value: status.signal / 100, tone: signal_tone(status.signal) })]

const disconnect_item = (status) =>
  status.active === null
    ? []
    : [item({ action: 'disconnect', label: 'Disconnect', detail: status.active.connection || status.active.device, icon: '󰖪', tone: 'warn' })]

const wifi_section = (status) =>
  section('Wi-Fi', [
    ...access_point_items(status),
    radio_toggle(status),
    item({ action: 'rescan', label: 'Rescan networks', icon: '󰑐' }),
    ...signal_meter(status),
    ...disconnect_item(status),
  ])

const device_item = (status, device) => {
  const up = device.state !== CONNECTED
  return item({
    action: `${DEVICE_PREFIX}${device.device}:${up ? 'up' : 'down'}`,
    label: device.connection || device.device,
    detail: `${device.type} · ${device.state}`,
    icon: '󰈀',
    trailing: device.state === CONNECTED ? status.ip : '',
    tone: device.state === CONNECTED ? 'good' : 'dim',
  })
}

const devices_section = (status) => {
  const rows = status.devices
    .filter((device) => device.type !== WIFI && device.type !== LOOPBACK)
    .map((device) => device_item(status, device))
  return rows.length === 0 ? null : section('Devices', rows)
}

const offline_section = (status) =>
  section('NetworkManager', [
    item({ kind: 'label', label: 'NetworkManager is not running', detail: status.error, tone: 'bad' }),
  ])

const error_section = (status) =>
  status.error === null || status.error === '' ? null : section('', [item({ kind: 'label', label: status.error, tone: 'bad' })])

const sections_of = (status) => {
  if (!status.available) return [offline_section(status)]
  const body = [wifi_section(status), devices_section(status)].filter((entry) => entry !== null)
  const failure_row = error_section(status)
  return failure_row === null ? body : [failure_row, ...body]
}

const menu_of = (status) =>
  menu({
    title: TITLE,
    subtitle: describe(status),
    icon: ICON,
    footer: status.available ? 'nmcli' : 'NetworkManager',
    width: 320,
    sections: sections_of(status),
  })

export const create_net = ({ runner = system_runner, interval = DEFAULT_INTERVAL } = {}) => {
  const run = runner_of(runner)
  let state = missing_status()
  let last_error = null
  let in_flight = null

  const assign = (next) => {
    state = with_error(next, last_error)
  }

  const assign_error = (error) => {
    state = missing_status(String(error?.message ?? error))
  }

  const clear_flight = () => {
    in_flight = null
  }

  const refresh_status = () => {
    if (in_flight !== null) return in_flight
    in_flight = read_status(run).then(assign, assign_error).finally(clear_flight)
    return in_flight
  }

  const reread = async () => {
    if (in_flight !== null) await in_flight.catch(the_error)
    return refresh_status()
  }

  const act = async (action) => {
    const outcome = await apply(run, state, action)
    last_error = outcome.error
    await reread()
    return outcome.ok
  }

  return create_provider({
    id: 'net',
    title: TITLE,
    icon: ICON,
    interval,
    async update() {
      await refresh_status()
    },
    element: () => element_of(state),
    menu: () => menu_of(state),
    async act(action) {
      await act(action)
    },
  })
}
