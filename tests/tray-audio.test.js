// tray audio — pure model: the cubic volume scale, snapshot normalisation,
// stream ordering, the menu model and action parsing. No PipeWire is opened.

import { test, assert } from 'test:runner'
import { render_menu } from '../src/tray/kit.js'
import { parse_action } from '../src/tray/audio/actions.js'
import { audio_menu } from '../src/tray/audio/menu.js'
import { adjusted_percent, percent_of, volume_of } from '../src/tray/audio/scale.js'
import {
  audio_element,
  default_sink,
  default_source,
  normalize_state,
  sort_streams,
} from '../src/tray/audio/state.js'

const PROFILES = [
  { index: 0, name: 'off', description: 'Off', available: 2 },
  { index: 2, name: 'hifi', description: 'Speaker', available: 2 },
  { index: 3, name: 'pro-audio', description: 'Pro Audio', available: 1 },
]

const PORTS = [
  { index: 0, direction: 1, device: 0, name: '[Out] HDMI1', description: 'HDMI 1', available: 2, active: false },
  { index: 3, direction: 1, device: 0, name: '[Out] Speaker', description: 'Speaker', available: 2, active: true },
  {
    index: 5, direction: 0, device: 0, name: '[In] Mic1',
    description: 'Digital Microphone', available: 2, active: true,
  },
]

const node = (fields) => ({
  id: 1,
  name: 'node',
  description: 'Node',
  class: 'Audio/Sink',
  app: '',
  media: '',
  volume: 1,
  mute: false,
  channels: 2,
  state: 1,
  device: 10,
  ...fields,
})

const stream = (id, app, media, fields = {}) =>
  node({ id, description: app, class: 'Stream/Output/Audio', app, media, state: 3, ...fields })

const SNAPSHOT = {
  sink: 'speaker',
  source: 'mic',
  devices: [{
    id: 10, name: 'alsa_card', description: 'Midi Card', class: 'Audio/Device',
    formFactor: 'speaker', profile: 2, profiles: PROFILES, ports: PORTS,
  }],
  nodes: [
    node({ id: 63, name: 'speaker', description: 'Speaker', volume: 0.0688 }),
    node({ id: 61, name: 'hdmi', description: 'HDMI', volume: 1, mute: true }),
    node({ id: 65, name: 'mic', description: 'Digital Microphone', class: 'Audio/Source', volume: 0.729 }),
    stream(70, 'Firefox', 'Video', { volume: 0.125 }),
    stream(72, 'Firefox', 'Audio', { volume: 1 }),
    stream(71, 'Music', 'Song', { volume: 0.001, state: 1 }),
  ],
}

const state_of = (raw = SNAPSHOT) => normalize_state(raw)
const rows = (model) => model.sections.flatMap((entry) => entry.items)
const row_of = (model, action) => rows(model).find((entry) => entry.action === action) ?? null
const section_of = (model, title) => model.sections.find((entry) => entry.title === title) ?? null

test('volume percentages follow the cubic scale in both directions', () => {
  assert.equal(percent_of(1), 100)
  assert.equal(percent_of(3.375), 150)
  assert.equal(percent_of(0.0688), 41)
  assert.equal(percent_of(0.125), 50)
  assert.equal(percent_of(0), 0)
  assert.equal(volume_of(100), 1)
  assert.equal(volume_of(50), 0.125)
  assert.equal(volume_of(0), 0)
  assert.equal(volume_of(250), 3.375)
  assert.equal(adjusted_percent(0.125, 5), 55)
  assert.equal(adjusted_percent(1, 60), 150)
  assert.equal(adjusted_percent(1, -160), 0)
})

test('the snapshot keeps names, cubic percent and SPA enum wording', () => {
  const state = state_of()
  assert.equal(state.sink, 'speaker')
  assert.equal(default_sink(state).percent, 41)
  assert.equal(default_source(state).percent, 90)
  assert.equal(default_sink(state).kind, 'sink')
  assert.equal(default_source(state).kind, 'source')
  const firefox = state.nodes.find((entry) => entry.id === 70)
  assert.equal(firefox.kind, 'stream-sink')
  assert.equal(firefox.stream, true)
  assert.equal(firefox.percent, 50)
  const device = state.devices[0]
  assert.equal(device.form_factor, 'speaker')
  assert.equal(device.profiles[1].available, 'yes')
  assert.equal(device.profiles[2].available, 'no')
  assert.equal(device.ports[0].direction, 'output')
  assert.equal(device.ports[2].direction, 'input')
  assert.equal(device.ports[1].active, true)
})

