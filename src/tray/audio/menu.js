import { back_item } from '../menu-parts.js'
import { item, menu, section } from '../provider.js'
import {
  active_port,
  default_sink,
  default_source,
  device_for,
  MUTED_GLYPH,
  SINK_GLYPH,
  sort_streams,
  SOURCE_GLYPH,
  SOURCE_MUTED_GLYPH,
  stream_label,
} from './state.js'
const TITLE = 'Audio'
const ICON = '󰕾'
const BACK = 'audio:collapse'
const UP = 'audio:back'
const WIDTH_MIN = 380
const WIDTH_MAX = 620
const WIDTH_OVERHEAD = 292
const CHAR_WIDTH = 7.2
const clamp_unit = (value) => Math.max(0, Math.min(1, Number(value) || 0))
const route_of = (node) => node.label || node.description || node.name
const percent_of = (node) => `${node.percent}%`
const tone_of = (node) => node.mute ? 'dim' : node.percent > 100 ? 'warn' : 'text'
const node_of = (state, id) => state.nodes.find((node) => node.id === id) ?? null
const device_of_id = (state, id) => state.devices.find((device) => device.id === id) ?? null
const back_row = (action = BACK) => back_item(action)
const selectable = (state) => state.nodes.filter((node) => node.kind === 'sink' || node.kind === 'source')
const has_selectable_node = (state, device) =>
  state.nodes.some((node) => node.device === device.id && (node.kind === 'sink' || node.kind === 'source'))
const inactive_devices = (state) => state.devices.filter((device) => !has_selectable_node(state, device))
const glyph_of = (node, target) =>
  target === 'source' || node.kind === 'source'
    ? node.mute ? SOURCE_MUTED_GLYPH : SOURCE_GLYPH
    : node.mute ? MUTED_GLYPH : SINK_GLYPH
const mute_action = (target) => target === 'source' ? 'audio:mute:source' : 'audio:mute'
const volume_action = (target) => target === 'source' ? 'audio:source-volume-set' : 'audio:volume-set'
const direction_of = (node) => node.kind === 'source' ? 'input' : 'output'
const clean_text = (value) => String(value ?? '').trim()
const unique_join = (...parts) => {
  const kept = []
  for (const part of parts.map(clean_text)) {
    if (part !== '' && !kept.includes(part)) kept.push(part)
  }
  return kept.join(' · ')
}
const capitalized = (text) => (text === '' ? '' : `${text[0].toUpperCase()}${text.slice(1)}`)
const current_profile = (device) =>
  device.profiles.find((entry) => entry.index === device.profile) ?? null
const profile_label = (device) => {
  const profile = current_profile(device)
  return profile === null ? '' : profile.description || profile.name
}
const port_label = (device, direction) => {
  const port = active_port(device, direction)
  return port === null ? '' : port.description || port.name
}
const list_pending = (pending) => (Array.isArray(pending) ? pending : [])
const pending_node = (pending, id) =>
  list_pending(pending).some((entry) => (entry.type === 'volume' || entry.type === 'mute') && entry.node === id)
const pending_default = (pending, target, id) =>
  list_pending(pending).some((entry) =>
    entry.type === 'default' && entry.default_kind === target && entry.node === id
  )
const pending_device = (pending, id) =>
  list_pending(pending).some((entry) => (entry.type === 'profile' || entry.type === 'port') && entry.device === id)
const pending_profile = (pending, device, profile) =>
  list_pending(pending).some((entry) =>
    entry.type === 'profile' && entry.device === device && entry.desired.profile === profile
  )
const pending_port = (pending, device, index) =>
  list_pending(pending).some((entry) =>
    entry.type === 'port' && entry.device === device && entry.desired.index === index
  )
const pending_node_row = (pending, id) =>
  pending_node(pending, id) || pending_default(pending, 'sink', id) || pending_default(pending, 'source', id)
const device_detail = (device, node) => {
  const fallback = node.kind === 'source' ? 'Input device' : 'Output device'
  if (device === null) return fallback
  const detail = unique_join(profile_label(device), port_label(device, direction_of(node)))
  return detail === '' ? clean_text(device.description) || fallback : detail
}
const volume_detail = (state, node) => {
  const device = device_for(state, node)
  return device === null ? '' : device_detail(device, node)
}
const volume_row = (state, node, target, pending) =>
  item({
    kind: 'slider',
    action: volume_action(target),
    icon_action: mute_action(target),
    icon_accessible: node.mute ? `Unmute ${route_of(node)}` : `Mute ${route_of(node)}`,
    label: route_of(node),
    detail: volume_detail(state, node),
    icon: glyph_of(node, target),
    trailing: percent_of(node),
    value: clamp_unit(node.percent / 100),
    max: 1,
    tone: tone_of(node),
    checked: node.mute,
    accessible: `${route_of(node)} volume`,
    pending: pending_node_row(pending, node.id),
  })
