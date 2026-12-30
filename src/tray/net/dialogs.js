import { key_mgmt_label } from './security.js'
import {
  access_point_detail,
  access_point_of_active,
  active_connection,
  active_connection_for_device,
  device_of_active,
  is_wifi,
  join,
  profile_by_uuid,
  profile_detail,
  signal_glyph,
  signal_tone,
  visible_access_points,
} from './status.js'
import { fitted_width, hide_row, ICON, item, menu, section, TITLE } from './model.js'
const IPV4_OPTIONS = [['auto', 'Automatic'], ['manual', 'Manual'], ['disabled', 'Disabled']]
const IPV6_OPTIONS = [['auto', 'Automatic'], ['manual', 'Manual'], ['disabled', 'Disabled'], ['ignore', 'Ignore']]
const AUTOCONNECT_OPTIONS = [['yes', 'Yes'], ['no', 'No']]
const ADDRESS_PLACEHOLDER = Object.freeze({ ipv4: '192.168.0.10/24', ipv6: '2a02::10/64' })
const dialog = (subtitle, sections) => {
  const live = sections.filter((entry) => entry !== null)
  return menu({
    title: TITLE,
    subtitle,
    icon: ICON,
    width: fitted_width(live, { title: TITLE, subtitle }),
    sections: live,
  })
}
const select_options = (options, current) =>
  options.map(([value, label]) => ({ value, label, checked: value === current }))
const field_item = (kind, name, label, value, options = [], placeholder = '') =>
  item({ kind, name, label, value, options: select_options(options, value), placeholder })
const back_row = (label) => item({ kind: 'action', action: 'nav:back', label, icon: '󰁍', tone: 'dim' })
export const connect_menu = (state, pending, failure, offline) =>
  dialog(`Connect to ${pending.ssid}`, [failure, connect_section(pending), offline])
export const connect_section = (pending) =>
  section('Network', [
    item({
      kind: 'label',
      label: pending.ssid,
      detail: join(pending.security, pending.band),
      icon: '󰖩',
      tone: 'text',
    }),
    item({
      kind: 'secret',
      name: 'psk',
      label: 'Password',
      detail: join(pending.security, pending.band),
      value: '',
    }),
    item({
      kind: 'select',
      name: 'save',
      label: 'Remember',
      value: 'no',
      options: [{ value: 'no', label: 'This session only', checked: true }, { value: 'yes', label: 'Save network' }],
    }),
    item({ kind: 'action', action: 'wifi:connect', label: 'Connect', icon: '󰖩', tone: 'accent' }),
    back_row('Back'),
  ])
const manual_fields = (family, method, current) =>
  method !== 'manual' ? [] : [
    field_item('input', `${family}_address`, 'Address (CIDR)', current.address, [], ADDRESS_PLACEHOLDER[family]),
    field_item('input', `${family}_gateway`, 'Gateway', current.gateway),
    field_item('input', `${family}_dns`, 'DNS', current.dns),
  ]