test('a suspended stream is corked, an idle one is not', () => {
  const state = state_of()
  const music = state.nodes.find((entry) => entry.id === 71)
  assert.equal(music.corked, true)
  assert.equal(music.state_name, 'suspended')
  const firefox = state.nodes.find((entry) => entry.id === 70)
  assert.equal(firefox.corked, false)
  assert.equal(firefox.state_name, 'running')
})

test('malformed snapshot fields degrade instead of throwing', () => {
  const state = normalize_state({ nodes: [{ id: 'x', class: 5, volume: 'loud' }, null], devices: 'nope' })
  assert.equal(state.sink, '')
  assert.equal(state.devices.length, 0)
  assert.equal(state.nodes.length, 2)
  assert.equal(state.nodes[0].id, 0)
  assert.equal(state.nodes[0].percent, 0)
  assert.equal(state.nodes[0].kind, 'other')
  assert.equal(audio_element(state).tone, 'dim')
})

test('streams sort by app, then media, then id; devices are not streams', () => {
  const streams = sort_streams(state_of().nodes)
  assert.deepEqual(streams.map((entry) => entry.media), ['Audio', 'Video', 'Song'])
  assert.deepEqual(streams.map((entry) => entry.id), [72, 70, 71])
  assert.equal(sort_streams([node({ id: 1 })]).length, 0)
})

const with_volume = (id, volume, extra = {}) => ({
  ...SNAPSHOT,
  nodes: SNAPSHOT.nodes.map((entry) => (entry.id === id ? { ...entry, volume, ...extra } : entry)),
})

test('the bar element is a glyph, a cubic percent and the device title', () => {
  const element = audio_element(state_of())
  assert.equal(element.text, '󰕾 41')
  assert.equal(element.tone, 'text')
  assert.equal(element.title, 'Speaker · 41%')
  assert.equal(audio_element(state_of(with_volume(63, 1, { mute: true }))).text, '󰖁 100')
  assert.equal(audio_element(state_of(with_volume(63, 1, { mute: true }))).tone, 'dim')
  assert.equal(audio_element(state_of(with_volume(63, 3))).tone, 'warn')
})

test('no output device is a dim placeholder carrying the failure', () => {
  const element = audio_element(normalize_state({}), 'pipewire unavailable')
  assert.equal(element.text, '󰖁 --')
  assert.equal(element.tone, 'dim')
  assert.equal(element.title, 'pipewire unavailable')
})

test('the output and input sections expose radios, meters, mute and volume steps', () => {
  const model = audio_menu(state_of())
  assert.equal(model.title, 'Audio')
  assert.equal(model.icon, '󰕾')
  assert.equal(model.subtitle, 'Speaker · 41%')

  const output = section_of(model, 'Output')
  assert.equal(output.items.filter((entry) => entry.kind === 'radio').length, 2)
  const speaker = row_of(model, 'audio:sink:63')
  assert.equal(speaker.checked, true)
  assert.equal(speaker.trailing, '41%')
  assert.equal(row_of(model, 'audio:sink:61').checked, false)

  const meter = output.items.find((entry) => entry.kind === 'meter')
  assert.deepEqual([meter.label, meter.value, meter.trailing, meter.tone], ['Volume', 0.41, '41%', 'text'])
  assert.equal(row_of(model, 'audio:mute').checked, false)
  assert.equal(row_of(model, 'audio:volume:-5').kind, 'action')
  assert.equal(row_of(model, 'audio:volume:5').kind, 'action')
  assert.equal(row_of(model, 'audio:volume-set:100').label, 'Set 100%')

  const input = section_of(model, 'Input')
  assert.equal(input.items.filter((entry) => entry.kind === 'radio').length, 1)
  assert.equal(row_of(model, 'audio:source:65').checked, true)
  assert.equal(row_of(model, 'audio:mute:source').kind, 'toggle')
  assert.equal(row_of(model, 'audio:source-volume:-5').action, 'audio:source-volume:-5')
  assert.equal(row_of(model, 'audio:source-volume-set:100').action, 'audio:source-volume-set:100')
  assert.equal(input.items.find((entry) => entry.kind === 'meter').value, 0.9)
})

