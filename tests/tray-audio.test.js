// tray audio — pure model: the cubic volume scale, snapshot normalisation,
// stream ordering, expansion state, the menu model and action parsing.

import { assert, test } from 'test:runner'
import { render_menu } from '../src/tray/kit.js'
import { parse_action } from '../src/tray/audio/actions.js'
import { audio_menu } from '../src/tray/audio/menu.js'
import { next_expansion } from '../src/tray/audio/nav.js'
import { percent_of, volume_of } from '../src/tray/audio/scale.js'
import { audio_element, default_sink, default_source, normalize_state, sort_streams } from '../src/tray/audio/state.js'

const PROFILES = [
  { index: 0, name: 'off', description: 'Off', available: 2 },
  { index: 2, name: 'hifi', description: 'Speaker', available: 2 },
  { index: 3, name: 'pro-audio', description: 'Pro Audio', available: 1 },
]

const PORTS = [
  { index: 0, direction: 1, device: 0, name: '[Out] HDMI1', description: 'HDMI 1', available: 2, active: false },
  { index: 3, direction: 1, device: 0, name: '[Out] Speaker', description: 'Speaker', available: 2, active: true },
  {
    index: 5,
    direction: 0,
    device: 0,
    name: '[In] Mic1',
    description: 'Digital Microphone',
    available: 2,
    active: true,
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
    id: 10,
    name: 'alsa_card',
    description: 'Midi Card',
    class: 'Audio/Device',
    formFactor: 'speaker',
    profile: 2,
    profiles: PROFILES,
    ports: PORTS,
  }],
  nodes: [
    node({ id: 63, name: 'speaker', description: 'Speaker', volume: 0.0688 }),
    node({ id: 61, name: 'hdmi', description: 'HDMI', volume: 1, mute: true }),
    node({ id: 65, name: 'mic', description: 'Digital Microphone', class: 'Audio/Source', volume: 0.729 }),
    node({ id: 66, name: 'linein', description: 'Line In', class: 'Audio/Source', volume: 0.512 }),
    stream(70, 'Firefox', 'Video', { volume: 0.125 }),
    stream(72, 'Firefox', 'Audio', { volume: 1 }),
    stream(71, 'Music', 'Song', { volume: 0.001, state: 1 }),
  ],
}

const state_of = (raw = SNAPSHOT) => normalize_state(raw)
const rows = (model) => model.sections.flatMap((entry) => entry.items)
const row_of = (model, action) =>
  rows(model).find((entry) => entry.action === action || entry.icon_action === action) ?? null
const expanded = (state, target) => audio_menu(state, { expanded: target })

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

test('the bar element is an icon-only glyph carrying the device title and gauge level', () => {
  const element = audio_element(state_of())
  assert.equal(element.text, '󰕾')
  assert.equal(element.tone, 'text')
  assert.equal(element.title, 'Speaker · 41%')
  assert.equal(element.level, 0.41)
  assert.equal(element.levels, null)
  assert.equal(audio_element(state_of(with_volume(63, 1, { mute: true }))).text, '󰖁')
  assert.equal(audio_element(state_of(with_volume(63, 1, { mute: true }))).tone, 'dim')
  assert.equal(audio_element(state_of(with_volume(63, 3))).tone, 'warn')
  assert.equal(audio_element(state_of(with_volume(63, 3))).level, 1.44)
})

test('no output device is a dim placeholder carrying the failure and no gauge', () => {
  const element = audio_element(normalize_state({}), 'pipewire unavailable')
  assert.equal(element.text, '󰖁')
  assert.equal(element.tone, 'dim')
  assert.equal(element.title, 'pipewire unavailable')
  assert.equal(element.level, null)
  assert.equal(element.levels, null)
})

test('the collapsed menu has clear sections, volume sliders, streams and devices', () => {
  const model = audio_menu(state_of())
  const flat = rows(model)
  assert.equal(model.title, 'Audio')
  assert.equal(model.icon, '󰕾')
  assert.equal(model.subtitle, 'Speaker · 41%')
  assert.equal(model.footer, undefined)
  assert.deepEqual(model.sections.map((entry) => entry.title), ['Output', 'Input', 'Applications', 'Devices'])
  assert.ok(flat.length <= 12, `collapsed budget, got ${flat.length} rows`)
  assert.equal(flat.length, 6)
  assert.equal(flat.filter((entry) => entry.kind === 'slider').length, 5)
  assert.equal(flat.filter((entry) => entry.icon_action === 'audio:stream-mute:70').length, 1)
  assert.equal(row_of(model, 'audio:devices').label, 'Devices (4)')
  assert.equal(row_of(model, 'audio:devices').detail, '2 outputs · 2 inputs')
})

