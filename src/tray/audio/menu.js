// menu — one row per entity: the two defaults, one row per app stream, and the
// route list behind a single Devices row. Pure; no device access.

import { item, menu, section } from '../provider.js'
import { active_port, default_sink, default_source, device_for, sort_streams, stream_label } from './state.js'

const TITLE = 'Audio'
const ICON = '󰕾'
const DEFAULT_FOOTER = 'pipewire'
const FOOTERS = Object.freeze({ audio: 'audio', pipewire: 'pipewire' })
const WIDTH = 340
const MAX_PROFILES = 10
const MAX_PORTS = 8
const PERCENT = 100
const FULL_PERCENT = 100
const BACK = 'audio:collapse'
const UP = 'audio:back'

const clamp_unit = (value) => Math.max(0, Math.min(1, Number(value) || 0))
const footer_of = (backend) => FOOTERS[backend] ?? DEFAULT_FOOTER
const route_of = (node) => node.label || node.description || node.name
const percent_of = (node) => `${node.percent}%`
const tone_of = (node) => (node.mute ? 'dim' : node.percent > FULL_PERCENT ? 'warn' : 'text')
const node_of = (state, id) => state.nodes.find((node) => node.id === id) ?? null
const back_row = (action = BACK) => item({ action, label: 'Back', icon: '󰁍', tone: 'dim' })
const action_row = (action, label) => item({ action, label })

const meter_row = (node, label) =>
  item({
    kind: 'meter',
    label,
    detail: route_of(node),
    trailing: percent_of(node),
    value: clamp_unit(node.percent / PERCENT),
    tone: tone_of(node),
    more: `audio:more-node:${node.id}`,
  })

const mute_row = (node, target) =>
  item({
    kind: 'toggle',
    action: target === 'source' ? 'audio:mute:source' : 'audio:mute',
    label: 'Mute',
    checked: node.mute,
    tone: node.mute ? 'dim' : 'text',
  })

const volume_step = (target, delta, label, icon) =>
  item({
    action: target === 'source' ? `audio:source-volume:${delta}` : `audio:volume:${delta}`,
    label,
    icon,
    tone: 'dim',
  })

const node_context = (node) => [
  volume_step(node.kind, -5, 'Volume -5%', '−'),
  volume_step(node.kind, 5, 'Volume +5%', '+'),
  back_row(),
]

const default_rows = (state, node, label, target, expanded) => {
  if (node === null) return []
  const rows = [meter_row(node, label), mute_row(node, target)]
  return expanded === `node:${node.id}` ? [...rows, ...node_context(node)] : rows
}

const stream_detail = (node) => [node.media, node.state_name].filter((part) => part !== '').join(' · ')

const stream_row = (node) =>
  item({
    kind: 'toggle',
    action: `audio:more:${node.id}`,
    more: `audio:more:${node.id}`,
    label: stream_label(node),
    detail: stream_detail(node),
    trailing: percent_of(node),
    checked: !node.mute,
    tone: node.mute || node.corked ? 'dim' : 'text',
  })

const stream_context = (node) => [
  item({ action: `audio:stream-volume:${node.id}:-5`, label: 'Volume -5%', icon: '−', tone: 'dim' }),
  item({ action: `audio:stream-volume:${node.id}:5`, label: 'Volume +5%', icon: '+', tone: 'dim' }),
  item({ kind: 'toggle', action: `audio:stream-mute:${node.id}`, label: 'Mute', checked: node.mute }),
  back_row(),
]

const stream_rows = (state, expanded) =>
  sort_streams(state.nodes).flatMap((node) => {
    const row = stream_row(node)
    return expanded === `stream:${node.id}` ? [row, ...stream_context(node)] : [row]
  })

const selectable = (state) => state.nodes.filter((node) => node.kind === 'sink' || node.kind === 'source')

const device_row = (state, node) =>
  item({
    kind: 'radio',
    action: `audio:${node.kind}:${node.id}`,
    more: `audio:more-device:${node.id}`,
    label: route_of(node),
    detail: node.kind === 'source' ? 'input' : 'output',
    trailing: percent_of(node),
    checked: node.name === (node.kind === 'source' ? state.source : state.sink),
  })

