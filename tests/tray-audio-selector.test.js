// tray audio selector — builtin service vs PipeWire selection by env/socket,
// plus builtin snapshot menu/state and resolved backend footer.

import { assert, test } from 'test:runner'
import { create_audio_backend, select_backend } from '../src/tray/audio/backend.js'
import { create_audio } from '../src/tray/audio/index.js'
import { audio_menu } from '../src/tray/audio/menu.js'
import { audio_element, default_sink, default_source, normalize_state } from '../src/tray/audio/state.js'

const BUILTIN_SNAPSHOT = {
  sink: 'alsa_output.dummy.analog-stereo',
  source: 'alsa_input.dummy.analog-stereo',
  levels: { sink: [0.25, 0.5], source: [0.75, 1] },
  devices: [{
    id: 10,
    name: 'alsa_card.dummy',
    description: 'Dummy Card',
    class: 'Audio/Device',
    formFactor: 'speaker',
    profile: 1,
    profiles: [
      { index: 0, name: 'off', description: 'Off', available: 2 },
      { index: 1, name: 'analog-stereo', description: 'Analog Stereo', available: 2 },
    ],
    ports: [
      { index: 0, direction: 0, device: 0, name: '[In] Mic1', description: 'Mic', available: 2, active: true },
      { index: 3, direction: 1, device: 0, name: '[Out] Speaker', description: 'Speaker', available: 2, active: true },
    ],
  }],
  nodes: [
    {
      id: 0,
      name: 'alsa_output.dummy.analog-stereo',
      description: 'Dummy Output',
      class: 'Audio/Sink',
      app: '',
      media: '',
      volume: 0.5,
      mute: false,
      channels: 2,
      state: 3,
      device: 10,
    },
    {
      id: 1000,
      name: 'alsa_input.dummy.analog-stereo',
      description: 'Dummy Microphone',
      class: 'Audio/Source',
      app: '',
      media: '',
      volume: 1,
      mute: false,
      channels: 2,
      state: 3,
      device: 10,
    },
    {
      id: 2000,
      name: 'Song',
      description: 'Song',
      class: 'Stream/Output/Audio',
      app: 'Music',
      media: 'Song',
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

const selector_options = (overrides = {}) => {
  const calls = { service: [], pipewire: 0 }
  const options = {
    env: {},
    exists: async () => false,
    service: async (value) => {
      calls.service.push(value)
      return { name: 'audio' }
    },
    pipewire: async () => {
      calls.pipewire += 1
      return { name: 'pipewire' }
    },
    ...overrides,
  }
  return { options, calls }
}

test('builtin server env selects the service backend without probing a socket', async () => {
  const { options, calls } = selector_options({
    env: { DOMINUX_AUDIO_SERVER: 'builtin', DOMINUX_RUNTIME_DIR: '/run/dominux/session' },
    exists: async () => {
      throw new Error('socket probe should not run')
    },
  })
  const backend = await create_audio_backend(options)
  assert.equal(backend.name, 'audio')
  assert.equal(calls.pipewire, 0)
  assert.equal(calls.service.length, 1)
  assert.equal(calls.service[0].socket, '/run/dominux/session/audio/control')
})

test('an explicit audio socket selects the service backend and overrides the runtime default', async () => {
  const { options, calls } = selector_options({
    env: {
      DOMINUX_AUDIO_SOCKET: '/tmp/dominux/audio.sock',
      DOMINUX_RUNTIME_DIR: '/run/dominux/session',
    },
  })
  const backend = await create_audio_backend(options)
  assert.equal(backend.name, 'audio')
  assert.equal(calls.pipewire, 0)
  assert.equal(calls.service[0].socket, '/tmp/dominux/audio.sock')
})

test('a live socket under the runtime dir selects the service backend', async () => {
  const { options, calls } = selector_options({
    env: { DOMINUX_RUNTIME_DIR: '/run/dominux/session' },
    exists: async (path) => path === '/run/dominux/session/audio/control',
  })
  const backend = await create_audio_backend(options)
  assert.equal(backend.name, 'audio')
  assert.equal(calls.pipewire, 0)
  assert.equal(calls.service[0].socket, '/run/dominux/session/audio/control')
})

test('XDG_RUNTIME_DIR is the runtime fallback for the default audio control socket', async () => {
  const selected = await select_backend({
    env: { XDG_RUNTIME_DIR: '/run/user/1000/' },
    exists: async (path) => path === '/run/user/1000/audio/control',
  })
  assert.deepEqual(selected, { name: 'audio', socket: '/run/user/1000/audio/control' })
})

test('an absent default socket falls back to the PipeWire backend', async () => {
  const { options, calls } = selector_options({
    env: { DOMINUX_RUNTIME_DIR: '/run/dominux/session' },
    exists: async () => false,
  })
  const backend = await create_audio_backend(options)
  assert.equal(backend.name, 'pipewire')
  assert.equal(calls.service.length, 0)
  assert.equal(calls.pipewire, 1)
})

test('an explicit pipewire mode wins even when the audio socket exists', async () => {
  const { options, calls } = selector_options({
    env: { DOMINUX_AUDIO_SERVER: 'pipewire', DOMINUX_AUDIO_SOCKET: '/tmp/audio.sock' },
    exists: async () => true,
  })
  const backend = await create_audio_backend(options)
  assert.equal(backend.name, 'pipewire')
  assert.equal(calls.service.length, 0)
  assert.equal(calls.pipewire, 1)
})

test('env may be a reader function and unnamed factories are named by the selector', async () => {
  const selected = await select_backend({
    env: (key) =>
      ({
        DOMINUX_AUDIO_SERVER: 'builtin',
        DOMINUX_RUNTIME_DIR: '/runtime',
      })[key] ?? null,
    exists: async () => false,
  })
  assert.deepEqual(selected, { name: 'audio', socket: '/runtime/audio/control' })
  const backend = await create_audio_backend({
    env: { DOMINUX_AUDIO_SERVER: 'builtin' },
    service: () => ({}),
  })
  assert.equal(backend.name, 'audio')
})

test('the builtin snapshot normalizes defaults, devices, ports, streams and levels', () => {
  const state = normalize_state(BUILTIN_SNAPSHOT)
  assert.equal(state.sink, 'alsa_output.dummy.analog-stereo')
  assert.equal(state.source, 'alsa_input.dummy.analog-stereo')
  assert.equal(default_sink(state).percent, 79)
  assert.equal(default_source(state).percent, 100)
  assert.equal(state.nodes.find((entry) => entry.id === 2000).kind, 'stream-sink')
  assert.equal(state.nodes.find((entry) => entry.id === 2000).percent, 50)
  assert.deepEqual(state.levels, { sink: [0.25, 0.5], source: [0.75, 1] })
  assert.equal(state.devices[0].form_factor, 'speaker')
  assert.equal(state.devices[0].profile, 1)
  assert.equal(state.devices[0].profiles[1].available, 'yes')
  assert.equal(state.devices[0].ports[0].direction, 'input')
  assert.equal(state.devices[0].ports[1].direction, 'output')
  assert.equal(state.devices[0].ports[1].active, true)
})

test('the menu header names the device and the mute control is an icon action on each slider', () => {
  const state = normalize_state(BUILTIN_SNAPSHOT)
  const builtin = audio_menu(state)
  assert.equal(builtin.footer, undefined)
  assert.equal(builtin.subtitle, 'Dummy Output · 79%')
  assert.equal(row_of(builtin, 'audio:devices').label, 'Devices (2)')
  assert.equal(row_of(builtin, 'audio:mute:source').checked, false)
  assert.equal(row_of(builtin, 'audio:mute').icon, '󰕾')
  assert.equal(row_of(builtin, 'audio:mute:source').icon, '󰍬')
  assert.equal(row_of(builtin, 'audio:mute').kind, 'slider')
  assert.equal(audio_menu(state).footer, undefined)
})

test('the builtin snapshot renders the bar element with peak levels from the service', () => {
  const state = normalize_state(BUILTIN_SNAPSHOT)
  const element = audio_element(state)
  assert.equal(element.text, '󰕾')
  assert.equal(element.tone, 'text')
  assert.equal(element.title, 'Dummy Output · 79%')
  assert.equal(element.level, 0.79)
  assert.deepEqual(element.levels, { sink: [0.25, 0.5], source: [0.75, 1] })
  assert.equal(audio_element(state, '', undefined, true).text, '󰖁')
  assert.equal(audio_element(state, '', undefined, true).tone, 'dim')
})

test('the provider takes the backend name from an injected builtin backend', async () => {
  const backend = {
    name: 'audio',
    reconcile: async () => null,
    poll: async () => BUILTIN_SNAPSHOT,
    readLevels: async () => BUILTIN_SNAPSHOT.levels,
    close: async () => null,
    set_default: async () => null,
    set_volume: async () => null,
    set_mute: async () => null,
    set_profile: async () => null,
    set_port: async () => null,
  }
  const provider = create_audio({ backend })
  await provider.refresh(1000)
  assert.equal(provider.menu().footer, undefined)
  assert.equal(provider.element().text, '󰕾')
  assert.deepEqual(provider.element().levels, { sink: [0.25, 0.5], source: [0.75, 1] })
})
