import { item, menu, section } from '../provider.js'
import { TYPE_LABELS } from './device.js'
const ICON = '󰂯'
const TITLE = 'Bluetooth'
const WIDTH = 320
const MAX_WIDTH = 420
const DISCOVERED_LIMIT = 6
const LABEL_PX = 7.8
const DETAIL_PX = 6.6
const ROW_PX = 92
const ACTION_PX = 26
const TRAILING_PX = 16
const SECTION_PX = 36
const HEADER_PX = 92
const units = (value) => [...String(value ?? '')].length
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
const trailing_px = (entry) => entry.trailing === '' ? 0 : units(entry.trailing) * DETAIL_PX + TRAILING_PX
const extra_px = (entry) => (entry.more === '' ? 0 : ACTION_PX) + trailing_px(entry)
const item_px = (entry) =>
  Math.max(
    units(entry.label) * LABEL_PX + ROW_PX + extra_px(entry),
    units(entry.detail) * DETAIL_PX + ROW_PX + extra_px(entry),
  )
const section_px = (entry) =>
  Math.max(
    entry.title === '' ? 0 : units(entry.title) * LABEL_PX + SECTION_PX,
    ...entry.items.map(item_px),
  )
const fitted_width = (sections, title, subtitle) => {
  const header = Math.max(
    units(title) * 8.4 + HEADER_PX,
    units(subtitle) * DETAIL_PX + HEADER_PX,
  )
  const widest = Math.max(header, ...sections.map(section_px))
  return Math.max(WIDTH, Math.min(MAX_WIDTH, Math.ceil(widest)))
}
const missing_section = (label, detail, tone) => section('Bluetooth', [item({ kind: 'label', label, detail, tone })])
const START_HINT = 'run: dominux subsystem start bluetooth'
const unavailable_detail = (state) => {
  if (state.error === '' || state.error === 'Bluetooth service is not running') return START_HINT
  return `${state.error} · ${START_HINT}`
}
const error_row = (error) =>
  item({ kind: 'label', action: '', label: 'Action failed', detail: error, tone: 'bad', icon: '󰅙' })
const bluetooth_toggle = (adapter) =>
  item({
    kind: 'toggle',
    action: adapter.powered ? 'power:off' : 'power:on',
    label: 'Bluetooth',
    detail: adapter.powered ? 'enabled' : 'disabled',
    icon: adapter.powered ? '󰂯' : '󰂲',
    checked: adapter.powered,
    tone: adapter.powered ? 'accent' : 'dim',
  })
const scan_action = (adapter) =>
  item({
    action: adapter.discovering ? 'scan:stop' : 'scan:start',
    label: adapter.discovering ? 'Stop scan' : 'Scan',
    detail: adapter.discovering ? 'searching for devices' : 'find nearby devices',
    icon: '󰗧',
    tone: adapter.discovering ? 'accent' : 'text',
    disabled: !adapter.powered,
  })
const discoverable_toggle = (adapter) =>
  item({
    kind: 'toggle',
    action: adapter.discoverable ? 'discoverable:off' : 'discoverable:on',
    label: 'Discoverable',
    detail: adapter.discoverable ? 'visible to nearby devices' : 'hidden',
    icon: '󰈈',
    checked: adapter.discoverable,
    tone: adapter.discoverable ? 'accent' : 'text',
  })
