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
const WIDTH = 340
const BACK = 'audio:collapse'
const UP = 'audio:back'
const clamp_unit = (value) => Math.max(0, Math.min(1, Number(value) || 0))
const route_of = (node) => node.label || node.description || node.name
const percent_of = (node) => `${node.percent}%`
const tone_of = (node) => node.mute ? 'dim' : node.percent > 100 ? 'warn' : 'text'
const node_of = (state, id) => state.nodes.find((node) => node.id === id) ?? null
const back_row = (action = BACK) => back_item(action)
const selectable = (state) => state.nodes.filter((node) => node.kind === 'sink' || node.kind === 'source')
const glyph_of = (node, target) =>
  target === 'source' || node.kind === 'source'
    ? node.mute ? SOURCE_MUTED_GLYPH : SOURCE_GLYPH
    : node.mute ? MUTED_GLYPH : SINK_GLYPH
const mute_action = (target) => target === 'source' ? 'audio:mute:source' : 'audio:mute'
const meter_row = (node, label, target) =>
  item({
    kind: 'meter',
    action: mute_action(target),
    label,
    detail: route_of(node),
    icon: glyph_of(node, target),
    trailing: percent_of(node),
    value: clamp_unit(node.percent / 100),
    tone: tone_of(node),
    checked: node.mute,
    more: `audio:more-node:${node.id}`,
    accessible: node.mute ? `Unmute ${label}` : `Mute ${label}`,
  })
const volume_step = (target, delta, label, icon) =>
  item({
    action: target === 'source' ? `audio:source-volume:${delta}` : `audio:volume:${delta}`,
    label,
    icon,
    tone: 'dim',
  })
const default_rows = (node, label, target, expanded) => {
  if (node === null) return []
  const rows = [meter_row(node, label, target)]
  return expanded === `node:${node.id}`
    ? [...rows, volume_step(target, -5, 'Volume -5%', '−'), volume_step(target, 5, 'Volume +5%', '+'), back_row()]
    : rows
}
const stream_row = (node) =>
  item({
    kind: 'toggle',
    action: `audio:stream-mute:${node.id}`,
    more: `audio:more:${node.id}`,
    icon: glyph_of(node, 'sink'),
    label: stream_label(node),
    detail: [node.media, node.state_name].filter((part) => part !== '').join(' · '),
    trailing: percent_of(node),
    checked: !node.mute,
    tone: node.mute || node.corked ? 'dim' : 'text',
  })
const stream_context = (node) => [
  item({ action: `audio:stream-volume:${node.id}:-5`, label: 'Volume -5%', icon: '−', tone: 'dim' }),
  item({ action: `audio:stream-volume:${node.id}:5`, label: 'Volume +5%', icon: '+', tone: 'dim' }),
  back_row(),
]
const stream_rows = (state, expanded) =>
  sort_streams(state.nodes).flatMap((
    node,
  ) => [stream_row(node), ...(expanded === `stream:${node.id}` ? stream_context(node) : [])])
const device_row = (state, node) =>
  item({
    kind: 'radio',
    action: `audio:${node.kind}:${node.id}`,
    more: `audio:more-device:${node.id}`,
    icon: glyph_of(node, node.kind),
    label: route_of(node),
    detail: node.kind === 'source' ? 'input' : 'output',
    trailing: percent_of(node),
    tone: tone_of(node),
    checked: node.name === (node.kind === 'source' ? state.source : state.sink),
  })
const devices_row = (state) => {
  const devices = selectable(state)
  const sinks = devices.filter((node) => node.kind === 'sink').length
  const sources = devices.filter((node) => node.kind === 'source').length
  return item({
    action: 'audio:devices',
    more: 'audio:devices',
    label: `Devices (${devices.length})`,
    detail: `${sinks} outputs · ${sources} inputs`,
  })
}
const current_profile = (device) =>
  device.profiles.find((entry) => entry.index === device.profile) ?? null
const device_header = (device, node) => {
  const profile = current_profile(device)
  const port = active_port(device, node.kind === 'source' ? 'input' : 'output')
  return item({
    kind: 'label',
    label: route_of(node),
    detail: profile === null ? '' : profile.description || profile.name,
    trailing: port === null ? '' : port.description || port.name,
  })
}
const profile_rows = (device) =>
  device.profiles.slice(0, 10).map((profile) =>
    item({
      kind: 'radio',
      action: `audio:profile:${device.id}:${profile.index}`,
      label: profile.description || profile.name,
      detail: profile.available === 'no' ? 'unavailable' : '',
      checked: profile.index === device.profile,
      disabled: profile.available === 'no',
    })
  )
const port_rows = (device) =>
  device.ports.filter((port) => port.available !== 'no' && port.active !== true).slice(0, 8)
    .map((port) =>
      item({
        kind: 'radio',
        action: `audio:port:${device.id}:${port.index}`,
        label: port.description || port.name,
        detail: `${port.direction} port`,
      })
    )
const device_sections = (state, expanded) => {
  const match = /^device:(\d+)(?::(profiles|ports))?$/.exec(expanded)
  if (match === null) return null
  const node = node_of(state, Number(match[1]))
  const device = device_for(state, node)
  if (node === null || device === null) return null
  const header = device_header(device, node)
  const view = match[2] ?? ''
  if (view === 'profiles') return [section('', [header, ...profile_rows(device), back_row(UP)])]
  if (view === 'ports') return [section('', [header, ...port_rows(device), back_row(UP)])]
  const profile = current_profile(device)
  const port = active_port(device, node.kind === 'source' ? 'input' : 'output')
  return [section('', [
    header,
    item({
      action: `audio:device-profiles:${node.id}`,
      label: 'Profiles…',
      detail: profile === null ? '' : profile.description || profile.name,
    }),
    item({
      action: `audio:device-ports:${node.id}`,
      label: 'Ports…',
      detail: port === null ? '' : port.description || port.name,
    }),
    back_row(UP),
  ])]
}
const body_sections = (state, expanded) => {
  const streams = stream_rows(state, expanded)
  const devices = selectable(state)
  return [
    section('', default_rows(default_sink(state), 'Output', 'sink', expanded)),
    section('', default_rows(default_source(state), 'Input', 'source', expanded)),
    ...(streams.length === 0 ? [] : [section('Streams', streams)]),
    section('', devices.length === 0 ? [] : [devices_row(state)]),
  ].filter((entry) => entry.items.length > 0)
}
const view_sections = (state, expanded) => {
  if (expanded === 'devices') {
    return [section('', [...selectable(state).map((node) => device_row(state, node)), back_row()])]
  }
  return device_sections(state, expanded) ?? body_sections(state, expanded)
}
const subtitle_of = (state) => {
  const sink = default_sink(state)
  if (sink === null) return 'no output device'
  return `${route_of(sink)} · ${percent_of(sink)}`
}
export const audio_menu = (state, { failure = '', expanded = '' } = {}) => {
  const sections = []
  if (failure !== '') sections.push(section('', [item({ kind: 'label', label: failure, tone: 'bad' })]))
  const body = view_sections(state, expanded)
  if (body.length === 0) {
    sections.push(section('', [item({
      kind: 'label',
      label: 'No audio devices',
      detail: 'no outputs or inputs found',
      tone: 'dim',
    })]))
  }
  sections.push(...body)
  return menu({
    title: TITLE,
    subtitle: subtitle_of(state),
    icon: ICON,
    width: WIDTH,
    sections,
  })
}