test('output and input sliders carry route, level and a separate mute icon action', () => {
  const model = audio_menu(state_of())
  const sliders = rows(model).filter((entry) => entry.kind === 'slider')
  const output = sliders.find((entry) => entry.action === 'audio:volume-set')
  assert.deepEqual(
    [output.label, output.detail, output.trailing, output.value, output.tone, output.icon, output.icon_action],
    ['Speaker', 'Speaker', '41%', 0.41, 'text', '󰕾', 'audio:mute'],
  )
  const input = sliders.find((entry) => entry.action === 'audio:source-volume-set')
  assert.deepEqual(
    [input.label, input.detail, input.trailing, input.value, input.icon, input.icon_action],
    ['Digital Microphone', 'Speaker · Digital Microphone', '90%', 0.9, '󰍬', 'audio:mute:source'],
  )
  assert.equal(row_of(model, 'audio:mute').icon_action, 'audio:mute')
  assert.equal(row_of(model, 'audio:mute').checked, false)
  assert.equal(row_of(model, 'audio:mute:source').icon_action, 'audio:mute:source')
  assert.equal(row_of(model, 'audio:mute:source').checked, false)
  const muted = audio_menu(state_of(with_volume(63, 1, { mute: true })))
  const muted_output = rows(muted).find((entry) => entry.icon_action === 'audio:mute')
  assert.equal(muted_output.icon, '󰖁')
  assert.equal(muted_output.tone, 'dim')
  assert.equal(muted_output.checked, true)
  assert.equal(muted.subtitle, 'Speaker · 100%')
  assert.ok(!rows(model).some((entry) => entry.action === 'audio:mute'))
})

test('no global volume steps live in the collapsed menu', () => {
  const actions = rows(audio_menu(state_of())).map((entry) => entry.action)
  assert.equal(actions.includes('audio:volume:-5'), false)
  assert.equal(actions.includes('audio:volume:5'), false)
  assert.equal(actions.includes('audio:volume-set:100'), false)
  assert.equal(actions.includes('audio:source-volume:-5'), false)
})

test('one app stream is one slider row with media, state and its own mute icon action', () => {
  const model = audio_menu(state_of())
  const streams = rows(model).filter((entry) => entry.action.startsWith('audio:stream-volume-set:'))
  assert.equal(streams.length, 3)
  const firefox = row_of(model, 'audio:stream-mute:72')
  assert.equal(firefox.kind, 'slider')
  assert.equal(firefox.action, 'audio:stream-volume-set:72')
  assert.equal(firefox.label, 'Firefox')
  assert.equal(firefox.detail, 'Audio · running')
  assert.equal(firefox.trailing, '100%')
  assert.equal(firefox.icon_action, 'audio:stream-mute:72')
  assert.equal(firefox.checked, false)
  assert.equal(firefox.more, '')
  const music = row_of(model, 'audio:stream-mute:71')
  assert.equal(music.detail, 'Song · suspended')
  assert.equal(music.tone, 'dim')
})

test('a muted stream is visibly off without a text label', () => {
  const model = audio_menu(state_of(with_volume(70, 0.125, { mute: true })))
  assert.equal(row_of(model, 'audio:stream-mute:70').checked, true)
  assert.equal(row_of(model, 'audio:stream-mute:70').tone, 'dim')
  assert.equal(row_of(model, 'audio:stream-mute:70').icon, '󰖁')
  assert.equal(row_of(model, 'audio:stream-mute:70').detail, 'Video · running')
  const labels = rows(model).map((entry) => `${entry.label} ${entry.detail}`)
  assert.ok(labels.every((text) => !/muted/i.test(text)), 'mute state is an icon, not text')
})

