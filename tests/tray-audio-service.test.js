// tray audio service backend — JSON-lines control framing, snapshot
// adaptation, action mapping, reconnect/backoff and provider degradation.

import { assert, test } from 'test:runner'
import { create_service_backend } from '../src/tray/audio/backend_service.js'
import { create_control_client } from '../src/tray/audio/service_socket.js'
import { create_audio } from '../src/tray/audio/index.js'
import { normalize_state } from '../src/tray/audio/state.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const DROP = Symbol('drop')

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

const make_connection = (handler, options = {}) => {
  const chunks = []
  const requests = []
  const state = {
    requests,
    closed: false,
    ended: false,
    push: (message) => enqueue(message),
  }
  const enqueue = (response) => {
    if (response === DROP) {
      state.ended = true
      chunks.push({ eof: true })
      return
    }
    const text = typeof response === 'string' ? response : JSON.stringify(response)
    const bytes = encoder.encode(`${text}\n`)
    if (options.split === true && bytes.length > 2) {
      const cut = Math.max(1, Math.floor(bytes.length / 2))
      chunks.push(bytes.slice(0, cut), bytes.slice(cut))
    } else {
      chunks.push(bytes)
    }
  }
  const connection = {
    send: async (bytes) => {
      if (state.closed || state.ended) return new Error('audio: control connection closed')
      const request = JSON.parse(decoder.decode(bytes).replace(/\n$/, ''))
      requests.push(request)
      const response = handler(request, state)
      if (response !== undefined && response !== null) enqueue(response)
      return bytes.length
    },
    poll: async () => chunks.length > 0,
    recv: async (max) => {
      if (chunks.length === 0) return state.ended || state.closed ? { eof: true } : null
      const next = chunks.shift()
      if (next.eof === true) return { eof: true }
      if (next.length <= max) return { eof: false, bytes: next }
      chunks.unshift(next.slice(max))
      return { eof: false, bytes: next.slice(0, max) }
    },
    close: async () => {
      state.closed = true
    },
  }
  return { connection, state, requests }
}

const backend_of = (handler = () => ({ ok: true, state: BUILTIN_SNAPSHOT }), options = {}) => {
  const fixture = make_connection(handler, options)
  const backend = create_service_backend({
    socket: '/tmp/dominux/audio.sock',
    connect: async () => fixture.connection,
    now: () => 0,
    ...(options.backend ?? {}),
  })
  return { backend, ...fixture }
}

const bad_rows = (model) =>
  model.sections.flatMap((entry) => entry.items).filter((entry) => entry.kind === 'label' && entry.tone === 'bad')

test('poll frames one JSON-lines snapshot request and adapts levels and defaults', async () => {
  const { backend, requests, state } = backend_of(() => ({ ok: true, state: BUILTIN_SNAPSHOT }), { split: true })
  assert.equal(await backend.open(), null)
  const snapshot = await backend.poll()
  assert.deepEqual(requests, [{ op: 'snapshot' }])
  assert.equal(snapshot.sink, 'alsa_output.dummy.analog-stereo')
  assert.equal(snapshot.source, 'alsa_input.dummy.analog-stereo')
  assert.deepEqual(snapshot.levels, { sink: [0.25, 0.5], source: [0.75, 1] })
  assert.equal(snapshot.devices.length, 1)
  assert.equal(snapshot.nodes.length, 3)
  assert.equal((await backend.readLevels()).sink[0], 0.25)
  const normalized = normalize_state(snapshot)
  assert.equal(normalized.devices[0].ports[1].direction, 'output')
  assert.equal(normalized.devices[0].profiles[0].available, 'yes')
  assert.equal(normalized.nodes.find((node) => node.id === 2000).percent, 50)
  assert.equal(await backend.close(), null)
  assert.equal(state.closed, true)
})

