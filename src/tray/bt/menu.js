// menu — adapter toggles on top, then one row per visible device. Idle paired
// devices fold behind a count row; scanning reveals only the strongest six.

import { item, menu, section } from '../provider.js'
import { TYPE_LABELS, battery_tone } from './device.js'

const ICON = '󰂯'
const WIDTH = 320
const SCAN_SECONDS = 30
const DISCOVERED_LIMIT = 6

const element = (text, tone, title, badge = 0) => ({ text, tone, title, level: null, badge })

export const element_of = (state) => {
  if (!state.available) return element('󰂲', 'dim', 'Bluetooth: BlueZ unavailable')
  if (state.adapter === null) return element('󰂲', 'dim', 'Bluetooth: no adapter')
  const alias = state.adapter.alias
  if (!state.adapter.powered) return element('󰂲', 'dim', `Bluetooth off · ${alias}`)
  const count = state.devices.filter((device) => device.connected).length
  if (count === 0) return element('󰂯', 'warn', `Bluetooth on · no devices · ${alias}`)
  return element('󰂱', 'good', `Bluetooth · ${count} connected · ${alias}`, count)
}

const subtitle_of = (state) => {
  if (!state.available) return 'BlueZ unavailable'
  if (state.adapter === null) return 'no adapter'
  return `${state.adapter.alias}${state.adapter.powered ? '' : ' · off'}`
}

const missing_section = (label, detail, tone) => section('Bluetooth', [item({ kind: 'label', label, detail, tone })])

const error_row = (error) => item({ kind: 'label', action: '', label: error, detail: 'last action failed', tone: 'bad' })

const power_row = (adapter) =>
  item({
    kind: 'toggle',
    action: adapter.powered ? 'power:off' : 'power:on',
    label: 'Bluetooth',
    detail: adapter.powered ? 'on' : 'off',
    checked: adapter.powered,
  })

const scan_row = (adapter) =>
  item({
    action: adapter.discovering ? 'scan:stop' : 'scan:start',
    label: adapter.discovering ? 'Stop scanning' : 'Scan',
    detail: adapter.discovering ? 'discovering' : `${SCAN_SECONDS}s`,
    icon: '󰗧',
    tone: adapter.discovering ? 'accent' : 'text',
  })

const discoverable_row = (adapter) =>
  item({
    kind: 'toggle',
    action: adapter.discoverable ? 'discoverable:off' : 'discoverable:on',
    label: 'Discoverable',
    checked: adapter.discoverable,
    tone: 'dim',
  })

const adapter_section = (state) =>
  section('', [
    power_row(state.adapter),
    scan_row(state.adapter),
    ...(state.adapter.discoverable ? [discoverable_row(state.adapter)] : []),
  ])

const short_detail = (state, device) => {
  const progress = state.progress(device.address)
  if (progress !== '') return progress
  const kind = TYPE_LABELS[device.type] ?? device.type
  if (device.connected) return `${kind} · connected`
  if (device.paired) return `${kind} · paired`
  return device.rssi === null ? kind : `${kind} · ${device.rssi} dBm`
}

const primary_action = (device) => {
  if (device.connected) return `device:${device.address}:disconnect`
  return device.paired ? `device:${device.address}:connect` : `device:pair:${device.address}`
}

const device_row = (state, device) => {
  const progress = state.progress(device.address)
  return item({
    action: primary_action(device),
    more: `bt:more:${device.address}`,
    label: device.name,
    detail: short_detail(state, device),
    icon: device.glyph,
    trailing: device.battery === null ? (device.connected ? '•' : '') : `${device.battery}%`,
    tone: progress.startsWith('failed') ? 'bad' : battery_tone(device.battery),
    checked: device.connected,
  })
}

const is_active = (state, device) => device.connected || state.progress(device.address) !== ''

const active_devices = (state) => state.devices.filter((device) => is_active(state, device))

const known_devices = (state) =>
  state.devices.filter((device) => !is_active(state, device) && device.paired)

