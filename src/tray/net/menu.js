import { connect_menu, details_menu, edit_menu } from './dialogs.js'
import { fitted_width, hide_row, ICON, item, menu, section, TITLE } from './model.js'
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
export const build_menu = (
  {
    state,
    pending = null,
    selected = null,
    action_error = null,
    expanded = null,
    context = null,
    edit = null,
    details = null,
  },
) => {
  const failure = error_section(action_error)
  if (pending !== null) return connect_menu(state, pending, failure, state.available ? null : offline_section())
  if (edit !== null) return edit_menu(state, edit, failure)
  if (details !== null) return details_menu(state, details, failure)
  const sections = [
    failure,
    selected === null ? null : profile_section(selected),
    controls_section(state),
    ...sections_of(state, expanded, context),
  ].filter((entry) => entry !== null)
  const subtitle = subtitle_of(state)
  return menu({
    title: TITLE,
    subtitle,
    icon: ICON,
    width: fitted_width(sections, { title: TITLE, subtitle }),
    sections,
  })
}
const subtitle_of = (state) => {
  if (!state.available) return 'service unavailable'
  if (active_connection(state) !== null) return 'connected'
  return state.wireless_enabled ? 'not connected' : 'Wi-Fi off'
}
const error_section = (error) =>
  error === null || error === '' ? null : section('', [item({ kind: 'label', label: error, icon: '󰅙', tone: 'bad' })])
const offline_section = () =>
  section('', [item({
    kind: 'label',
    label: 'Network service is not running',
    detail: 'no connection service on the system bus',
    icon: '󰅙',
    tone: 'bad',
  })])
const wifi_row = (state) =>
  item({
    kind: 'toggle',
    action: state.wireless_enabled ? 'wifi:off' : 'wifi:on',
    label: 'Wi-Fi',
    detail: state.wireless_enabled ? 'enabled' : 'disabled',
    icon: state.wireless_enabled ? '󰖩' : '󰖪',
    checked: state.wireless_enabled,
    tone: state.wireless_enabled ? 'accent' : 'dim',
    accessible: state.wireless_enabled ? 'Turn Wi-Fi off' : 'Turn Wi-Fi on',
  })
const airplane_row = (engaged) =>
  item({
    kind: 'toggle',
    action: engaged ? 'net:airplane:off' : 'net:airplane:on',
    label: 'Airplane mode',
    detail: engaged ? 'all radios off' : 'disable wireless radios',
    icon: '󰀝',
    checked: engaged,
    tone: engaged ? 'accent' : 'dim',
  })
const controls_section = (state) => {
  if (!state.available) return null
  const engaged = !state.wireless_enabled && (!state.wwan_supported || !state.wwan_enabled)
  return section('', [wifi_row(state), airplane_row(engaged)])
}
const target_is_active = (state, context) => {
  const active = active_connection(state)
  if (active === null) return false
  const ap = access_point_of_active(state, device_of_active(state, active))
  const profile = state.profiles.find((entry) => entry.is_wifi && entry.ssid === context) ?? null
  return ap?.ssid === context || (profile !== null && active.uuid === profile.uuid)
}
const sections_of = (state, expanded, context) => {
  if (!state.available) return [offline_section()]
  if (context !== null) {
    return [target_is_active(state, context) ? null : connected_section(state), context_section(state, context)]
      .filter((entry) => entry !== null)
  }
  return [connected_section(state), wifi_section(state, expanded), saved_section(state, expanded), wired_section(state)]
    .filter((entry) => entry !== null)
}
const connected_section = (state) => {
  const connection = active_connection(state)
  if (connection === null) return null
  const device = device_of_active(state, connection)
  const ap = access_point_of_active(state, device)
  const wifi = is_wifi(device)
  const label = ap?.ssid || connection.id || device?.interface || 'Connected'
  return section('Connected', [item({
    kind: 'label',
    more: wifi && ap !== null ? `net:context:${ap.ssid}` : '',
    label,
    detail: connection.ip || device?.ip || '',
    icon: wifi ? '󰖩' : '󰈀',
    trailing: wifi && ap !== null ? `${ap.strength}%` : '',
    tone: 'good',
    accessible: `Connected to ${label}`,
  })])
}
const signal_rows = (device, ap) =>
  !is_wifi(device) || ap === null ? [] : [
    item({
      kind: 'meter',
      label: 'Signal',
      value: ap.strength / 100,
      trailing: `${ap.strength}%`,
      tone: signal_tone(ap.strength),
    }),
  ]
