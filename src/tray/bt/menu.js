// menu — the provider's state into one tray menu. Normal rows go through the
// shared provider helpers; the pairing dialog is appended verbatim because the
// kit's `input`/`secret` rows carry `name` and `value`, which the normalizer drops.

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

const error_section = (error) =>
  section('', [item({ kind: 'label', action: '', label: error, detail: 'last action failed', tone: 'bad' })])

const power_toggle = (adapter) =>
  section('', [
    item({
      kind: 'toggle',
      action: adapter.powered ? 'power:off' : 'power:on',
      label: 'Bluetooth',
      detail: adapter.powered ? 'on' : 'off',
      checked: adapter.powered,
    }),
  ])

const discoverable_toggle = (adapter) =>
  item({
    kind: 'toggle',
    action: adapter.discoverable ? 'discoverable:off' : 'discoverable:on',
    label: 'Discoverable',
    detail: adapter.discoverable ? 'on' : 'off',
    checked: adapter.discoverable,
  })

const scan_row = (adapter) =>
  item({
    action: adapter.discovering ? 'scan:stop' : 'scan:start',
    label: adapter.discovering ? 'Stop scanning' : 'Scan for devices',
    detail: adapter.discovering ? 'discovering · stops automatically' : `${SCAN_SECONDS} seconds`,
    icon: '󰗧',
    tone: adapter.discovering ? 'accent' : 'text',
  })

const best_row = (state) =>
  state.best === null
    ? []
    : [item({ action: 'connect:best', label: 'Connect best known', detail: state.best.name, icon: state.best.glyph })]

const connect_all_row = (state) => {
  const offline = state.devices.filter((device) => device.paired && !device.connected)
  if (offline.length === 0) return []
  return [item({ action: 'connect:all', label: 'Connect all known', detail: `${offline.length} devices`, icon: '󰂱' })]
}

const adapter_section = (state) =>
  section('Adapter', [
    discoverable_toggle(state.adapter),
    scan_row(state.adapter),
    ...best_row(state),
    ...connect_all_row(state),
  ])

const main_action = (device) => {
  if (device.connected) return `device:${device.address}:disconnect`
  return device.paired ? `device:${device.address}:connect` : `device:pair:${device.address}`
}

const progress_tone = (progress, device) =>
  progress.startsWith('failed') ? 'bad' : battery_tone(device.battery)

const detail_of = (state, device) => {
  const progress = state.progress(device.address)
  if (progress !== '') return progress
  const kind = TYPE_LABELS[device.type] ?? device.type
  if (device.connected) return `${kind} · connected`
  if (device.paired) return `${kind} · paired`
  return device.rssi === null ? kind : `${kind} · ${device.rssi} dBm`
}

const main_row = (state, device) => {
  const progress = state.progress(device.address)
  return item({
    action: main_action(device),
    label: device.name,
    detail: detail_of(state, device),
    icon: device.glyph,
    trailing: device.battery === null ? '' : `${device.battery}%`,
    tone: progress_tone(progress, device),
  })
}

const trust_row = (device) =>
  item({
    kind: 'toggle',
    action: `device:${device.address}:trust`,
    label: 'Trusted',
    detail: device.name,
    checked: device.trusted,
  })

const rename_row = (device) =>
  item({ action: `device:${device.address}:rename`, label: 'Rename', detail: device.name, icon: '󰏫' })

const remove_row = (device) =>
  item({ action: `device:${device.address}:remove`, label: 'Remove', detail: device.name, tone: 'bad', icon: '󰆴' })

const device_rows = (state, device) => [
  main_row(state, device),
  trust_row(device),
  ...(device.paired ? [rename_row(device)] : []),
  remove_row(device),
]

const battery_meter = (device) =>
  item({
    kind: 'meter',
    label: 'Battery',
    detail: device.name,
    value: device.battery / 100,
    trailing: `${device.battery}%`,
    tone: battery_tone(device.battery),
  })

const devices_section = (state) => {
  if (state.devices.length === 0) return null
  const metered = state.devices.find((device) => device.connected && device.battery !== null)
  const rows = state.devices.flatMap((device) => device_rows(state, device))
  return section('Devices', metered === undefined ? rows : [battery_meter(metered), ...rows])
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

const sections_of = (state) => {
  if (!state.available) {
    return [missing_section('BlueZ unavailable', state.error || 'system D-Bus not reachable', 'warn')]
  }
  if (state.adapter === null) return [missing_section('No Bluetooth adapter', 'org.bluez has no Adapter1', 'dim')]
  const devices = devices_section(state)
  return [
    power_toggle(state.adapter),
    ...(state.error === '' ? [] : [error_section(state.error)]),
    ...(devices === null ? [] : [devices]),
    adapter_section(state),
  ]
}

export const ICON_GLYPH = ICON
