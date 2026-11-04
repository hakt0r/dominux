import {
  access_point_detail,
  join,
  profile_by_uuid,
  profile_detail,
  signal_glyph,
  signal_tone,
  visible_access_points,
} from './status.js'
import { FOOTER, ICON, TITLE, WIDTH, hide_row, item, menu, section } from './model.js'

const IPV4_OPTIONS = [['auto', 'Automatic'], ['manual', 'Manual'], ['disabled', 'Disabled']]
const IPV6_OPTIONS = [['auto', 'Automatic'], ['manual', 'Manual'], ['disabled', 'Disabled'], ['ignore', 'Ignore']]
const AUTOCONNECT_OPTIONS = [['yes', 'Yes'], ['no', 'No']]
const ADDRESS_PLACEHOLDER = Object.freeze({ ipv4: '192.168.0.10/24', ipv6: '2a02::10/64' })

const dialog = (subtitle, sections) =>
  menu({ title: TITLE, subtitle, icon: ICON, footer: FOOTER, width: WIDTH, sections })

export const connect_menu = (state, pending, failure, offline) =>
  dialog(`Connect to ${pending.ssid}`, [failure, connect_section(pending), offline])

export const connect_section = (pending) =>
  section(`Connect to ${pending.ssid}`, [
    item({ kind: 'label', label: pending.ssid, detail: join(pending.security, pending.band), icon: '󰖩' }),
    item({ kind: 'secret', name: 'psk', label: 'Password', detail: join(pending.security, pending.ssid), value: '' }),
    item({
      kind: 'select',
      name: 'save',
      label: 'Remember',
      value: 'no',
      options: [
        { value: 'no', label: 'This session only', checked: true },
        { value: 'yes', label: 'Save network' },
      ],
    }),
    item({ kind: 'action', action: 'wifi:connect', label: 'Connect', icon: '󰖩', tone: 'accent' }),
    item({ kind: 'action', action: 'nav:back', label: 'Back', icon: '󰁍' }),
  ])

export const edit_menu = (state, edit, failure) => {
  const profile = profile_by_uuid(state, edit.uuid)
  const body = profile === null ? not_found_section(edit.uuid) : edit_section(profile, edit.draft)
  return dialog('Edit connection', [failure, body])
}

const not_found_section = (uuid) =>
  section('Edit connection', [
    item({ kind: 'label', label: 'Profile not found', detail: uuid, tone: 'bad' }),
    hide_row('Back'),
  ])

const edit_section = (profile, draft) => {
  const ipv4_method = draft?.ipv4_method ?? profile.ipv4.method
  const ipv6_method = draft?.ipv6_method ?? profile.ipv6.method
  return section('Edit connection', [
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

const field_item = (kind, name, label, value, options = [], placeholder = '') =>
  item({ kind, name, label, value, options: select_options(options, value), placeholder })

const select_options = (options, current) =>
  options.map(([value, label]) => ({ value, label, checked: value === current }))

const manual_fields = (family, method, current) =>
  method !== 'manual'
    ? []
    : [
        field_item('input', `${family}_address`, 'Address (CIDR)', current.address, [], ADDRESS_PLACEHOLDER[family]),
        field_item('input', `${family}_gateway`, 'Gateway', current.gateway),
        field_item('input', `${family}_dns`, 'DNS', current.dns),
      ]

export const details_menu = (state, details, failure) =>
  dialog('Details', [failure, details_section(state, details)])

const details_section = (state, ssid) => {
  const ap = visible_access_points(state).find((entry) => entry.ssid === ssid) ?? null
  const profile = state.profiles.find((entry) => entry.is_wifi && entry.ssid === ssid) ?? null
  if (ap === null && profile === null) {
    return section('', [
      item({ kind: 'label', label: 'Network not found', detail: ssid, tone: 'bad' }),
      hide_row('Back'),
    ])
  }
  return section('', [
    ...(ap === null ? [] : [access_point_row(ap)]),
    ...(profile === null
      ? []
      : [
          item({
            action: `wifi:profile:${profile.uuid}`,
            label: 'Saved profile',
            detail: profile_detail(profile),
            icon: '󰒓',
          }),
        ]),
    hide_row('Back'),
  ])
}

const access_point_row = (ap) =>
  item({
    kind: 'label',
    label: ap.ssid,
    detail: access_point_detail(ap),
    icon: signal_glyph(ap.strength),
    trailing: `${ap.strength}%`,
    tone: signal_tone(ap.strength),
  })