test('snapshot adaptation accepts aliases and clamps levels for the tray normalizer', async () => {
  const aliased = {
    default_sink: 'speaker',
    default_source: 'mic',
    levels: { sink: [0.1, 2], source: [-1, 0.4] },
    devices: [{
      id: '10',
      form_factor: 'headset',
      profile: '1',
      profiles: [{ index: '0', name: 'off', description: 'Off', available: 'yes' }],
      ports: [{
        index: '3',
        direction: 'output',
        name: 'Speakers',
        description: 'Speakers',
        available: 'no',
        active: true,
      }],
    }],
    nodes: [{
      id: '0',
      name: 'speaker',
      description: 'Speaker',
      class: 'Audio/Sink',
      volume: '0.125',
      mute: true,
      channels: '2',
      state: '3',
      device: '10',
    }],
  }
  const { backend } = backend_of(() => ({ ok: true, state: aliased }))
  const snapshot = await backend.poll()
  assert.equal(snapshot.sink, 'speaker')
  assert.equal(snapshot.source, 'mic')
  assert.deepEqual(snapshot.levels, { sink: [0.1, 1], source: [0, 0.4] })
  const state = normalize_state(snapshot)
  assert.equal(state.devices[0].form_factor, 'headset')
  assert.equal(state.devices[0].profile, 1)
  assert.equal(state.devices[0].profiles[0].available, 'yes')
  assert.equal(state.devices[0].ports[0].direction, 'output')
  assert.equal(state.devices[0].ports[0].available, 'no')
  assert.equal(state.nodes[0].percent, 50)
  assert.equal(state.nodes[0].mute, true)
  assert.equal(normalize_state(snapshot).sink, 'speaker')
})

test('actions map tray ids onto the builtin control request schema', async () => {
  const { backend, requests } = backend_of(() => ({ ok: true, state: BUILTIN_SNAPSHOT }))
  await backend.poll()
  assert.equal(await backend.set_default('alsa_output.dummy.analog-stereo', false), null)
  assert.equal(await backend.set_volume(0, 0.5), null)
  assert.equal(await backend.set_volume(2000, 0.125), null)
  assert.equal(await backend.set_mute(1000, true), null)
  assert.equal(await backend.set_profile(10, 0), null)
  assert.equal(await backend.set_port(10, 3), null)
  assert.equal(await backend.set_port(10, 0), null)
  assert.deepEqual(requests, [
    { op: 'snapshot' },
    { op: 'set_default', name: 'alsa_output.dummy.analog-stereo', source: false },
    { op: 'set_volume', kind: 'sink', name: 'alsa_output.dummy.analog-stereo', linear: 0.5 },
    { op: 'set_volume', kind: 'stream', index: 0, linear: 0.125 },
    { op: 'set_mute', kind: 'source', name: 'alsa_input.dummy.analog-stereo', mute: true },
    { op: 'set_profile', id: 10, profile: 0 },
    { op: 'set_port', id: 10, direction: 1, port: 3 },
    { op: 'set_port', id: 10, direction: 0, port: 0 },
  ])
})

test('snapshot push updates arrive as JSON lines and refresh cached levels', async () => {
  const pushed = { ...BUILTIN_SNAPSHOT, levels: { sink: [0.9, 0.8], source: [0.1, 0.2] } }
  const { backend, requests } = backend_of((request, state) => {
    if (request.op === 'snapshot') return { ok: true, state: BUILTIN_SNAPSHOT }
    if (request.op === 'set_mute') {
      state.push({ type: 'snapshot', state: pushed })
      return { ok: true }
    }
    return { ok: true }
  })
  await backend.poll()
  assert.equal(await backend.set_mute(0, true), null)
  assert.deepEqual(await backend.readLevels(), { sink: [0.9, 0.8], source: [0.1, 0.2] })
  assert.equal(requests.length, 2)
})

