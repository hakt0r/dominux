import { connect_menu, details_menu, edit_menu } from './dialogs.js'
import { FOOTER, ICON, TITLE, WIDTH, hide_row, item, menu, section } from './model.js'
import { key_mgmt_label } from './security.js'
import {
  access_point_detail,
  access_point_of_active,
  active_connection,
  active_connection_for_device,
  device_of_active,
  is_wifi,
  profile_detail,
  signal_glyph,
  signal_tone,
  visible_access_points,
  wifi_devices,
  wired_devices,
} from './status.js'
import { ACTIVATED } from './types.js'

export const build_menu = ({
  state,
  pending = null,
  selected = null,
  action_error = null,
  expanded = null,
  context = null,
  edit = null,
  details = null,
}) => {
  const failure = error_section(action_error)
  if (pending !== null) return connect_menu(state, pending, failure, state.available ? null : offline_section(state))
  if (edit !== null) return edit_menu(state, edit, failure)
  if (details !== null) return details_menu(state, details, failure)
  const detail = selected === null ? null : profile_section(selected)
  return menu({
    title: TITLE,
    subtitle: subtitle_of(state),
    icon: ICON,
    footer: FOOTER,
    width: WIDTH,
    sections: [failure, detail, controls_section(state), ...sections_of(state, expanded, context)],
  })
}

const subtitle_of = (state) => {
  if (!state.available) return 'NetworkManager not running'
  if (active_connection(state) !== null) return 'connected'
  return state.wireless_enabled ? 'not connected' : 'Wi-Fi off'
}

const airplane_engaged = (state) => !state.wireless_enabled && (!state.wwan_supported || !state.wwan_enabled)

const controls_section = (state) => {
  if (!state.available) return null
  const engaged = airplane_engaged(state)
  return section('', [
    item({
      kind: 'toggle',
      action: engaged ? 'net:airplane:off' : 'net:airplane:on',
      label: 'Airplane mode',
      icon: '󰀝',
      checked: engaged,
      tone: 'dim',
    }),
    wifi_toggle(state),
  ])
}

const sections_of = (state, expanded, context) => {
  if (!state.available) return [offline_section(state)]
  if (context !== null) {
    return [target_is_active(state, context) ? null : connected_section(state), context_section(state, context)]
  }
  return [connected_section(state), wifi_section(state, expanded), saved_section(state, expanded), wired_section(state)]
}

const target_is_active = (state, context) => {
  const active = active_connection(state)
  if (active === null) return false
  const device = device_of_active(state, active)
  const ap = access_point_of_active(state, device)
  const profile = state.profiles.find((entry) => entry.is_wifi && entry.ssid === context) ?? null
  return ap?.ssid === context || (profile !== null && active.uuid === profile.uuid)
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
  const address = connection.ip || device?.ip || ''
  return section('Connected', [
    item({
      kind: 'label',
      label: ap?.ssid || connection.id || device?.interface || 'Connected',
      detail: address,
      icon: is_wifi(device) ? '󰖩' : '󰈀',
      trailing: is_wifi(device) && ap !== null ? `${ap.strength}%` : '',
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
  if (expanded !== 'networks') return section('', [networks_row(ap, available)])
  return section('Networks', [
    ...access_point_rows(state),
    rescan_row(state),
    ...signal_rows(device, ap),
    ...disconnect_rows(device),
    hide_row('Hide networks'),
  ])
}

const networks_row = (ap, available) =>
  item({
    action: 'net:expand:networks',
    label: 'Networks',
    detail: `${available} available`,
    icon: signal_glyph(ap === null ? 0 : ap.strength),
    trailing: ap === null ? '' : `${ap.strength}%`,
  })

const wifi_toggle = (state) =>
  item({
    kind: 'toggle',
    action: state.wireless_enabled ? 'wifi:off' : 'wifi:on',
    label: 'Wi-Fi',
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
        more: `net:context:${ap.ssid}`,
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
          value: ap.strength / 100,
          trailing: `${ap.strength}%`,
          tone: signal_tone(ap.strength),
        }),
      ]

const disconnect_rows = (device) =>
  !is_wifi(device)
    ? []
    : [item({ action: 'wifi:disconnect', label: 'Disconnect', icon: '󰖪', tone: 'warn' })]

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
    more: profile.ssid === '' ? '' : `net:context:${profile.ssid}`,
    label: profile.name || profile.ssid || profile.uuid,
    detail: profile_detail(profile),
    icon: '󰒓',
    trailing: profile.ssid === profile.name ? '' : profile.ssid,
  })

const profile_section = (profile) =>
  section('Saved network', [
    item({ kind: 'label', label: profile.name || profile.ssid || profile.uuid, detail: profile.uuid, icon: '󰒓' }),
    item({ kind: 'label', label: 'Security', trailing: key_mgmt_label(profile.key_mgmt) }),
    item({ action: `wifi:edit:${profile.uuid}`, label: 'Edit connection…', icon: '󰏫' }),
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
  const address = connection?.ip || device.ip || ''
  const detail = address !== '' ? address : connected ? 'connected' : device.carrier ? 'carrier' : 'no carrier'
  return item({
    action: connected ? 'wired:disconnect' : 'wired:connect',
    label: connection?.id || device.interface,
    detail,
    icon: '󰈀',
    tone: connected ? 'good' : 'dim',
  })
}

const context_section = (state, context) => {
  if (context === null) return null
  const ap = visible_access_points(state).find((entry) => entry.ssid === context) ?? null
  const profile = state.profiles.find((entry) => entry.is_wifi && entry.ssid === context) ?? null
  if (ap === null && profile === null) return null
  const active = active_connection(state)
  const connected = ap?.active === true || (profile !== null && active?.uuid === profile.uuid)
  return section(context, [
    item({
      action: connected ? 'wifi:disconnect' : connect_action(ap, profile, context),
      label: connected ? 'Disconnect' : 'Connect',
      icon: connected ? '󰖪' : '󰖩',
      tone: connected ? 'warn' : 'accent',
    }),
    item({ action: details_action(profile, context), label: 'Details', icon: '󰋼' }),
    ...(profile === null ? [] : profile_actions(profile)),
    hide_row('Back'),
  ])
}

const profile_actions = (profile) => [
  item({ action: `wifi:edit:${profile.uuid}`, label: 'Edit…', icon: '󰏫' }),
  item({
    kind: 'toggle',
    action: `wifi:autoconnect:${profile.uuid}:${profile.autoconnect ? 'off' : 'on'}`,
    label: 'Auto-connect',
    checked: profile.autoconnect,
  }),
  item({ action: `wifi:forget:${profile.uuid}`, label: 'Forget', icon: '󰆴', tone: 'bad' }),
]

const connect_action = (ap, profile, ssid) => (ap === null ? `wifi:activate:${profile.uuid}` : `wifi:connect:${ssid}`)
const details_action = (profile, ssid) => (profile === null ? `net:details:${ssid}` : `wifi:profile:${profile.uuid}`)
