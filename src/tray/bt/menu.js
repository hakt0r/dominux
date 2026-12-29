import { item, menu, section } from '../provider.js'
import { battery_tone, TYPE_LABELS } from './device.js'
const ICON = '󰂯'
const WIDTH = 320
const SCAN_SECONDS = 30
const DISCOVERED_LIMIT = 6
const element = (text, tone, title, badge = 0) => ({ text, tone, title, level: null, badge })
export const element_of = (state) => {
  if (!state.available) return element('󰂲', 'dim', 'Bluetooth: service unavailable')
  if (state.adapter === null) return element('󰂲', 'dim', 'Bluetooth: no adapter')
  const alias = state.adapter.alias
  if (!state.adapter.powered) return element('󰂲', 'dim', `Bluetooth off · ${alias}`)
  const count = state.devices.filter((device) => device.connected).length
  return count === 0
    ? element('󰂯', 'warn', `Bluetooth on · no devices · ${alias}`)
    : element('󰂱', 'good', `Bluetooth · ${count} connected · ${alias}`, count)
}
const subtitle_of = (state) => {
  if (!state.available) return 'service unavailable'
  if (state.adapter === null) return 'no adapter'
  if (!state.adapter.powered) return `${state.adapter.alias} · off`
  if (state.adapter.discovering) return `${state.adapter.alias} · scanning`
  return state.adapter.alias
}
const missing_section = (label, detail, tone) => section('Bluetooth', [item({ kind: 'label', label, detail, tone })])
const START_HINT = 'run: dominux subsystem start bluetooth'
const unavailable_detail = (state) => {
  if (state.error === '' || state.error === 'Bluetooth service is not running') return START_HINT
  return `${state.error} · ${START_HINT}`
}
const error_row = (error) =>
  item({ kind: 'label', action: '', label: 'Action failed', detail: error, tone: 'bad' })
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
      detail: adapter.powered ? (adapter.discovering ? 'searching for devices' : `${SCAN_SECONDS} s`) : 'off',
      icon: '󰗧',
      tone: adapter.discovering ? 'accent' : 'text',
      disabled: !adapter.powered,
    }),
  ]
  if (adapter.powered) {
    rows.push(item({
      kind: 'toggle',
      action: adapter.discoverable ? 'discoverable:off' : 'discoverable:on',
      label: 'Discoverable',
      detail: adapter.discoverable ? 'visible to nearby devices' : '',
      checked: adapter.discoverable,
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
const empty_devices = (state) =>
  item({
    kind: 'label',
    label: 'No devices',
    detail: state.adapter.discovering ? 'searching for nearby devices' : 'Scan to discover nearby devices',
    tone: 'dim',
  })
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
      : [item({
        action: 'bt:known',
        label: `Known devices (${known.length})`,
        detail: state.known_open ? 'hide paired devices' : 'show paired devices',
        icon: '󰒓',
        tone: 'dim',
      })]),
    ...(state.known_open ? known.map((device) => device_row(state, device)) : []),
  ]
  return section('', rows.length === 0 ? [empty_devices(state)] : rows)
}
const action_row = (action, label, icon, tone = 'text', detail = '') => item({ action, label, icon, tone, detail })
const context_action = (device) =>
  device.connected
    ? ['disconnect', 'Disconnect', '󰂲', 'warn']
    : device.paired
    ? ['connect', 'Connect', '󰂱', 'accent']
    : ['pair', 'Pair', '󰂱', 'accent']
const context_section = (state) => {
  const device = state.devices.find((entry) => entry.address === state.context) ?? null
  if (device === null) return null
  const address = device.address
  const [verb, label, icon, tone] = context_action(device)
  return section(device.name, [
    action_row(`device:${address}:${verb}`, label, icon, tone),
    item({
      kind: 'toggle',
      action: `device:${address}:trust`,
      label: 'Trusted',
      detail: 'reconnect automatically',
      checked: device.trusted,
    }),
    action_row(`device:${address}:rename`, 'Rename', '󰏫'),
    action_row(`device:${address}:remove`, 'Remove', '󰆴', 'bad', 'forget pairing and keys'),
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
const off_section = () =>
  section('', [item({
    kind: 'label',
    label: 'Bluetooth is off',
    detail: 'turn on to scan and connect devices',
    tone: 'dim',
  })])
const sections_of = (state) => {
  if (!state.available) {
    return [missing_section('Bluetooth service unavailable', unavailable_detail(state), 'warn')]
  }
  if (state.adapter === null) {
    return [missing_section('No Bluetooth adapter', 'connect an adapter or check rfkill', 'dim')]
  }
  return [
    adapter_section(state),
    ...(state.error === '' ? [] : [section('', [error_row(state.error)])]),
    ...(state.adapter.powered ? [devices_section(state)] : [off_section()]),
    ...(state.adapter.powered && state.context !== '' ? [context_section(state)] : []),
  ].filter((entry) => entry !== null)
}
export const menu_of = (state) =>
  with_dialog(
    menu({
      title: 'Bluetooth',
      subtitle: subtitle_of(state),
      icon: ICON,
      width: WIDTH,
      sections: sections_of(state),
    }),
    state.dialog,
  )
export const ICON_GLYPH = ICON
