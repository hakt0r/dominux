// tray audio provider — a mocked backend records every call: no PipeWire
// socket, no libdominux shim, no real audio state changes.

import { assert, test } from 'test:runner'
import { create_audio } from '../src/tray/audio/index.js'
import { volume_of } from '../src/tray/audio/scale.js'

const SNAPSHOT = {
  sink: 'speaker',
  source: 'mic',
  devices: [{
    id: 10,
    name: 'alsa_card',
    description: 'Midi Card',
    class: 'Audio/Device',
    profile: 2,
    profiles: [
      { index: 0, name: 'off', description: 'Off', available: 2 },
      { index: 2, name: 'hifi', description: 'Speaker', available: 2 },
      { index: 3, name: 'pro-audio', description: 'Pro Audio', available: 1 },
    ],
    ports: [
      { index: 0, direction: 1, device: 0, name: '[Out] HDMI1', description: 'HDMI 1', available: 2, active: false },
      { index: 3, direction: 1, device: 0, name: '[Out] Speaker', description: 'Speaker', available: 2, active: true },
      { index: 5, direction: 0, device: 0, name: '[In] Mic1', description: 'Mic', available: 2, active: true },
    ],
  }],
  nodes: [
    {
      id: 63,
      name: 'speaker',
      description: 'Speaker',
      class: 'Audio/Sink',
      volume: 0.0688,
      mute: false,
      channels: 2,
      state: 1,
      device: 10,
    },
    {
      id: 61,
      name: 'hdmi',
      description: 'HDMI',
      class: 'Audio/Sink',
      volume: 1,
      mute: true,
      channels: 2,
      state: 1,
      device: 10,
    },
    {
      id: 65,
      name: 'mic',
      description: 'Mic',
      class: 'Audio/Source',
      volume: 0.729,
      mute: false,
      channels: 2,
      state: 1,
      device: 10,
    },
    {
      id: 70,
      name: 'firefox',
      description: 'Firefox',
      class: 'Stream/Output/Audio',
      app: 'Firefox',
      media: 'Video',
      volume: 0.125,
      mute: false,
      channels: 2,
      state: 3,
      device: 10,
    },
  ],
}

const rows = (model) => model.sections.flatMap((entry) => entry.items)
const row_of = (model, action) =>
  rows(model).find((entry) => entry.action === action || entry.icon_action === action) ?? null
const slider_of = (model, action) =>
  rows(model).find((entry) => entry.kind === 'slider' && entry.action === action) ?? null
const failure_of = (model) => rows(model).find((entry) => entry.kind === 'label' && entry.tone === 'bad') ?? null

const backend_of = (options = {}) => {
  const calls = []
  const record = (label, ...args) => calls.push([label, ...args])
  const error = options.action_error ?? null
  const snapshot = options.snapshot === undefined ? SNAPSHOT : options.snapshot
  const levels = { value: options.levels ?? null }
  return {
    calls,
    levels,
    backend: {
      open: async () => {
        record('open')
        return options.open_error ?? null
      },
      poll: async () => {
        record('poll')
        return options.poll_error ?? snapshot
      },
      reconcile: async () => {
        record('reconcile')
        return options.reconcile_error ?? null
      },
      readLevels: async () => {
        record('levels')
        return levels.value
      },
      close: async () => null,
      set_default: async (name, source) => {
        record('default', name, source)
        return error
      },
      set_volume: async (id, linear) => {
        record('volume', id, linear)
        return error
      },
      set_mute: async (id, mute) => {
        record('mute', id, mute)
        return error
      },
      set_profile: async (id, profile) => {
        record('profile', id, profile)
        return error
      },
      set_port: async (id, index) => {
        record('port', id, index)
        return error
      },
    },
  }
}