const disconnect_rows = (device) =>
  !is_wifi(device) ? [] : [
    item({
      action: 'wifi:disconnect',
      label: 'Disconnect',
      detail: 'current network',
      icon: '󰖪',
      tone: 'warn',
    }),
  ]
const summary_row = (state) => {
  const device = device_of_active(state, active_connection(state))
  const ap = access_point_of_active(state, device)
  const points = visible_access_points(state)
  return item({
    action: 'net:expand:networks',
    label: 'Networks',
    detail: `${points.length} available`,
    icon: signal_glyph(ap === null ? 0 : ap.strength),
    trailing: ap === null ? '' : `${ap.strength}%`,
    tone: ap === null ? 'text' : signal_tone(ap.strength),
  })
}
const empty_networks = () =>
  item({
    kind: 'label',
    label: 'No networks found',
    detail: 'Scan to look for nearby networks',
    icon: '󰤯',
    tone: 'dim',
  })
const rescan_row = (state) =>
  item({
    action: 'wifi:rescan',
    label: 'Rescan networks',
    detail: 'search for nearby networks',
    icon: '󰑐',
    disabled: !state.wireless_enabled,
  })
const access_point_rows = (state) => {
  const known = new Set(state.profiles.filter((profile) => profile.is_wifi).map((profile) => profile.ssid))
  const rank = (ap) => (ap.active ? 0 : known.has(ap.ssid) ? 1 : 2)
  return visible_access_points(state).sort((left, right) =>
    rank(left) - rank(right) || right.strength - left.strength || left.ssid.localeCompare(right.ssid)
  )
    .map((ap) =>
      item({
        kind: 'radio',
        action: `wifi:connect:${ap.ssid}`,
        more: `net:context:${ap.ssid}`,
        label: ap.ssid,
        detail: access_point_detail(ap),
        icon: signal_glyph(ap.strength),
        trailing: `${ap.strength}%`,
        tone: ap.active ? 'good' : signal_tone(ap.strength),
        checked: ap.active,
        accessible: ap.active ? `Connected to ${ap.ssid}` : `Connect to ${ap.ssid}`,
      })
    )
}
const wifi_section = (state, expanded) => {
  const profiles = state.profiles.filter((profile) => profile.is_wifi)
  if (wifi_devices(state).length === 0 && profiles.length === 0) return null
  if (!state.wireless_enabled) {
    return section('', [item({
      kind: 'label',
      label: 'Wi-Fi is off',
      detail: 'turn on Wi-Fi to scan for networks',
      icon: '󰖪',
      tone: 'dim',
    })])
  }
  if (expanded !== 'networks') return section('', [summary_row(state)])
  const device = device_of_active(state, active_connection(state))
  const ap = access_point_of_active(state, device)
  const points = visible_access_points(state)
  return section('Networks', [
    ...(points.length === 0 ? [empty_networks()] : []),
    ...access_point_rows(state),
    rescan_row(state),
    ...signal_rows(device, ap),
    ...disconnect_rows(device),
    hide_row('Hide networks'),
  ])
}
const saved_row = (state, profile) => {
  const label = profile.name || profile.ssid || profile.uuid
  return item({
    action: `wifi:profile:${profile.uuid}`,
    more: profile.ssid === '' ? '' : `net:context:${profile.ssid}`,
    label,
    detail: profile_detail(profile),
    icon: '󰒓',
    trailing: profile.ssid === profile.name ? '' : profile.ssid,
    accessible: `Saved network ${label}`,
  })
}
const saved_section = (state, expanded) => {
  const profiles = state.profiles.filter((profile) => profile.is_wifi)
  if (profiles.length === 0) return null
  if (expanded !== 'saved') {
    return section('', [
      item({
        action: 'net:expand:saved',
        label: 'Saved networks',
        detail: `${profiles.length} saved`,
        icon: '󰒓',
      }),
    ])
  }
  return section('Saved networks', [
    ...profiles.map((profile) => saved_row(state, profile)),
    hide_row('Hide saved'),
  ])
}
const profile_section = (profile) =>
  section('Saved network', [
    item({
      kind: 'label',
      label: profile.name || profile.ssid || profile.uuid,
      detail: profile_detail(profile),
      icon: '󰖩',
      tone: 'text',
    }),
    item({ kind: 'label', label: 'Security', trailing: key_mgmt_label(profile.key_mgmt) }),
    item({
      action: `wifi:edit:${profile.uuid}`,
      label: 'Edit connection…',
      detail: 'Name, auto-connect and IP settings',
      icon: '󰏫',
    }),
    item({
      kind: 'toggle',
      action: `wifi:autoconnect:${profile.uuid}:${profile.autoconnect ? 'off' : 'on'}`,
      label: 'Auto-connect',
      detail: profile.autoconnect ? 'reconnect automatically' : 'connect manually',
      icon: '󰒓',
      checked: profile.autoconnect,
    }),
    item({
      action: `wifi:forget:${profile.uuid}`,
      label: 'Forget network',
      detail: 'remove saved profile',
      icon: '󰆴',
      tone: 'bad',
    }),
    item({ action: 'nav:back', label: 'Back', icon: '󰁍', tone: 'dim' }),
  ])
