import { assert, test } from 'test:runner'
import { PRO_AUDIO_SNAPSHOT, PRO_AUDIO_SNAPSHOT_SHUFFLED } from './fixtures/audio-pro-snapshot.js'
import { audio_menu } from '../src/tray/audio/menu.js'
import { default_sink, default_source, normalize_state } from '../src/tray/audio/state.js'

const rows = (model) => model.sections.flatMap((entry) => entry.items)
const pro_rows = (state) => state.nodes.filter((node) => / Pro \d+$/.test(node.description))
const selectable = (state) => state.nodes.filter((node) => node.kind === 'sink' || node.kind === 'source')

test('the test rig pro-audio card collapses seven raw routes into one output and one input', () => {
  assert.equal(PRO_AUDIO_SNAPSHOT.nodes.length, 7)
  const raw_pro = PRO_AUDIO_SNAPSHOT.nodes.filter((node) => / Pro \d+$/.test(node.description))
  assert.equal(raw_pro.length, 5)
  const state = normalize_state(PRO_AUDIO_SNAPSHOT)
  assert.equal(selectable(state).length, 2)
  assert.equal(pro_rows(state).length, 0)
  assert.equal(default_sink(state).name, PRO_AUDIO_SNAPSHOT.sink)
  assert.equal(default_source(state).name, PRO_AUDIO_SNAPSHOT.source)
  assert.equal(default_sink(state).description, 'Meteor Lake-P HD Audio Controller Pro')
  const menu = audio_menu(state, { expanded: 'devices' })
  const device_rows = rows(menu).map((row) => row.action)
  assert.deepEqual(device_rows, ['audio:sink:55', 'audio:source:60', 'audio:collapse'])
})

test('a shuffled snapshot with fresh object ids normalizes to the same order and labels', () => {
  const first = normalize_state(PRO_AUDIO_SNAPSHOT)
  const second = normalize_state(PRO_AUDIO_SNAPSHOT_SHUFFLED)
  const shape = (state) => state.nodes.map((node) => [node.kind, node.name, node.description])
  assert.deepEqual(shape(second), shape(first))
  const device_shape = (device) => [
    device.name,
    device.profiles.map((entry) => entry.name),
    device.ports.map((entry) => entry.name),
  ]
  assert.deepEqual(second.devices.map(device_shape), first.devices.map(device_shape))
})

test('the card profiles and ports stay in a stable order across boot permutations', () => {
  const state = normalize_state(PRO_AUDIO_SNAPSHOT)
  const device = state.devices[0]
  assert.deepEqual(device.profiles.map((entry) => entry.name), [
    'off',
    'HiFi (HDMI1, HDMI2, HDMI3, Headphones, Mic1, Mic2)',
    'HiFi (HDMI1, HDMI2, HDMI3, Mic1, Mic2, Speaker)',
    'pro-audio',
  ])
  assert.deepEqual(device.ports.map((entry) => entry.name), [
    '[Out] HDMI3',
    '[Out] HDMI2',
    '[Out] HDMI1',
    '[Out] Speaker',
    '[In] Mic2',
    '[In] Mic1',
    '[Out] Headphones',
  ])
  const profiles = rows(audio_menu(state, { expanded: 'device:55:profiles' })).map((row) => row.label)
  assert.deepEqual(profiles, [
    'Meteor Lake-P HD Audio Controller Pro',
    'Off',
    'Play HiFi quality Music (HDMI1, HDMI2, HDMI3, Headphones, Mic1, Mic2)',
    'Play HiFi quality Music (HDMI1, HDMI2, HDMI3, Mic1, Mic2, Speaker)',
    'Pro Audio',
    'Back',
  ])
  const ports = rows(audio_menu(state, { expanded: 'device:55:ports' })).map((row) => row.label)
  assert.deepEqual(ports, ['Meteor Lake-P HD Audio Controller Pro', 'Speaker', 'Digital Microphone', 'Back'])
})

test('duplicate devices, profiles and ports collapse by stable identity', () => {
  const base = PRO_AUDIO_SNAPSHOT.devices[0]
  const duplicated = {
    ...PRO_AUDIO_SNAPSHOT,
    devices: [{
      ...base,
      profiles: [...base.profiles, { ...base.profiles[3], index: 9 }],
      ports: [...base.ports, { ...base.ports[3], active: true }],
    }, { ...base, id: 99 }],
  }
  const state = normalize_state(duplicated)
  assert.equal(state.devices.length, 1)
  assert.equal(state.devices[0].id, 53)
  assert.equal(state.devices[0].profiles.length, 4)
  assert.equal(state.devices[0].profiles.some((entry) => entry.index === 3), true)
  assert.equal(state.devices[0].ports.length, 7)
  assert.equal(state.devices[0].ports.find((entry) => entry.name === '[Out] Speaker').active, true)
})