test('a missing socket degrades with Error values and retries with backoff', async () => {
  let now = 0
  let attempts = 0
  const connect = async () => {
    attempts += 1
    if (attempts <= 2) return new Error('ENOENT')
    return make_connection(() => ({ ok: true, state: BUILTIN_SNAPSHOT })).connection
  }
  const backend = create_service_backend({
    socket: '/tmp/dominux/audio.sock',
    connect,
    now: () => now,
    retry_ms: 100,
    max_retry_ms: 400,
  })
  const first = await backend.poll()
  assert.ok(first instanceof Error)
  assert.ok(first.message.includes('audio: service unavailable'))
  assert.ok(first.message.includes('ENOENT'))
  assert.equal(attempts, 1)
  assert.ok(await backend.poll() instanceof Error)
  assert.equal(attempts, 1)
  now = 99
  assert.ok(await backend.poll() instanceof Error)
  assert.equal(attempts, 1)
  now = 100
  const second = await backend.poll()
  assert.ok(second instanceof Error)
  assert.equal(attempts, 2)
  now = 299
  assert.ok(await backend.poll() instanceof Error)
  assert.equal(attempts, 2)
  now = 300
  const snapshot = await backend.poll()
  assert.equal(snapshot.sink, 'alsa_output.dummy.analog-stereo')
  assert.equal(attempts, 3)
})

test('a dropped service socket reports an Error, closes, and reconnects after backoff', async () => {
  let now = 0
  let connections = 0
  let first_state = null
  const connect = async () => {
    connections += 1
    if (connections === 1) {
      const made = make_connection((request, state) =>
        state.requests.length >= 2 ? DROP : { ok: true, state: BUILTIN_SNAPSHOT }
      )
      first_state = made.state
      return made.connection
    }
    return make_connection(() => ({ ok: true, state: BUILTIN_SNAPSHOT })).connection
  }
  const backend = create_service_backend({ socket: '/tmp/audio.sock', connect, now: () => now, retry_ms: 100 })
  assert.equal((await backend.poll()).sink, 'alsa_output.dummy.analog-stereo')
  const dropped = await backend.poll()
  assert.ok(dropped instanceof Error)
  assert.ok(dropped.message.includes('closed'))
  assert.equal(first_state.closed, true)
  assert.equal(connections, 1)
  assert.ok(await backend.poll() instanceof Error)
  assert.equal(connections, 1)
  now = 100
  const recovered = await backend.poll()
  assert.equal(recovered.sink, 'alsa_output.dummy.analog-stereo')
  assert.equal(connections, 2)
})

test('control error responses, malformed JSON and invalid actions become Error values', async () => {
  const responses = [
    { ok: false, error: 'audio target not found' },
    '{nope',
    { ok: true, state: BUILTIN_SNAPSHOT },
  ]
  let index = 0
  const { backend } = backend_of(() => responses[Math.min(index++, responses.length - 1)])
  const failed = await backend.poll()
  assert.ok(failed instanceof Error)
  assert.ok(failed.message.includes('audio target not found'))
  const malformed = await backend.poll()
  assert.ok(malformed instanceof Error)
  assert.ok(malformed.message.includes('invalid control JSON'))
  assert.equal((await backend.set_volume(9999, 0.5)) instanceof Error, true)
  assert.equal((await backend.set_port(9999, 0)) instanceof Error, true)
  assert.equal((await backend.set_mute(9999, true)) instanceof Error, true)
  assert.equal(await backend.close(), null)
})

test('the provider degrades to offline while the service is absent and recovers on retry', async () => {
  let now = 0
  let attempts = 0
  const connect = async () => {
    attempts += 1
    if (attempts === 1) return new Error('connect failed')
    return make_connection(() => ({ ok: true, state: BUILTIN_SNAPSHOT })).connection
  }
  const backend = create_service_backend({
    socket: '/tmp/audio.sock',
    connect,
    now: () => now,
    retry_ms: 100,
  })
  const provider = create_audio({ backend })
  await provider.refresh(1000)
  assert.equal(provider.element().text, '󰖁')
  assert.equal(provider.element().tone, 'dim')
  assert.ok(provider.element().title.includes('audio: service unavailable'))
  assert.equal(provider.menu().footer, undefined)
  assert.equal(bad_rows(provider.menu()).length, 1)
  now = 100
  await provider.refresh(2000)
  assert.equal(provider.element().text, '󰕾')
  assert.equal(provider.element().tone, 'text')
  assert.deepEqual(provider.element().levels, { sink: [0.25, 0.5], source: [0.75, 1] })
  assert.equal(bad_rows(provider.menu()).length, 0)
})