const wired_row = (state, device) => {
  const connection = active_connection_for_device(state, device)
  const connected = connection !== null && connection.state === ACTIVATED
  const address = connection?.ip || device.ip || ''
  const detail = address !== '' ? address : connected ? 'Connected' : device.carrier ? 'Link ready' : 'No cable'
  return item({
    action: connected ? 'wired:disconnect' : 'wired:connect',
    label: connection?.id || device.interface,
    detail,
    icon: '󰈀',
    tone: connected ? 'good' : device.carrier ? 'dim' : 'warn',
  })
}
const wired_section = (state) => {
  const devices = wired_devices(state)
  if (devices.length === 0) return null
  return section('Wired', devices.map((device) => wired_row(state, device)))
}
const context_section = (state, context) => {
  if (context === null) return null
  const ap = visible_access_points(state).find((entry) => entry.ssid === context) ?? null
  const profile = state.profiles.find((entry) => entry.is_wifi && entry.ssid === context) ?? null
  if (ap === null && profile === null) return null
  const connected = ap?.active === true || (profile !== null && active_connection(state)?.uuid === profile.uuid)
  return section(context, [
    item({
      action: connected
        ? 'wifi:disconnect'
        : (ap === null ? `wifi:activate:${profile.uuid}` : `wifi:connect:${context}`),
      label: connected ? 'Disconnect' : 'Connect',
      detail: connected ? 'leave this network' : 'join this network',
      icon: connected ? '󰖪' : '󰖩',
      tone: connected ? 'warn' : 'accent',
    }),
    item({
      action: profile === null ? `net:details:${context}` : `wifi:profile:${profile.uuid}`,
      label: 'Details',
      detail: 'security, signal and address',
      icon: '󰋼',
    }),
    ...(profile === null ? [] : [
      item({
        action: `wifi:edit:${profile.uuid}`,
        label: 'Edit connection…',
        detail: 'Name, auto-connect and IP settings',
        icon: '󰏫',
      }),
      item({
        kind: 'toggle',
        action: `wifi:autoconnect:${profile.uuid}:${profile.autoconnect ? 'off' : 'on'}`,
        label: 'Auto-connect',
        detail: profile.autoconnect ? 'reconnect automatically' : 'connect manually',
        icon: '󰒓',
        checked: profile.autoconnect,
      }),
      item({
        action: `wifi:forget:${profile.uuid}`,
        label: 'Forget network',
        detail: 'remove saved profile',
        icon: '󰆴',
        tone: 'bad',
      }),
    ]),
    hide_row('Back'),
  ])
}