test('volume step rows are gone and stream rows no longer expand', () => {
  const base = audio_menu(state_of())
  const model = expanded(state_of(), 'stream:72')
  assert.equal(rows(model).length, rows(base).length)
  assert.equal(row_of(model, 'audio:stream-volume:72:-5'), null)
  assert.equal(row_of(model, 'audio:stream-volume:72:5'), null)
  assert.equal(rows(model).some((entry) => /^Volume [+-]\d+%$/.test(entry.label)), false)
  assert.equal(row_of(model, 'audio:stream-mute:72').kind, 'slider')
  assert.equal(row_of(model, 'audio:stream-mute:72').more, '')
})

test('Devices expands to every sink and source radio plus Back', () => {
  const model = expanded(state_of(), 'devices')
  const flat = rows(model)
  assert.ok(flat.length <= 12, `devices budget, got ${flat.length} rows`)
  assert.equal(flat.length, 5)
  assert.equal(row_of(model, 'audio:sink:63').checked, true)
  assert.equal(row_of(model, 'audio:sink:63').trailing, '41%')
  assert.equal(row_of(model, 'audio:sink:63').more, 'audio:more-device:63')
  assert.equal(row_of(model, 'audio:sink:61').checked, false)
  assert.equal(row_of(model, 'audio:source:65').checked, true)
  assert.equal(row_of(model, 'audio:source:66').label, 'Line In')
  assert.equal(row_of(model, 'audio:source:66').trailing, '80%')
  assert.equal(row_of(model, 'audio:collapse').label, 'Back')
})

test('a device with the off profile stays reachable and can activate a profile', () => {
  const raw = {
    ...SNAPSHOT,
    sink: '',
    source: '',
    nodes: [],
    devices: [{
      id: 20,
      name: 'bluez_card.C8_7B',
      description: 'Bose QC45',
      class: 'Audio/Device',
      profile: 0,
      profiles: PROFILES,
      ports: PORTS,
    }],
  }
  const state = state_of(raw)
  const base = audio_menu(state)
  assert.deepEqual(base.sections.map((entry) => entry.title), ['Output', 'Input', 'Applications', 'Devices'])
  assert.equal(row_of(base, 'audio:devices').label, 'Devices (1)')
  const list = expanded(state, 'devices')
  assert.equal(row_of(list, 'audio:device-profiles:20').label, 'Bose QC45')
  assert.equal(row_of(list, 'audio:device-profiles:20').detail, 'Off')
  const profiles = expanded(state, 'device:20:profiles')
  assert.equal(row_of(profiles, 'audio:profile:20:0').checked, true)
  assert.equal(row_of(profiles, 'audio:profile:20:2').disabled, false)
  assert.equal(row_of(profiles, 'audio:profile:20:3').disabled, true)
  const context = expanded(state, 'device:20')
  assert.equal(row_of(context, 'audio:device-profiles:20').label, 'Profiles…')
  assert.equal(row_of(context, 'audio:device-ports:20').label, 'Ports…')
  assert.equal(row_of(context, 'audio:back').label, 'Back')
})

test('a device radio opens Profiles, Ports and Back without the body', () => {
  const model = expanded(state_of(), 'device:63')
  const flat = rows(model)
  assert.ok(flat.length <= 4, `device context, got ${flat.length} rows`)
  assert.equal(row_of(model, 'audio:device-profiles:63').label, 'Profiles…')
  assert.equal(row_of(model, 'audio:device-ports:63').label, 'Ports…')
  assert.equal(row_of(model, 'audio:back').label, 'Back')
  const header = flat.find((entry) => entry.kind === 'label')
  assert.deepEqual([header.label, header.detail, header.trailing], ['Speaker', 'Midi Card · Speaker', '41%'])
})

test('Profiles and Ports lists stay inside the device expansion', () => {
  const profiles = expanded(state_of(), 'device:63:profiles')
  assert.equal(row_of(profiles, 'audio:profile:10:2').checked, true)
  assert.equal(row_of(profiles, 'audio:profile:10:3').disabled, true)
  assert.equal(row_of(profiles, 'audio:profile:10:3').detail, 'unavailable')
  assert.equal(row_of(profiles, 'audio:back').label, 'Back')
  assert.ok(rows(profiles).length <= 12, `profiles budget, got ${rows(profiles).length} rows`)

  const ports = expanded(state_of(), 'device:63:ports')
  assert.equal(row_of(ports, 'audio:port:10:0').kind, 'radio')
  assert.equal(row_of(ports, 'audio:port:10:0').detail, '[Out] HDMI1')
  assert.equal(row_of(ports, 'audio:port:10:3'), null)
  assert.equal(row_of(ports, 'audio:back').label, 'Back')
})