const edit_section = (profile, draft) => {
  const ipv4_method = draft?.ipv4_method ?? profile.ipv4.method
  const ipv6_method = draft?.ipv6_method ?? profile.ipv6.method
  return section('Connection', [
    field_item('input', 'name', 'Name', profile.name),
    field_item('select', 'autoconnect', 'Auto-connect', profile.autoconnect ? 'yes' : 'no', AUTOCONNECT_OPTIONS),
    field_item('select', 'ipv4_method', 'IPv4 method', ipv4_method, IPV4_OPTIONS),
    ...manual_fields('ipv4', ipv4_method, profile.ipv4),
    field_item('select', 'ipv6_method', 'IPv6 method', ipv6_method, IPV6_OPTIONS),
    ...manual_fields('ipv6', ipv6_method, profile.ipv6),
    item({ kind: 'action', action: `wifi:save:${profile.uuid}`, label: 'Save', icon: '󰆓', tone: 'accent' }),
    item({ kind: 'action', action: 'nav:back', label: 'Cancel', icon: '󰁍', tone: 'dim' }),
  ])
}
export const edit_menu = (state, edit, failure) => {
  const profile = profile_by_uuid(state, edit.uuid)
  const body = profile === null
    ? section('Connection', [
      item({ kind: 'label', label: 'Profile not found', detail: 'connection no longer exists', tone: 'bad' }),
      hide_row('Back'),
    ])
    : edit_section(profile, edit.draft)
  return dialog('Edit connection', [failure, body])
}
const active_link = (state, ssid, profile) => {
  const connection = active_connection(state)
  const device = device_of_active(state, connection)
  const ap = access_point_of_active(state, device)
  const direct = ap?.ssid === ssid || (profile !== null && connection !== null && connection.uuid === profile.uuid)
  if (direct) return { connection, device }
  const wifi = state.devices.find((entry) => is_wifi(entry) && access_point_of_active(state, entry)?.ssid === ssid)
  if (wifi === undefined) return null
  return { connection: active_connection_for_device(state, wifi), device: wifi }
}
const header_row = (ap, profile, ssid) => {
  if (ap === null) {
    return item({
      kind: 'label',
      label: profile.name || profile.ssid || ssid,
      detail: key_mgmt_label(profile.key_mgmt),
      icon: '󰖩',
      tone: 'text',
    })
  }
  return item({
    kind: 'label',
    label: ap.ssid,
    detail: access_point_detail(ap),
    icon: signal_glyph(ap.strength),
    trailing: `${ap.strength}%`,
    tone: signal_tone(ap.strength),
  })
}
const status_row = (connected) =>
  item({
    kind: 'label',
    label: 'Status',
    trailing: connected ? 'Connected' : 'Not connected',
    tone: connected ? 'good' : 'dim',
  })
const address_rows = (link) => {
  if (link === null) return []
  const address = link.connection?.ip || link.device?.ip || ''
  return [
    ...(address === '' ? [] : [item({ kind: 'label', label: 'IP address', detail: address })]),
    ...(link.device?.interface ? [item({ kind: 'label', label: 'Interface', trailing: link.device.interface })] : []),
  ]
}
const wireless_rows = (ap, profile) => {
  const security = ap?.security || (profile === null ? '' : key_mgmt_label(profile.key_mgmt))
  return [
    ...(security === '' ? [] : [item({
      kind: 'label',
      label: 'Security',
      trailing: security,
      tone: security === 'open' ? 'warn' : 'text',
    })]),
    ...(ap?.band ? [item({ kind: 'label', label: 'Band', trailing: ap.band })] : []),
    ...(ap === null ? [] : [item({
      kind: 'meter',
      label: 'Signal',
      value: ap.strength / 100,
      trailing: `${ap.strength}%`,
      tone: signal_tone(ap.strength),
    })]),
  ]
}
const saved_rows = (profile) => profile === null ? [] : [
  item({
    action: `wifi:profile:${profile.uuid}`,
    label: 'Saved profile',
    detail: profile_detail(profile),
    icon: '󰒓',
  }),
  item({ action: `wifi:edit:${profile.uuid}`, label: 'Edit connection…', icon: '󰏫' }),
]
const details_sections = (state, ssid) => {
  const ap = visible_access_points(state).find((entry) => entry.ssid === ssid) ?? null
  const profile = state.profiles.find((entry) => entry.is_wifi && entry.ssid === ssid) ?? null
  if (ap === null && profile === null) {
    return [
      section('', [
        item({ kind: 'label', label: 'Network not found', detail: ssid, icon: '󰅙', tone: 'bad' }),
        hide_row('Back'),
      ]),
    ]
  }
  const link = active_link(state, ssid, profile)
  const connected = link !== null || ap?.active === true
  const wireless = wireless_rows(ap, profile)
  return [
    section('', [header_row(ap, profile, ssid)]),
    section('Connection', [status_row(connected), ...address_rows(link)]),
    ...(wireless.length === 0 ? [] : [section('Wireless', wireless)]),
    ...(profile === null ? [] : [section('Saved', saved_rows(profile))]),
    section('', [hide_row('Back')]),
  ]
}
export const details_menu = (state, details, failure) =>
  dialog('Details', [failure, ...details_sections(state, details)])