const provider_of = async (options = {}) => {
  const mock = backend_of(options)
  const provider = create_audio({ backend: mock.backend })
  await provider.refresh(1000)
  return { provider, calls: mock.calls, levels: mock.levels }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const called = (calls, label) => calls.filter((entry) => entry[0] === label)

test('the provider reads one snapshot and exposes the bar element', async () => {
  const { provider, calls } = await provider_of()
  assert.equal(provider.id, 'audio')
  assert.equal(provider.title, 'Audio')
  assert.equal(provider.interval, 1000)
  assert.deepEqual(provider.element(), {
    text: '󰕾',
    tone: 'text',
    title: 'Speaker · 41%',
    level: 0.41,
    levels: null,
    badge: 0,
    pulse: false,
  })
  assert.equal(called(calls, 'reconcile').length, 1)
  assert.equal(called(calls, 'poll').length, 1)
})

test('the element carries live levels without another snapshot', async () => {
  const { provider, calls, levels } = await provider_of({ levels: { sink: [0.5, 0.25], source: [0.75, 0.125] } })
  assert.deepEqual(provider.element().levels, { sink: [0.5, 0.25], source: [0.75, 0.125] })
  levels.value = { sink: [1, 0.5], source: null }
  provider.element()
  await settle()
  assert.deepEqual(provider.element().levels, { sink: [1, 0.5], source: null })
  assert.equal(called(calls, 'poll').length, 1)
  assert.equal(called(calls, 'reconcile').length, 1)
})

test('the refresh interval throttles the snapshot and reconciles after thirty seconds', async () => {
  const { provider, calls } = await provider_of()
  await provider.refresh(1500)
  assert.equal(called(calls, 'poll').length, 1)
  await provider.refresh(10_000)
  assert.equal(called(calls, 'poll').length, 2)
  assert.equal(called(calls, 'reconcile').length, 1)
  await provider.refresh(31_000)
  assert.equal(called(calls, 'reconcile').length, 2)
})

test('a null snapshot keeps the previous state', async () => {
  const { provider, calls } = await provider_of({ snapshot: null })
  assert.equal(provider.element().text, '󰖁')
  assert.equal(rows(provider.menu())[0].label, 'No audio devices')
  assert.equal(called(calls, 'poll').length, 1)
})

test('switching the default sink calls set_default with the node name', async () => {
  const { provider, calls } = await provider_of()
  calls.length = 0
  await provider.act('audio:sink:61')
  assert.deepEqual(calls, [['default', 'hdmi', false]])
  assert.equal(slider_of(provider.menu(), 'audio:volume-set').label, 'HDMI')
  assert.equal(row_of(provider.menu(), 'audio:mute').checked, true)
  assert.equal(called(calls, 'poll').length, 0)
})

test('a source switch is marked as a source default', async () => {
  const { provider, calls } = await provider_of()
  calls.length = 0
  await provider.act('audio:source:65')
  assert.deepEqual(calls, [['default', 'mic', true]])
})

test('mute toggles the default sink and dims the element', async () => {
  const { provider, calls } = await provider_of()
  calls.length = 0
  await provider.act('audio:mute')
  assert.deepEqual(calls, [['mute', 63, true]])
  assert.equal(row_of(provider.menu(), 'audio:mute').checked, true)
  assert.equal(provider.element().tone, 'dim')
})

test('volume sliders use the cubic scale, not raw linear addition', async () => {
  const { provider, calls } = await provider_of()
  calls.length = 0
  await provider.act('audio:volume-set:46')
  assert.equal(calls[0][0], 'volume')
  assert.equal(calls[0][1], 63)
  assert.ok(Math.abs(calls[0][2] - volume_of(46)) < 1e-9)
  assert.equal(slider_of(provider.menu(), 'audio:volume-set').value, 0.46)
  calls.length = 0
  await provider.act('audio:volume-set:100')
  assert.equal(calls[0][2], 1)
})

test('input volume and mute target the default source', async () => {
  const { provider, calls } = await provider_of()
  calls.length = 0
  await provider.act('audio:source-volume-set:100')
  assert.deepEqual(calls[0], ['volume', 65, 1])
  calls.length = 0
  await provider.act('audio:source-volume-set:50')
  assert.ok(Math.abs(calls[0][2] - 0.125) < 1e-9)
  calls.length = 0
  await provider.act('audio:mute:source')
  assert.deepEqual(calls, [['mute', 65, true]])
})

test('per-stream mute and volume address the stream node', async () => {
  const { provider, calls } = await provider_of()
  calls.length = 0
  await provider.act('audio:stream-mute:70')
  assert.deepEqual(calls, [['mute', 70, true]])
  assert.equal(row_of(provider.menu(), 'audio:stream-mute:70').checked, true)
  calls.length = 0
  await provider.act('audio:stream-volume-set:70:40')
  assert.equal(calls[0][0], 'volume')
  assert.ok(Math.abs(calls[0][2] - volume_of(40)) < 1e-9)
  assert.equal(row_of(provider.menu(), 'audio:stream-mute:70').trailing, '40%')
  calls.length = 0
  await provider.act('audio:stream-volume-set:70:50')
  assert.equal(calls[0][2], 0.125)
})

test('profile and port actions target the device', async () => {
  const { provider, calls } = await provider_of()
  calls.length = 0
  await provider.act('audio:profile:10:0')
  assert.deepEqual(calls, [['profile', 10, 0]])

  await provider.act('audio:devices')
  await provider.act('audio:more-device:63')
  await provider.act('audio:device-profiles:63')
  assert.equal(row_of(provider.menu(), 'audio:profile:10:0').checked, true)

  calls.length = 0
  await provider.act('audio:port:10:0')
  assert.deepEqual(calls, [['port', 10, 0]])
  assert.equal(row_of(provider.menu(), 'audio:port:10:0'), null)
})

test('an off-profile device can be activated from the menu', async () => {
  const device = { ...SNAPSHOT.devices[0], id: 20, description: 'Bose QC45', profile: 0 }
  const snapshot = { ...SNAPSHOT, sink: '', source: '', nodes: [], devices: [device] }
  const { provider, calls } = await provider_of({ snapshot })
  calls.length = 0
  assert.equal(row_of(provider.menu(), 'audio:devices').label, 'Devices (1)')
  await provider.act('audio:devices')
  assert.equal(row_of(provider.menu(), 'audio:device-profiles:20').label, 'Bose QC45')
  await provider.act('audio:device-profiles:20')
  assert.equal(row_of(provider.menu(), 'audio:profile:20:2').checked, false)
  await provider.act('audio:profile:20:2')
  assert.deepEqual(called(calls, 'profile'), [['profile', 20, 2]])
})

test('expansion actions move the menu without touching the backend', async () => {
  const { provider, calls } = await provider_of()
  calls.length = 0
  await provider.act('audio:devices')
  assert.equal(row_of(provider.menu(), 'audio:sink:63').kind, 'radio')
  assert.equal(row_of(provider.menu(), 'audio:devices'), null)
  await provider.act('audio:more-device:63')
  assert.equal(row_of(provider.menu(), 'audio:device-profiles:63').label, 'Profiles…')
  await provider.act('audio:device-profiles:63')
  assert.equal(row_of(provider.menu(), 'audio:profile:10:2').checked, true)
  await provider.act('audio:back')
  assert.equal(row_of(provider.menu(), 'audio:device-ports:63').label, 'Ports…')
  await provider.act('audio:back')
  assert.equal(row_of(provider.menu(), 'audio:sink:63').kind, 'radio')
  await provider.act('audio:collapse')
  assert.equal(row_of(provider.menu(), 'audio:devices').label, 'Devices (3)')
  assert.deepEqual(calls, [])
})

test('an unknown action and an unknown id become bad rows', async () => {
  const { provider, calls } = await provider_of()
  calls.length = 0
  await provider.act('audio:bogus')
  assert.equal(failure_of(provider.menu()).label, 'unknown action: audio:bogus')
  await provider.act('audio:sink:999')
  assert.equal(failure_of(provider.menu()).label, 'no such sink: 999')
  await provider.act('audio:stream-mute:999')
  assert.equal(failure_of(provider.menu()).label, 'no such stream: 999')
  assert.equal(calls.length, 0)
})

test('a backend rejection is shown and survives the next refresh', async () => {
  const { provider } = await provider_of({ action_error: new Error('permission denied') })
  await provider.act('audio:mute')
  assert.equal(failure_of(provider.menu()).label, 'permission denied')
  assert.equal(provider.element().tone, 'text')
  await provider.refresh(999_999)
  assert.equal(failure_of(provider.menu()).label, 'permission denied')
})

test('a lost backend degrades to the dim placeholder and a bad row', async () => {
  const { provider } = await provider_of({ poll_error: new Error('pipewire lost') })
  assert.equal(provider.element().text, '󰖁')
  assert.equal(provider.element().tone, 'dim')
  assert.equal(failure_of(provider.menu()).label, 'pipewire lost')
})