const default_rows = (state, node, target, pending) => node === null ? [] : [volume_row(state, node, target, pending)]
const stream_row = (node, pending) =>
  item({
    kind: 'slider',
    action: `audio:stream-volume-set:${node.id}`,
    icon_action: `audio:stream-mute:${node.id}`,
    icon_accessible: node.mute ? `Unmute ${stream_label(node)}` : `Mute ${stream_label(node)}`,
    icon: glyph_of(node, 'sink'),
    label: stream_label(node),
    detail: [node.media, node.state_name].filter((part) => part !== '').join(' · '),
    trailing: percent_of(node),
    value: clamp_unit(node.percent / 100),
    max: 1,
    checked: node.mute,
    tone: node.mute || node.corked ? 'dim' : 'text',
    accessible: `${stream_label(node)} volume`,
    pending: pending_node(pending, node.id),
  })
const stream_rows = (state, pending) => sort_streams(state.nodes).map((node) => stream_row(node, pending))
const device_row = (state, node, pending) => {
  const device = device_for(state, node)
  return item({
    kind: 'radio',
    action: `audio:${node.kind}:${node.id}`,
    more: `audio:more-device:${node.id}`,
    icon: glyph_of(node, node.kind),
    label: route_of(node),
    detail: device_detail(device, node),
    trailing: percent_of(node),
    tone: tone_of(node),
    checked: node.name === (node.kind === 'source' ? state.source : state.sink),
    pending: pending_node_row(pending, node.id) || (device !== null && pending_device(pending, device.id)),
  })
}
const devices_row = (state) => {
  const devices = selectable(state)
  const sinks = devices.filter((node) => node.kind === 'sink').length
  const sources = devices.filter((node) => node.kind === 'source').length
  const inactive = inactive_devices(state).length
  return item({
    action: 'audio:devices',
    more: 'audio:devices',
    icon: '󰍹',
    label: `Devices (${devices.length + inactive})`,
    detail: `${sinks} outputs · ${sources} inputs`,
  })
}
const inactive_device_row = (device, pending) =>
  item({
    action: `audio:device-profiles:${device.id}`,
    icon: '󰍹',
    label: clean_text(device.description) || device.name || `Device ${device.id}`,
    detail: profile_label(device) || 'No profile',
    tone: 'dim',
    pending: pending_device(pending, device.id),
  })
const device_header = (device, node, pending) =>
  item({
    kind: 'label',
    icon: node === null ? '󰍹' : glyph_of(node, node.kind),
    label: node === null ? clean_text(device.description) || device.name : route_of(node),
    detail: node === null
      ? unique_join(profile_label(device), device.name)
      : unique_join(device.description, profile_label(device), port_label(device, direction_of(node))),
    trailing: node === null ? '' : percent_of(node),
    tone: node === null ? 'dim' : tone_of(node),
    pending: (node !== null && pending_node_row(pending, node.id)) || pending_device(pending, device.id),
  })
const profile_rows = (device, pending) =>
  device.profiles.slice(0, 10).map((profile) =>
    item({
      kind: 'radio',
      action: `audio:profile:${device.id}:${profile.index}`,
      label: profile.description || profile.name,
      detail: profile.available === 'no'
        ? 'unavailable'
        : profile.name !== '' && profile.name !== (profile.description || profile.name)
        ? profile.name
        : '',
      checked: profile.index === device.profile,
      disabled: profile.available === 'no',
      pending: pending_profile(pending, device.id, profile.index),
    })
  )
const port_detail = (port) =>
  port.name !== '' && port.name !== (port.description || port.name)
    ? port.name
    : `${capitalized(port.direction)} port`
const port_rows = (device, pending) =>
  device.ports
    .filter((port) => port.available !== 'no' && (port.active !== true || pending_port(pending, device.id, port.index)))
    .slice(0, 8)
    .map((port) =>
      item({
        kind: 'radio',
        action: `audio:port:${device.id}:${port.index}`,
        label: port.description || port.name,
        detail: port_detail(port),
        checked: port.active,
        pending: pending_port(pending, device.id, port.index),
      })
    )