test('unknown actions return false and a sunk service degrades the provider without throwing', async () => {
  let now = 0
  let connections = 0
  let snapshots = 0
  const connect = async () => {
    connections += 1
    return make_connection((request) => {
      if (request.op === 'snapshot') {
        snapshots += 1
        if (connections === 1 && snapshots >= 2) return DROP
      }
      return { ok: true, state: BUILTIN_SNAPSHOT }
    }).connection
  }
  const backend = create_service_backend({ socket: '/tmp/audio.sock', connect, now: () => now, retry_ms: 100 })
  const provider = create_audio({ backend })
  await provider.refresh(1000)
  assert.equal(await provider.act('audio:bogus'), false)
  assert.equal(await provider.act('audio:sink:0'), true)
  await provider.refresh(2000)
  assert.equal(provider.element().text, '󰖁')
  assert.equal(provider.element().tone, 'dim')
  assert.equal(provider.menu().footer, undefined)
  now = 100
  await provider.refresh(3000)
  assert.equal(provider.element().text, '󰕾')
})

test('snapshot pushes notify change listeners so providers can force a refresh', async () => {
  const pushed = { ...BUILTIN_SNAPSHOT, levels: { sink: [0.8, 0.7], source: [0.2, 0.3] } }
  const events = []
  const { backend, state } = backend_of((request) => {
    if (request.op === 'set_mute') {
      state.push({ type: 'snapshot', state: pushed })
      return { ok: true }
    }
    return { ok: true, state: BUILTIN_SNAPSHOT }
  })
  const seen = []
  const off = backend.on_change((snapshot) => seen.push(snapshot))
  await backend.poll()
  assert.equal(await backend.set_mute(0, true), null)
  assert.equal(seen.length, 1)
  assert.deepEqual(seen[0].levels, { sink: [0.8, 0.7], source: [0.2, 0.3] })
  assert.deepEqual(await backend.readLevels(), { sink: [0.8, 0.7], source: [0.2, 0.3] })
  off()
  state.push({ type: 'snapshot', state: pushed })
  await Promise.resolve()
  assert.equal(seen.length, 1, 'unsubscribed listeners are not called')
})

test('the backend skips a periodic snapshot while an action is in flight', async () => {
  let now = 0
  const fixture = make_connection(() => ({ ok: true, state: BUILTIN_SNAPSHOT }))
  const backend = create_service_backend({
    socket: '/tmp/audio.sock',
    connect: async () => fixture.connection,
    now: () => now,
  })
  await backend.poll()
  const before = fixture.requests.length
  let release = null
  const original_send = fixture.connection.send
  fixture.connection.send = async (bytes) => {
    const request = JSON.parse(decoder.decode(bytes).replace(/\n$/, ''))
    if (request.op === 'set_mute') {
      fixture.requests.push(request)
      await new Promise((resolve) => {
        release = resolve
      })
      fixture.state.push({ ok: true })
      return bytes.length
    }
    return original_send(bytes)
  }
  const acting = backend.set_mute(0, true)
  for (let step = 0; step < 12; step += 1) await Promise.resolve()
  assert.equal(typeof release, 'function', 'the action reached the socket')
  const snapshot = await backend.poll()
  assert.equal(fixture.requests.length, before + 1, 'no periodic snapshot was queued behind the action')
  assert.equal(snapshot.sink, 'alsa_output.dummy.analog-stereo')
  release()
  assert.equal(await acting, null)
})

test('high-priority action requests are sent ahead of queued snapshots', async () => {
  const fixture = make_connection(() => ({ ok: true }))
  const client = create_control_client({
    path: '/tmp/audio.sock',
    connect: async () => fixture.connection,
  })
  assert.equal(await client.open(), null)
  const snapshot = client.request('snapshot')
  const action = client.request('set_mute', { mute: true }, { priority: 'high' })
  await Promise.all([snapshot, action])
  assert.deepEqual(fixture.requests.map((request) => request.op), ['set_mute', 'snapshot'])
  await client.close()
})