const discovered_devices = (state) =>
  state.adapter.discovering
    ? state.devices.filter((device) => !is_active(state, device) && !device.paired).slice(0, DISCOVERED_LIMIT)
    : []

const known_row = (count) =>
  item({ action: 'bt:known', label: `Known devices (${count})`, icon: '󰒓', tone: 'dim' })

const empty_row = () => item({ kind: 'label', label: 'No devices', detail: 'scan to discover', tone: 'dim' })

const devices_section = (state) => {
  const known = known_devices(state)
  const rows = [
    ...active_devices(state).map((device) => device_row(state, device)),
    ...discovered_devices(state).map((device) => device_row(state, device)),
    ...(known.length === 0 ? [] : [known_row(known.length)]),
    ...(state.known_open ? known.map((device) => device_row(state, device)) : []),
  ]
  return section('', rows.length === 0 ? [empty_row()] : rows)
}

const action_row = (action, label, icon, tone = 'text') =>
  item({ action, label, icon, tone })

const context_section = (state) => {
  const device = state.devices.find((entry) => entry.address === state.context) ?? null
  if (device === null) return null
  const address = device.address
  return section(device.name, [
    action_row(
      `device:${address}:${device.connected ? 'disconnect' : 'connect'}`,
      device.connected ? 'Disconnect' : 'Connect',
      device.connected ? '󰂲' : '󰂱',
      device.connected ? 'warn' : 'accent',
    ),
    item({ kind: 'toggle', action: `device:${address}:trust`, label: 'Trusted', checked: device.trusted }),
    action_row(`device:${address}:rename`, 'Rename', '󰏫'),
    action_row(`device:${address}:remove`, 'Remove', '󰆴', 'bad'),
    action_row('bt:back', 'Back', '󰁍', 'dim'),
  ])
}

const dialog_item = (dialog) => ({
  kind: dialog.kind === 'secret' ? 'secret' : 'input',
  action: '',
  name: dialog.name,
  label: dialog.label,
  detail: dialog.detail,
  value: dialog.value ?? '',
  icon: '',
  trailing: '',
  tone: 'accent',
  checked: null,
  disabled: false,
})

const action_item = (action, label, tone) => ({
  kind: 'action', action, label, detail: '', icon: '', trailing: '', tone, checked: null, disabled: false,
})

const dialog_actions = (dialog) => {
  if (dialog.submit === false) return [action_item('bt:dialog-close', 'Close', 'dim')]
  const submit = dialog.action ?? 'bt:pair-submit'
  const label = dialog.submit_label ?? (dialog.member === 'RequestConfirmation' ? 'Confirm' : 'Pair')
  return [action_item(submit, label, 'accent'), action_item('nav:back', 'Cancel', 'dim')]
}

const dialog_section = (dialog) => ({
  title: '',
  items: [dialog_item(dialog), ...dialog_actions(dialog)],
})

const with_dialog = (model, dialog) =>
  dialog === null ? model : Object.freeze({
    ...model,
    sections: Object.freeze([dialog_section(dialog), ...model.sections]),
  })

const sections_of = (state) => {
  if (!state.available) {
    return [missing_section('BlueZ unavailable', state.error || 'system D-Bus not reachable', 'warn')]
  }
  if (state.adapter === null) return [missing_section('No Bluetooth adapter', 'org.bluez has no Adapter1', 'dim')]
  return [
    adapter_section(state),
    ...(state.error === '' ? [] : [section('', [error_row(state.error)])]),
    ...(state.adapter.powered ? [devices_section(state)] : []),
    ...(state.adapter.powered && state.context !== '' ? [context_section(state)] : []),
  ].filter((entry) => entry !== null)
}

export const menu_of = (state) => {
  const base = menu({
    title: 'Bluetooth',
    subtitle: subtitle_of(state),
    icon: ICON,
    footer: state.available ? 'BlueZ' : 'D-Bus',
    width: WIDTH,
    sections: sections_of(state),
  })
  return with_dialog(base, state.dialog)
}

export const ICON_GLYPH = ICON