test('the apps section shows the first streams with mute and volume', () => {
  const model = audio_menu(state_of())
  const apps = section_of(model, 'Apps')
  assert.equal(apps.items.length, 9)
  const mute = row_of(model, 'audio:stream-mute:72')
  assert.equal(mute.label, 'Firefox')
  assert.equal(mute.detail, 'Audio')
  assert.equal(mute.trailing, '100%')
  assert.equal(mute.kind, 'toggle')
  assert.equal(row_of(model, 'audio:stream-volume:70:-5').detail, 'Firefox')
  assert.equal(row_of(model, 'audio:stream-volume:71:5').kind, 'action')
})

test('the device section lists the card, its profiles and free ports', () => {
  const model = audio_menu(state_of())
  const device = section_of(model, 'Device')
  const label = device.items.find((entry) => entry.kind === 'label')
  assert.equal(label.label, 'Midi Card')
  assert.equal(label.detail, 'Speaker')
  assert.equal(label.trailing, 'Speaker')

  const active = row_of(model, 'audio:profile:10:2')
  assert.equal(active.checked, true)
  assert.equal(active.label, 'Speaker')
  assert.equal(row_of(model, 'audio:profile:10:3').disabled, true)
  assert.equal(row_of(model, 'audio:profile:10:3').detail, 'unavailable')
  assert.equal(row_of(model, 'audio:port:10:0').kind, 'radio')
  assert.equal(row_of(model, 'audio:port:10:3'), null)
})

test('the audio model renders through the shared kit without escaping actions', () => {
  const body = render_menu(audio_menu(state_of()))
  assert.ok(body.includes('data-action="audio:sink:63"'))
  assert.ok(body.includes('data-action="audio:volume-set:100"'))
  assert.ok(body.includes('data-action="audio:stream-volume:70:-5"'))
})

test('a failure is a bad row above the body and an empty state stays readable', () => {
  const failed = audio_menu(state_of(), { failure: 'pipewire unavailable' })
  assert.equal(failed.sections[0].items[0].label, 'pipewire unavailable')
  assert.equal(failed.sections[0].items[0].tone, 'bad')

  const empty = audio_menu(normalize_state({}))
  assert.equal(empty.sections.length, 1)
  assert.equal(empty.sections[0].items[0].label, 'No audio devices')
  assert.equal(empty.subtitle, 'no output device')
})

test('action strings parse into one record and malformed ones become null', () => {
  assert.deepEqual(parse_action('audio:sink:63'), { kind: 'sink', id: 63 })
  assert.deepEqual(parse_action('audio:source:65'), { kind: 'source', id: 65 })
  assert.deepEqual(parse_action('audio:mute'), { kind: 'mute', target: 'sink' })
  assert.deepEqual(parse_action('audio:mute:source'), { kind: 'mute', target: 'source' })
  assert.deepEqual(parse_action('audio:volume:-5'), { kind: 'volume', target: 'sink', delta: -5 })
  assert.deepEqual(parse_action('audio:volume-set:100'), { kind: 'volume-set', target: 'sink', percent: 100 })
  assert.deepEqual(parse_action('audio:source-volume:5'), { kind: 'volume', target: 'source', delta: 5 })
  assert.deepEqual(parse_action('audio:source-volume-set:50'), {
    kind: 'volume-set', target: 'source', percent: 50,
  })
  assert.deepEqual(parse_action('audio:stream-mute:70'), { kind: 'stream-mute', id: 70 })
  assert.deepEqual(parse_action('audio:stream-volume:70:-5'), { kind: 'stream-volume', id: 70, delta: -5 })
  assert.deepEqual(parse_action('audio:stream-volume-set:70:40'), {
    kind: 'stream-volume-set', id: 70, percent: 40,
  })
  assert.deepEqual(parse_action('audio:profile:10:2'), { kind: 'profile', device: 10, profile: 2 })
  assert.deepEqual(parse_action('audio:port:10:0'), { kind: 'port', device: 10, index: 0 })
})

test('malformed and out-of-range actions are rejected, not coerced', () => {
  assert.equal(parse_action(''), null)
  assert.equal(parse_action('sink:63'), null)
  assert.equal(parse_action('audio:nope:1'), null)
  assert.equal(parse_action('audio:sink:abc'), null)
  assert.equal(parse_action('audio:sink:'), null)
  assert.equal(parse_action('audio:sink:-1'), null)
  assert.equal(parse_action('audio:volume:'), null)
  assert.equal(parse_action('audio:volume-set:'), null)
  assert.equal(parse_action('audio:mute:input'), null)
  assert.equal(parse_action('audio:volume:loud'), null)
  assert.equal(parse_action('audio:stream-volume:70'), null)
  assert.equal(parse_action('audio:profile:10'), null)
  assert.equal(parse_action('audio:volume-set:900').percent, 150)
})
