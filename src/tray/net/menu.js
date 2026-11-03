import { normalize_item } from '../provider.js'
import { key_mgmt_label } from './security.js'
import {
  access_point_detail,
  access_point_of_active,
  active_connection,
  active_connection_for_device,
  describe,
  device_of_active,
  is_wifi,
  join,
  profile_detail,
  signal_glyph,
  signal_tone,
  visible_access_points,
  wifi_devices,
  wired_devices,
} from './status.js'
import { ACTIVATED } from './types.js'

const ICON = '󰖩'
const TITLE = 'Network'
const FOOTER = 'NetworkManager'
const WIDTH = 340
const DIALOG_KINDS = new Set(['input', 'secret', 'select'])
const the_text = (value) => String(value ?? '').trim()

const option = (entry) => Object.freeze({ value: the_text(entry?.value), label: the_text(entry?.label) })

const dialog_item = (raw) =>
  Object.freeze({
    kind: raw.kind,
    action: '',
    label: the_text(raw.label),
    detail: the_text(raw.detail),
    icon: '',
    trailing: '',
    tone: 'text',
    checked: raw.checked === true ? true : null,
    value: raw.value ?? '',
    disabled: raw.disabled === true,
    name: the_text(raw.name),
    options: Object.freeze((Array.isArray(raw.options) ? raw.options : []).map(option)),
    placeholder: the_text(raw.placeholder),
  })

const item = (raw) => (DIALOG_KINDS.has(raw.kind) ? dialog_item(raw) : normalize_item(raw))
const section = (title, items = []) => Object.freeze({ title: the_text(title), items: Object.freeze(items) })

const menu = (raw) =>
  Object.freeze({
    title: the_text(raw.title),
    subtitle: the_text(raw.subtitle),
    icon: the_text(raw.icon),
    footer: the_text(raw.footer),
    width: Math.max(220, Math.min(420, Number(raw.width) || 320)),
    sections: Object.freeze(raw.sections.filter((entry) => entry !== null)),
  })

export const build_menu = ({ state, pending = null, selected = null, action_error = null, expanded = null }) => {
  const failure = error_section(action_error)
  if (pending !== null) return dialog_menu(state, pending, failure)
  const detail = selected === null ? null : profile_section(selected)
  return menu({
    title: TITLE,
    subtitle: describe(state),
    icon: ICON,
    footer: FOOTER,
    width: WIDTH,
    sections: [failure, detail, ...sections_of(state, expanded)],
  })
}

const dialog_menu = (state, pending, failure) =>
  menu({
    title: TITLE,
    subtitle: `Connect to ${pending.ssid}`,
    icon: ICON,
    footer: FOOTER,
    width: WIDTH,
    sections: [failure, dialog_section(pending), ...(state.available ? [] : [offline_section(state)])],
  })

const sections_of = (state, expanded) => {
  if (!state.available) return [offline_section(state)]
  return [connected_section(state), wifi_section(state, expanded), saved_section(state, expanded), wired_section(state)]
}

const error_section = (error) =>
  error === null || error === '' ? null : section('', [item({ kind: 'label', label: error, tone: 'bad' })])

const offline_section = (state) =>
  section('NetworkManager', [
    item({ kind: 'label', label: 'NetworkManager is not running', detail: state.error, tone: 'bad' }),
  ])

const connected_section = (state) => {
  const connection = active_connection(state)
  if (connection === null) return null
  const device = device_of_active(state, connection)
  const ap = access_point_of_active(state, device)
  const security = ap?.security ?? (is_wifi(device) ? '' : 'wired')
  return section('Connected', [
    item({
      kind: 'label',
      label: ap?.ssid || connection.id || device?.interface || 'Connected',
      detail: join(device?.interface, security, connection.state_name),
      icon: is_wifi(device) ? '󰖩' : '󰈀',
      trailing: connection.ip || device?.ip || '',
      tone: 'good',
    }),
  ])
}

const wifi_section = (state, expanded) => {
  const profiles = state.profiles.filter((profile) => profile.is_wifi)
  if (wifi_devices(state).length === 0 && profiles.length === 0) return null
  const connection = active_connection(state)
  const device = device_of_active(state, connection)
  const ap = access_point_of_active(state, device)
  const available = visible_access_points(state).length
  if (expanded !== 'networks') {
    return section('Wi-Fi', [
      wifi_toggle(state),
      item({
        action: 'net:expand:networks',
        label: 'Networks',
        detail: `${available} available`,
        icon: signal_glyph(ap === null ? 0 : ap.strength),
        trailing: ap === null ? '' : `${ap.strength}%`,
      }),
    ])
  }
  return section('Wi-Fi', [
    wifi_toggle(state),
    ...access_point_rows(state),
    rescan_row(state),
    ...signal_rows(device, ap),
    ...disconnect_rows(device),
    hide_row('Hide networks'),
  ])
}

const hide_row = (label) => item({ action: 'nav:back', label, icon: '󰁍', tone: 'dim' })

