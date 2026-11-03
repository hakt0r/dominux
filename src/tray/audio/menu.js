// menu — the audio model: defaults, a volume control, active apps and the
// profiles/ports of the card behind the default sink. Pure; no device access.

import { item, menu, section } from '../provider.js'
import { active_port, default_sink, default_source, device_for, sort_streams, stream_label } from './state.js'

const TITLE = 'Audio'
const ICON = '󰕾'
const FOOTER = 'pipewire'
const WIDTH = 340
const MAX_PROFILES = 12
const MAX_PORTS = 8
const PERCENT = 100
const FULL_PERCENT = 100

const clamp_unit = (value) => Math.max(0, Math.min(1, Number(value) || 0))
const volume_tone = (node) => (node.mute ? 'dim' : node.percent > FULL_PERCENT ? 'warn' : 'text')
const muted_detail = (node) => (node.mute ? 'muted' : node.corked ? 'paused' : '')

const sink_device = (state) => device_for(state, default_sink(state))

const profile_rows = (state) => {
  const device = sink_device(state)
  if (device === null) return []
  return device.profiles.slice(0, MAX_PROFILES).map((profile) =>
    item({
      kind: 'radio',
      action: `audio:profile:${device.id}:${profile.index}`,
      label: profile.description || profile.name,
      detail: profile.available === 'no' ? 'unavailable' : '',
      checked: profile.index === device.profile,
      disabled: profile.available === 'no',
    }),
  )
}

const port_rows = (state) => {
  const device = sink_device(state)
  if (device === null) return []
  const ports = device.ports.filter((port) => port.available !== 'no' && port.active !== true)
  return ports.slice(0, MAX_PORTS).map((port) =>
    item({
      kind: 'radio',
      action: `audio:port:${device.id}:${port.index}`,
      label: port.description || port.name,
      detail: `${port.direction} port`,
    }),
  )
}

const device_rows = (state) =>
  state.devices.map((device) => {
    const profile = device.profiles.find((entry) => entry.index === device.profile) ?? null
    const port = active_port(device, 'output')
    return item({
      kind: 'label',
      label: device.description || device.name,
      detail: profile === null ? '' : profile.description || profile.name,
      trailing: port === null ? '' : port.description || port.name,
    })
  })

const default_rows = (state, kind) => {
  const targets = state.nodes.filter((node) => node.kind === kind)
  const current = kind === 'sink' ? state.sink : state.source
  return targets.map((node) =>
    item({
      kind: 'radio',
      action: `audio:${kind}:${node.id}`,
      label: node.label || node.description || node.name,
      detail: node.mute ? 'muted' : node.name === current ? 'default' : '',
      trailing: `${node.percent}%`,
      checked: node.name === current,
    }),
  )
}

const volume_rows = (node, target) => {
  const prefix = target === 'source' ? 'audio:source-volume' : 'audio:volume'
  const mute = target === 'source' ? 'audio:mute:source' : 'audio:mute'
  return [
    item({
      kind: 'meter',
      label: 'Volume',
      detail: node.mute ? 'muted' : node.label || node.description,
      trailing: `${node.percent}%`,
      value: clamp_unit(node.percent / PERCENT),
      tone: volume_tone(node),
    }),
    item({ kind: 'toggle', action: mute, label: 'Mute', checked: node.mute, tone: node.mute ? 'dim' : 'text' }),
    item({ action: `${prefix}:-5`, label: 'Volume -5%', icon: '−', tone: 'dim' }),
    item({ action: `${prefix}:5`, label: 'Volume +5%', icon: '+', tone: 'dim' }),
    item({ action: `${prefix}-set:100`, label: 'Set 100%', tone: 'dim' }),
  ]
}

const stream_rows = (nodes) =>
  nodes.flatMap((node) => [
    item({
      kind: 'toggle',
      action: `audio:stream-mute:${node.id}`,
      label: stream_label(node),
      detail: [node.media, muted_detail(node)].filter((part) => part !== '').join(' · '),
      trailing: `${node.percent}%`,
      checked: node.mute,
      tone: node.mute || node.corked ? 'dim' : 'text',
    }),
    item({ action: `audio:stream-volume:${node.id}:-5`, label: 'Volume -5%', detail: stream_label(node), tone: 'dim' }),
    item({ action: `audio:stream-volume:${node.id}:5`, label: 'Volume +5%', detail: stream_label(node), tone: 'dim' }),
  ])

const subtitle_of = (state) => {
  const sink = default_sink(state)
  if (sink === null) return 'no output device'
  const muted = sink.mute ? ' · muted' : ''
  return `${sink.label || sink.description || sink.name} · ${sink.percent}%${muted}`
}

const body_sections = (state) => {
  const output = default_rows(state, 'sink')
  const input = default_rows(state, 'source')
  const sink = default_sink(state)
  const source = default_source(state)
  if (sink !== null) output.push(...volume_rows(sink, 'sink'))
  if (source !== null) input.push(...volume_rows(source, 'source'))
  return [
    section('Output', output),
    section('Input', input),
    section('Apps', stream_rows(sort_streams(state.nodes))),
    section('Device', [...device_rows(state), ...profile_rows(state), ...port_rows(state)]),
  ].filter((entry) => entry.items.length > 0)
}

export const audio_menu = (state, { failure = '' } = {}) => {
  const sections = []
  if (failure !== '') sections.push(section('', [item({ kind: 'label', label: failure, tone: 'bad' })]))
  const body = body_sections(state)
  if (body.length === 0) sections.push(section('', [item({ kind: 'label', label: 'No audio devices', tone: 'dim' })]))
  sections.push(...body)
  return menu({ title: TITLE, subtitle: subtitle_of(state), icon: ICON, footer: FOOTER, width: WIDTH, sections })
}
