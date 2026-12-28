import { item, menu, section } from '../provider.js'
import { battery_tone, TYPE_LABELS } from './device.js'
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
  return count === 0
    ? element('󰂯', 'warn', `Bluetooth on · no devices · ${alias}`)
    : element('󰂱', 'good', `Bluetooth · ${count} connected · ${alias}`, count)
}
const subtitle_of = (state) => {
  if (!state.available) return 'BlueZ unavailable'
  if (state.adapter === null) return 'no adapter'
  return `${state.adapter.alias}${state.adapter.powered ? '' : ' · off'}`
}
const missing_section = (label, detail, tone) => section('Bluetooth', [item({ kind: 'label', label, detail, tone })])
const error_row = (error) =>
  item({ kind: 'label', action: '', label: error, detail: 'last action failed', tone: 'bad' })
const adapter_section = (state) => {
  const adapter = state.adapter
  const rows = [
    item({
      kind: 'toggle',
      action: adapter.powered ? 'power:off' : 'power:on',
      label: 'Bluetooth',
      detail: adapter.powered ? 'on' : 'off',
      checked: adapter.powered,
    }),
    item({
      action: adapter.discovering ? 'scan:stop' : 'scan:start',
      label: adapter.discovering ? 'Stop scanning' : 'Scan',
      detail: adapter.discovering ? 'discovering' : `${SCAN_SECONDS}s`,
      icon: '󰗧',
      tone: adapter.discovering ? 'accent' : 'text',
    }),
  ]
  if (adapter.discoverable) {
    rows.push(item({
      kind: 'toggle',
      action: 'discoverable:off',
      label: 'Discoverable',
      checked: true,
      tone: 'dim',
    }))
  }
  return section('', rows)
}
const short_detail = (state, device) => {
  const progress = state.progress(device.address)
  if (progress !== '') return progress
  const kind = TYPE_LABELS[device.type] ?? device.type
  if (device.connected) return `${kind} · connected`
  if (device.paired) return `${kind} · paired`
  return device.rssi === null ? kind : `${kind} · ${device.rssi} dBm`
}
const primary_action = (device) =>
  device.connected
    ? `device:${device.address}:disconnect`
    : device.paired
    ? `device:${device.address}:connect`
    : `device:pair:${device.address}`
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
const devices_section = (state) => {
  const active = state.devices.filter((device) => is_active(state, device))
  const known = state.devices.filter((device) => !is_active(state, device) && device.paired)
  const discovered = state.adapter.discovering
    ? state.devices.filter((device) => !is_active(state, device) && !device.paired).slice(0, DISCOVERED_LIMIT)
    : []
  const rows = [
    ...active.map((device) => device_row(state, device)),
    ...discovered.map((device) => device_row(state, device)),
    ...(known.length === 0
      ? []
      : [item({ action: 'bt:known', label: `Known devices (${known.length})`, icon: '󰒓', tone: 'dim' })]),
    ...(state.known_open ? known.map((device) => device_row(state, device)) : []),
  ]
  return section(
    '',
    rows.length === 0 ? [item({ kind: 'label', label: 'No devices', detail: 'scan to discover', tone: 'dim' })] : rows,
  )
}
const action_row = (action, label, icon, tone = 'text') => item({ action, label, icon, tone })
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
  kind: 'action',
  action,
  label,
  detail: '',
  icon: '',
  trailing: '',
  tone,
  checked: null,
  disabled: false,
})
const dialog_actions = (dialog) => {
  if (dialog.submit === false) return [action_item('bt:dialog-close', 'Close', 'dim')]
  const label = dialog.submit_label ?? (dialog.member === 'RequestConfirmation' ? 'Confirm' : 'Pair')
  return [action_item(dialog.action ?? 'bt:pair-submit', label, 'accent'), action_item('nav:back', 'Cancel', 'dim')]
}
const with_dialog = (model, dialog) =>
  dialog === null ? model : Object.freeze({
    ...model,
    sections: Object.freeze([
      { title: '', items: [dialog_item(dialog), ...dialog_actions(dialog)] },
      ...model.sections,
    ]),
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
export const menu_of = (state) =>
  with_dialog(
    menu({
      title: 'Bluetooth',
      subtitle: subtitle_of(state),
      icon: ICON,
      footer: state.available ? 'BlueZ' : 'D-Bus',
      width: WIDTH,
      sections: sections_of(state),
    }),
    state.dialog,
  )
export const ICON_GLYPH = ICON