test('device sliders carry no more button or step rows', () => {
  const output = expanded(state_of(), 'node:63')
  const input = expanded(state_of(), 'node:65')
  assert.equal(row_of(output, 'audio:volume:-5'), null)
  assert.equal(row_of(output, 'audio:volume:5'), null)
  assert.equal(row_of(output, 'audio:volume-set').more, '')
  assert.equal(row_of(input, 'audio:source-volume:-5'), null)
  assert.equal(row_of(input, 'audio:source-volume:5'), null)
  assert.equal(row_of(input, 'audio:source-volume-set').more, '')
})

test('expansion actions toggle, step back and collapse', () => {
  assert.equal(next_expansion('', 'audio:devices'), 'devices')
  assert.equal(next_expansion('devices', 'audio:devices'), '')
  assert.equal(next_expansion('', 'audio:more:70'), null)
  assert.equal(next_expansion('', 'audio:more-node:63'), null)
  assert.equal(next_expansion('', 'audio:more-device:63'), 'device:63')
  assert.equal(next_expansion('device:63', 'audio:device-profiles:63'), 'device:63:profiles')
  assert.equal(next_expansion('device:63:profiles', 'audio:back'), 'device:63')
  assert.equal(next_expansion('device:63', 'audio:back'), 'devices')
  assert.equal(next_expansion('devices', 'audio:back'), '')
  assert.equal(next_expansion('device:63', 'audio:collapse'), '')
  assert.equal(next_expansion('', 'audio:mute'), null)
})

test('the audio model renders through the shared kit without escaping actions', () => {
  const body = render_menu(audio_menu(state_of()))
  assert.ok(body.includes('data-action="audio:mute"'))
  assert.ok(!body.includes('data-action="audio:more:'))
  assert.ok(!body.includes('data-action="audio:more-node:'))
  assert.ok(body.includes('data-action="audio:devices"'))
  assert.ok(!body.includes('<footer'))
  assert.ok(!body.includes('>Mute<'))
  assert.ok(body.includes('role="button" tabindex="0" data-row="true"'))
})

test('the menu widens for long device names and keeps long labels bounded', () => {
  const long_name = 'Built-in Audio Analog Stereo Output With A Remarkably Long Name'
  const raw = {
    ...SNAPSHOT,
    nodes: SNAPSHOT.nodes.map((entry) =>
      entry.id === 63 ? { ...entry, description: long_name } : entry),
  }
  const wide = audio_menu(state_of(raw))
  assert.ok(wide.width > 420, `expected a wider menu, got ${wide.width}`)
  assert.ok(wide.width <= 620)
  const rendered = render_menu(wide)
  assert.ok(rendered.includes('class="track slider"'))
  assert.ok(rendered.includes('role="slider"'))
  assert.ok(rendered.includes('class="ico-btn" data-action="audio:mute"'))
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
  assert.deepEqual(parse_action('audio:volume-set:100'), { kind: 'volume-set', target: 'sink', percent: 100 })
  assert.deepEqual(parse_action('audio:source-volume-set:50'), {
    kind: 'volume-set',
    target: 'source',
    percent: 50,
  })
  assert.deepEqual(parse_action('audio:stream-mute:70'), { kind: 'stream-mute', id: 70 })
  assert.deepEqual(parse_action('audio:stream-volume-set:70:40'), {
    kind: 'stream-volume-set',
    id: 70,
    percent: 40,
  })
  assert.deepEqual(parse_action('audio:profile:10:2'), { kind: 'profile', device: 10, profile: 2 })
  assert.deepEqual(parse_action('audio:port:10:0'), { kind: 'port', device: 10, index: 0 })
  assert.equal(parse_action('audio:volume:-5'), null)
  assert.equal(parse_action('audio:source-volume:5'), null)
  assert.equal(parse_action('audio:stream-volume:70:-5'), null)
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