const wifi_toggle = (state) =>
  item({
    kind: 'toggle',
    action: state.wireless_enabled ? 'wifi:off' : 'wifi:on',
    label: 'Wi-Fi',
    detail: state.wireless_enabled ? 'on' : 'off',
    icon: state.wireless_enabled ? '󰖩' : '󰖪',
    checked: state.wireless_enabled,
  })

const rescan_row = (state) =>
  item({ action: 'wifi:rescan', label: 'Rescan networks', icon: '󰑐', disabled: !state.wireless_enabled })

const access_point_rows = (state) => {
  const known = new Set(state.profiles.filter((profile) => profile.is_wifi).map((profile) => profile.ssid))
  return visible_access_points(state)
    .sort(compare_access_points(known))
    .map((ap) =>
      item({
        kind: 'radio',
        action: `wifi:connect:${ap.ssid}`,
        label: ap.ssid,
        detail: access_point_detail(ap),
        icon: signal_glyph(ap.strength),
        trailing: `${ap.strength}%`,
        tone: signal_tone(ap.strength),
        checked: ap.active,
      }),
    )
}

const compare_access_points = (known) => (left, right) =>
  rank(left, known) - rank(right, known) || right.strength - left.strength || left.ssid.localeCompare(right.ssid)

const rank = (ap, known) => (ap.active ? 0 : known.has(ap.ssid) ? 1 : 2)

const signal_rows = (device, ap) =>
  !is_wifi(device) || ap === null
    ? []
    : [
        item({
          kind: 'meter',
          label: 'Signal',
          detail: ap.ssid,
          value: ap.strength / 100,
          trailing: `${ap.strength}%`,
          tone: signal_tone(ap.strength),
        }),
      ]

const disconnect_rows = (device) =>
  !is_wifi(device)
    ? []
    : [item({ action: 'wifi:disconnect', label: 'Disconnect', detail: device.interface, icon: '󰖪', tone: 'warn' })]

const saved_section = (state, expanded) => {
  const profiles = state.profiles.filter((profile) => profile.is_wifi)
  if (profiles.length === 0) return null
  if (expanded !== 'saved') {
    return section('', [
      item({ action: 'net:expand:saved', label: 'Saved networks', detail: `${profiles.length}`, icon: '󰒓' }),
    ])
  }
  return section('Saved networks', [...profiles.map(profile_row), hide_row('Hide saved')])
}

const profile_row = (profile) =>
  item({
    action: `wifi:profile:${profile.uuid}`,
    label: profile.name || profile.ssid || profile.uuid,
    detail: profile_detail(profile),
    icon: '󰒓',
    trailing: profile.ssid === profile.name ? '' : profile.ssid,
  })

const profile_section = (profile) =>
  section('Saved network', [
    item({ kind: 'label', label: profile.name || profile.ssid || profile.uuid, detail: profile.uuid, icon: '󰒓' }),
    item({ kind: 'label', label: 'Security', trailing: key_mgmt_label(profile.key_mgmt) }),
    item({
      kind: 'toggle',
      action: `wifi:autoconnect:${profile.uuid}:${profile.autoconnect ? 'off' : 'on'}`,
      label: 'Auto-connect',
      checked: profile.autoconnect,
    }),
    item({ action: `wifi:forget:${profile.uuid}`, label: 'Forget network', icon: '󰆴', tone: 'bad' }),
    item({ action: 'nav:back', label: 'Back', icon: '󰁍' }),
  ])

const wired_section = (state) => {
  const devices = wired_devices(state)
  if (devices.length === 0) return null
  return section(
    'Wired',
    devices.map((device) => wired_row(state, device)),
  )
}

const wired_row = (state, device) => {
  const connection = active_connection_for_device(state, device)
  const connected = connection !== null && connection.state === ACTIVATED
  return item({
    action: connected ? 'wired:disconnect' : 'wired:connect',
    label: connection?.id || device.interface,
    detail: join('ethernet', device.state_name, device.carrier ? 'carrier' : 'no carrier'),
    icon: '󰈀',
    trailing: connection?.ip || device.ip || '',
    tone: connected ? 'good' : 'dim',
  })
}

const dialog_section = (pending) =>
  section(`Connect to ${pending.ssid}`, [
    item({ kind: 'label', label: pending.ssid, detail: join(pending.security, pending.band), icon: '󰖩' }),
    item({ kind: 'secret', name: 'psk', label: 'Password', detail: join(pending.security, pending.ssid), value: '' }),
    item({
      kind: 'select',
      name: 'save',
      label: 'Remember',
      value: 'no',
      options: [
        { value: 'no', label: 'This session only' },
        { value: 'yes', label: 'Save network' },
      ],
    }),
    item({ kind: 'action', action: 'wifi:connect', label: 'Connect', icon: '󰖩', tone: 'accent' }),
    item({ kind: 'action', action: 'nav:back', label: 'Back', icon: '󰁍' }),
  ])
