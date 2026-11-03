// menu — one row per device, with that device's actions inline only while it is
// expanded. The collapsed list is the answer to "what can I connect to", not a
// management console.

import { item, menu, section } from '../provider.js'
import { TYPE_LABELS, battery_tone } from './device.js'

const ICON = '󰂯'
const WIDTH = 320
const SCAN_SECONDS = 30

const element = (text, tone, title) => ({ text, tone, title })

export const element_of = (state) => {
  if (!state.available) return element('󰂲', 'dim', 'Bluetooth: BlueZ unavailable')
  if (state.adapter === null) return element('󰂲', 'dim', 'Bluetooth: no adapter')
  const alias = state.adapter.alias
  if (!state.adapter.powered) return element('󰂲', 'dim', `Bluetooth off · ${alias}`)
  const count = state.devices.filter((device) => device.connected).length
  if (count === 0) return element('󰂯', 'warn', `Bluetooth on · no devices · ${alias}`)
  return element(`󰂱 ${count}`, 'good', `Bluetooth · ${count} connected · ${alias}`)
}

const subtitle_of = (state) => {
  if (!state.available) return 'BlueZ unavailable'
  if (state.adapter === null) return 'no adapter'
  const power = state.adapter.powered ? '' : ' · off'
  return `${state.adapter.alias} · ${state.adapter.address}${power}`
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

const short_detail = (state, device) => {
  const progress = state.progress(device.address)
  if (progress !== '') return progress
  const kind = TYPE_LABELS[device.type] ?? device.type
  if (device.connected) return `${kind} · connected`
  if (device.paired) return `${kind} · paired`
  return device.rssi === null ? kind : `${kind} · ${device.rssi} dBm`
}

const primary_action = (device) => {
  if (device.connected) return `bt:more:${device.address}`
  return device.paired ? `device:${device.address}:connect` : `device:pair:${device.address}`
}

const device_row = (state, device) => {
  const progress = state.progress(device.address)
  return item({
    action: primary_action(device),
    label: device.name,
    detail: short_detail(state, device),
    icon: device.glyph,
    trailing: device.battery === null ? (device.connected ? '•' : '') : `${device.battery}%`,
    tone: progress.startsWith('failed') ? 'bad' : battery_tone(device.battery),
    checked: device.connected,
  })
}

const action_row = (action, label, icon, tone = 'text') =>
  item({ action, label, icon, tone })

const expanded_rows = (device, connected) => [
  item({ kind: 'toggle', action: `device:${device.address}:trust`, label: 'Trusted', checked: device.trusted }),
  ...(device.paired ? [action_row(`device:${device.address}:rename`, 'Rename', '󰏫')] : []),
  action_row(
    `device:${device.address}:${connected ? 'disconnect' : 'connect'}`,
    connected ? 'Disconnect' : 'Connect',
    '󰂲',
  ),
  action_row(`device:${device.address}:remove`, 'Remove', '󰆴', 'bad'),
  action_row('bt:collapse', 'Back', '󰁍', 'dim'),
]

const device_rows = (state, device) => {
  const row = device_row(state, device)
  if (state.expanded !== device.address) return [row]
  return [row, ...expanded_rows(device, device.connected)]
}

const devices_section = (state) => {
  if (state.devices.length === 0) {
    return section('', [item({ kind: 'label', label: 'No devices', detail: 'scan to discover', tone: 'dim' })])
  }
  return section('Devices', state.devices.flatMap((device) => device_rows(state, device)))
}

const adapter_section = (state) =>
  section('', [
    power_row(state.adapter),
    scan_row(state.adapter),
    ...(state.adapter.discoverable ? [discoverable_row(state.adapter)] : []),
  ])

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
    ...(state.error === '' ? [] : [section('', [error_row(state.error)])]),
    ...(state.adapter.powered ? [devices_section(state)] : []),
    adapter_section(state),
  ]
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