const device_sections = (state, expanded, pending) => {
  const match = /^device:(\d+)(?::(profiles|ports))?$/.exec(expanded)
  if (match === null) return null
  const id = Number(match[1])
  const node = node_of(state, id)
  const device = node === null ? device_of_id(state, id) : device_for(state, node)
  if (device === null) return null
  const header = device_header(device, node, pending)
  const view = match[2] ?? ''
  if (view === 'profiles') return [section('Profiles', [header, ...profile_rows(device, pending), back_row(UP)])]
  if (view === 'ports') return [section('Ports', [header, ...port_rows(device, pending), back_row(UP)])]
  const profile = current_profile(device)
  const port = node === null ? null : active_port(device, direction_of(node))
  const context_id = node === null ? device.id : node.id
  return [section('Device', [
    header,
    item({
      action: `audio:device-profiles:${context_id}`,
      label: 'Profiles…',
      detail: profile === null ? '' : profile.description || profile.name,
      pending: pending_device(pending, device.id),
    }),
    item({
      action: `audio:device-ports:${context_id}`,
      label: 'Ports…',
      detail: port === null ? '' : port.description || port.name,
      pending: pending_device(pending, device.id),
    }),
    back_row(UP),
  ])]
}
const empty_row = (label, detail, icon = '󰝟') =>
  item({ kind: 'label', label, detail, icon, tone: 'dim' })
const volume_section = (state, title, node, target, pending) => {
  if (node === null) {
    const kind = target === 'source' ? 'input' : 'output'
    return section(title, [empty_row(`No ${kind} device`, 'Choose one in Devices', glyph_of({ mute: true }, target))])
  }
  return section(title, default_rows(state, node, target, pending))
}
const applications_section = (state, pending) => {
  const streams = stream_rows(state, pending)
  const rows = streams.length === 0
    ? [empty_row('No applications playing', 'Active audio streams appear here', '󰝚')]
    : streams
  return section('Applications', rows)
}
const has_audio = (state) =>
  selectable(state).length > 0 || inactive_devices(state).length > 0 ||
  sort_streams(state.nodes).length > 0 || default_sink(state) !== null || default_source(state) !== null
const body_sections = (state, pending) => {
  const devices = selectable(state)
  const inactive = inactive_devices(state)
  return [
    volume_section(state, 'Output', default_sink(state), 'sink', pending),
    volume_section(state, 'Input', default_source(state), 'source', pending),
    applications_section(state, pending),
    ...(devices.length === 0 && inactive.length === 0 ? [] : [section('Devices', [devices_row(state)])]),
  ]
}
const devices_sections = (state, pending) => {
  const devices = selectable(state)
  const inactive = inactive_devices(state)
  const rows = devices.length === 0 && inactive.length === 0
    ? [empty_row('No devices', 'No outputs or inputs found', '󰝟')]
    : [
      ...devices.map((node) => device_row(state, node, pending)),
      ...inactive.map((device) => inactive_device_row(device, pending)),
    ]
  return [section('Devices', [...rows, back_row()])]
}
const view_sections = (state, expanded, pending) => {
  if (expanded === 'devices') return devices_sections(state, pending)
  const device = device_sections(state, expanded, pending)
  if (device !== null) return device
  return has_audio(state) ? body_sections(state, pending) : []
}
const subtitle_of = (state) => {
  const sink = default_sink(state)
  if (sink === null) return 'no output device'
  return `${route_of(sink)} · ${percent_of(sink)}`
}
const text_units = (text) =>
  [...String(text ?? '')].reduce((sum, char) => sum + (char.codePointAt(0) > 0xff ? 1.8 : 1), 0)
const section_width = (entry) =>
  entry.items.reduce((widest, row) => Math.max(widest, text_units(row.label), text_units(row.detail)), 0)
const menu_width = (sections) => {
  const widest = sections.reduce((max, entry) => Math.max(max, section_width(entry)), 0)
  return Math.max(WIDTH_MIN, Math.min(WIDTH_MAX, Math.round(widest * CHAR_WIDTH + WIDTH_OVERHEAD)))
}
export const audio_menu = (state, { failure = '', expanded = '', pending = [] } = {}) => {
  const sections = []
  if (failure !== '') sections.push(section('', [item({ kind: 'label', icon: '󰅚', label: failure, tone: 'bad' })]))
  const body = view_sections(state, expanded, pending)
  if (body.length === 0) {
    sections.push(section('', [item({
      kind: 'label',
      icon: '󰝟',
      label: 'No audio devices',
      detail: 'No outputs or inputs found',
      tone: 'dim',
    })]))
  }
  sections.push(...body)
  return menu({
    title: TITLE,
    subtitle: subtitle_of(state),
    icon: ICON,
    width: menu_width(sections),
    sections,
  })
}