const devices_row = (state) =>
  item({
    action: 'audio:devices',
    more: 'audio:devices',
    label: `Devices (${selectable(state).length})`,
  })

const devices_list = (state) => [
  section('', [...selectable(state).map((node) => device_row(state, node)), back_row()]),
]

const profile_name = (device) => {
  const profile = device.profiles.find((entry) => entry.index === device.profile) ?? null
  return profile === null ? '' : profile.description || profile.name
}

const active_route = (device, node) => {
  const port = active_port(device, node.kind === 'source' ? 'input' : 'output')
  return port === null ? '' : port.description || port.name
}

const device_header = (device, node) =>
  item({
    kind: 'label',
    label: route_of(node),
    detail: profile_name(device),
    trailing: active_route(device, node),
  })

const profile_rows = (device) =>
  device.profiles.slice(0, MAX_PROFILES).map((profile) =>
    item({
      kind: 'radio',
      action: `audio:profile:${device.id}:${profile.index}`,
      label: profile.description || profile.name,
      detail: profile.available === 'no' ? 'unavailable' : '',
      checked: profile.index === device.profile,
      disabled: profile.available === 'no',
    }),
  )

const port_rows = (device) =>
  device.ports
    .filter((port) => port.available !== 'no' && port.active !== true)
    .slice(0, MAX_PORTS)
    .map((port) =>
      item({
        kind: 'radio',
        action: `audio:port:${device.id}:${port.index}`,
        label: port.description || port.name,
        detail: `${port.direction} port`,
      }),
    )

const device_target = (state, expanded) => {
  const match = /^device:(\d+)(?::(profiles|ports))?$/.exec(expanded)
  if (match === null) return null
  const node = node_of(state, Number(match[1]))
  const device = device_for(state, node)
  return node === null || device === null ? null : { node, device, view: match[2] ?? '' }
}

const device_sections = (state, expanded) => {
  const target = device_target(state, expanded)
  if (target === null) return null
  const header = device_header(target.device, target.node)
  if (target.view === 'profiles') return [section('', [header, ...profile_rows(target.device), back_row(UP)])]
  if (target.view === 'ports') return [section('', [header, ...port_rows(target.device), back_row(UP)])]
  return [section('', [
    header,
    action_row(`audio:device-profiles:${target.node.id}`, 'Profiles…'),
    action_row(`audio:device-ports:${target.node.id}`, 'Ports…'),
    back_row(UP),
  ])]
}

const body_sections = (state, expanded) => [
  section('', default_rows(state, default_sink(state), 'Output', 'sink', expanded)),
  section('', default_rows(state, default_source(state), 'Input', 'source', expanded)),
  section('', stream_rows(state, expanded)),
  section('', selectable(state).length === 0 ? [] : [devices_row(state)]),
].filter((entry) => entry.items.length > 0)

const view_sections = (state, expanded) => {
  if (expanded === 'devices') return devices_list(state)
  return device_sections(state, expanded) ?? body_sections(state, expanded)
}

const subtitle_of = (state) => {
  const sink = default_sink(state)
  if (sink === null) return 'no output device'
  const muted = sink.mute ? ' · muted' : ''
  return `${route_of(sink)} · ${percent_of(sink)}${muted}`
}

export const audio_menu = (state, { failure = '', expanded = '', backend = DEFAULT_FOOTER } = {}) => {
  const sections = []
  if (failure !== '') sections.push(section('', [item({ kind: 'label', label: failure, tone: 'bad' })]))
  const body = view_sections(state, expanded)
  if (body.length === 0) sections.push(section('', [item({ kind: 'label', label: 'No audio devices', tone: 'dim' })]))
  sections.push(...body)
  return menu({ title: TITLE, subtitle: subtitle_of(state), icon: ICON, footer: footer_of(backend), width: WIDTH, sections })
}
