// index — the Bluetooth tray provider: a dim/off/on/count bar element and a
// menu that reads BlueZ state and dispatches bluetoothctl actions.

import { create_provider, item, menu, section } from '../provider.js'
import { SCAN_SECONDS, system_runner } from './commands.js'
import { NO_STATE, apply, read_state } from './state.js'

const ICON = '󰂯'
const INTERVAL = 8000
const WIDTH = 320
const LOW_BATTERY = 20
const FALLBACK_GLYPH = '󰂯'

const GLYPHS = Object.freeze({
  'audio-headset': '󰋋',
  'audio-card': '󰓃',
  'input-keyboard': '󰌌',
  'input-mouse': '󰍽',
  phone: '󰏲',
  computer: '󰟀',
})

const element = (text, tone, title) => ({ text, tone, title })

export const create_bt = ({ runner = system_runner, interval = INTERVAL } = {}) => {
  let state = NO_STATE

  return create_provider({
    id: 'bt',
    title: 'Bluetooth',
    icon: ICON,
    interval,
    async update() {
      state = await read_state(runner)
    },
    element: () => element_of(state),
    menu: () => menu_of(state),
    async act(action) {
      const next = await apply(runner, action)
      if (next !== null) state = next
    },
  })
}

const element_of = (state) => {
  if (!state.tool) return element('bt --', 'dim', 'Bluetooth: bluetoothctl not found')
  if (state.controller === null) return element('bt --', 'dim', 'Bluetooth: no adapter')
  const alias = state.controller.alias
  if (!state.controller.powered) return element('bt off', 'dim', `Bluetooth off · ${alias}`)
  const count = state.connected.length
  if (count === 0) return element('bt on', 'warn', `Bluetooth on · no devices · ${alias}`)
  return element(`bt ${count}`, 'good', `Bluetooth · ${count} connected · ${alias}`)
}

const menu_of = (state) =>
  menu({
    title: 'Bluetooth',
    subtitle: subtitle_of(state),
    icon: ICON,
    footer: 'bluetoothctl',
    width: WIDTH,
    sections: sections_of(state),
  })

const subtitle_of = (state) => {
  if (!state.tool) return 'bluetoothctl not found'
  if (state.controller === null) return 'no adapter'
  return `${state.controller.alias} · ${state.controller.address}`
}

const sections_of = (state) => {
  if (!state.tool) return [missing_section('bluetoothctl not found', 'install the bluez package', 'warn')]
  if (state.controller === null) return [missing_section('No Bluetooth adapter', 'no controller found', 'dim')]
  return active_sections(state)
}

const active_sections = (state) => {
  const rows = [toggle_section(state)]
  if (state.error !== '') rows.push(error_section(state.error))
  if (state.connected.length > 0) rows.push(connected_section(state.connected))
  if (state.paired.length > 0) rows.push(section('Paired', state.paired.map(paired_row)))
  rows.push(scan_section(state.controller))
  return rows
}

const toggle_section = (state) =>
  section('', [
    item({
      kind: 'toggle',
      action: state.controller.powered ? 'power:off' : 'power:on',
      label: 'Bluetooth',
      detail: state.controller.powered ? 'on' : 'off',
      checked: state.controller.powered,
    }),
  ])

const error_section = (error) =>
  section('', [item({ kind: 'label', action: '', label: error, detail: 'last action failed', tone: 'bad' })])

const connected_section = (devices) => {
  const meter = battery_meter(devices[0])
  const rows = meter === null ? devices.map(connected_row) : [meter, ...devices.map(connected_row)]
  return section('Connected', rows)
}

const battery_meter = (device) => {
  if (device.battery === null) return null
  return {
    kind: 'meter',
    label: 'Battery',
    detail: device.name,
    value: device.battery / 100,
    trailing: `${device.battery}%`,
    tone: battery_tone(device.battery),
  }
}

const connected_row = (device) =>
  item({
    action: `device:${device.address}:disconnect`,
    label: device.name,
    detail: detail_of(device),
    icon: glyph_of(device.icon),
    trailing: device.battery === null ? '' : `${device.battery}%`,
    tone: battery_tone(device.battery),
  })

const paired_row = (device) =>
  item({
    action: `device:${device.address}:connect`,
    label: device.name,
    detail: detail_of(device),
    icon: glyph_of(device.icon),
  })

const scan_section = (controller) =>
  section('', [
    item({
      action: 'scan:start',
      label: 'Scan for devices',
      detail: controller.discovering ? 'scanning' : `${SCAN_SECONDS} seconds`,
      icon: '󰗧',
      disabled: controller.discovering,
    }),
  ])

const missing_section = (label, detail, tone) => section('Bluetooth', [item({ kind: 'label', label, detail, tone })])

const detail_of = (device) => (device.icon === '' ? device.address : device.icon)

const glyph_of = (icon) => GLYPHS[icon] ?? FALLBACK_GLYPH

const battery_tone = (battery) => (battery !== null && battery < LOW_BATTERY ? 'warn' : 'text')