const adapter_section = (state) => {
  const adapter = state.adapter
  const rows = [bluetooth_toggle(adapter), scan_action(adapter)]
  if (adapter.powered) rows.push(discoverable_toggle(adapter))
  return section('', rows)
}
const kind_of = (device) => TYPE_LABELS[device.type] ?? device.type
const short_detail = (state, device) => {
  const progress = state.progress(device.address)
  if (progress !== '') return progress
  const kind = kind_of(device)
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
const device_tone = (device, progress) => {
  if (progress.startsWith('failed')) return 'bad'
  if (device.battery !== null && device.battery < 20) return 'warn'
  if (device.connected) return 'good'
  if (progress !== '') return 'accent'
  return device.paired ? 'text' : 'dim'
}
const device_row = (state, device) => {
  const progress = state.progress(device.address)
  const detail = short_detail(state, device)
  return item({
    action: primary_action(device),
    more: `bt:more:${device.address}`,
    label: device.name,
    detail,
    icon: device.glyph,
    trailing: device.battery === null ? '' : `${device.battery}%`,
    tone: device_tone(device, progress),
    checked: device.connected,
    accessible: `${device.name}, ${detail}`,
  })
}
const is_active = (state, device) => device.connected || state.progress(device.address) !== ''
const empty_row = (state) =>
  item({
    kind: 'label',
    label: 'No devices',
    detail: state.adapter.discovering ? 'searching for nearby devices' : 'Scan to discover nearby devices',
    icon: '󰂲',
    tone: 'dim',
  })
const known_row = (state, known) =>
  item({
    action: 'bt:known',
    label: `Paired devices (${known.length})`,
    detail: state.known_open ? 'hide' : 'show',
    icon: '󰒓',
    tone: 'dim',
  })
const group_section = (state, title, devices) =>
  devices.length === 0 ? [] : [section(title, devices.map((device) => device_row(state, device)))]
const device_sections = (state) => {
  const active = state.devices.filter((device) => is_active(state, device))
  const known = state.devices.filter((device) => !is_active(state, device) && device.paired)
  const discovered = state.adapter.discovering
    ? state.devices.filter((device) => !is_active(state, device) && !device.paired).slice(0, DISCOVERED_LIMIT)
    : []
  const groups = [
    ...group_section(state, 'Devices', active),
    ...group_section(state, 'Nearby devices', discovered),
  ]
  if (known.length > 0) {
    groups.push(section('', [
      known_row(state, known),
      ...(state.known_open ? known.map((device) => device_row(state, device)) : []),
    ]))
  }
  return groups.length === 0 ? [section('', [empty_row(state)])] : groups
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
      icon: '󰌾',
      checked: device.trusted,
    }),
    action_row(`device:${address}:rename`, 'Rename', '󰏫'),
    action_row(`device:${address}:remove`, 'Remove', '󰆴', 'bad', 'forget pairing and keys'),
    action_row('bt:back', 'Back', '󰁍', 'dim'),
  ])
}
const dialog_item = (dialog) =>
  item({
    kind: dialog.kind === 'secret' ? 'secret' : 'input',
    action: '',
    name: dialog.name,
    label: dialog.label,
    detail: dialog.detail,
    value: dialog.value ?? '',
    tone: 'accent',
  })
const action_item = (action, label, tone, icon = '') => item({ kind: 'action', action, label, tone, icon })
const dialog_actions = (dialog) => {
  if (dialog.submit === false) return [action_item('bt:dialog-close', 'Close', 'dim', '󰅖')]
  const label = dialog.submit_label ?? (dialog.member === 'RequestConfirmation' ? 'Confirm' : 'Pair')
  return [
    action_item(dialog.action ?? 'bt:pair-submit', label, 'accent', '󰂱'),
    action_item('nav:back', 'Cancel', 'dim', '󰁍'),
  ]
}
const dialog_sections = (state) =>
  state.dialog === null ? [] : [section('', [dialog_item(state.dialog), ...dialog_actions(state.dialog)])]
const off_section = () =>
  section('', [item({
    kind: 'label',
    label: 'Bluetooth is off',
    detail: 'Turn on Bluetooth to connect devices',
    icon: '󰂲',
    tone: 'dim',
  })])
const sections_of = (state) => {
  if (!state.available) {
    return [missing_section('Bluetooth service unavailable', unavailable_detail(state), 'warn')]
  }
  if (state.adapter === null) {
    return [missing_section('No Bluetooth adapter', 'connect an adapter or check rfkill', 'dim')]
  }
  const context = state.adapter.powered && state.context !== '' ? context_section(state) : null
  return [
    adapter_section(state),
    ...(state.error === '' ? [] : [section('', [error_row(state.error)])]),
    ...(context === null ? [] : [context]),
    ...(state.adapter.powered ? device_sections(state) : [off_section()]),
  ]
}
export const menu_of = (state) => {
  const sections = [...dialog_sections(state), ...sections_of(state)].filter((entry) => entry !== null)
  const subtitle = subtitle_of(state)
  return menu({
    title: TITLE,
    subtitle,
    icon: ICON,
    width: fitted_width(sections, TITLE, subtitle),
    sections,
  })
}
export const ICON_GLYPH = ICON
