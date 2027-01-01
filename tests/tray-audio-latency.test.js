// tray audio responsiveness — high-priority actions do not wait behind a slow
// snapshot, and stale polls/pushes cannot overwrite committed optimistic state.

import { assert, test } from 'test:runner'
import { create_service_backend } from '../src/tray/audio/backend_service.js'
import { create_control_client } from '../src/tray/audio/service_socket.js'
import { create_audio } from '../src/tray/audio/index.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const DROP = Symbol('drop')
const SNAPSHOT = {
  sink: 'speaker',
  source: 'mic',
  levels: { sink: [0.25, 0.5], source: [0.75, 1] },
  devices: [{
    id: 10,
    name: 'alsa_card',
    description: 'Card',
    class: 'Audio/Device',
    formFactor: 'speaker',
    profile: 1,
    profiles: [{ index: 0, name: 'off', description: 'Off', available: 2 }, {
      index: 1,
      name: 'analog-stereo',
      description: 'Analog Stereo',
      available: 2,
    }],
    ports: [],
  }],
  nodes: [
    {
      id: 0,
      name: 'speaker',
      description: 'Speaker',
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
      name: 'mic',
      description: 'Mic',
      class: 'Audio/Source',
      app: '',
      media: '',
      volume: 1,
      mute: false,
      channels: 2,
      state: 3,
      device: 10,
    },
  ],
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const flush = async (rounds = 32) => {
  for (let step = 0; step < rounds; step += 1) await Promise.resolve()
}
const rows = (model) => model.sections.flatMap((entry) => entry.items)
const row_of = (model, action) =>
  rows(model).find((entry) => entry.action === action || entry.icon_action === action) ?? null
const with_mute = (mute) => ({
  ...SNAPSHOT,
  nodes: SNAPSHOT.nodes.map((node) => node.id === 0 ? { ...node, mute } : node),
})

const make_connection = (handler) => {
  const chunks = []
  const requests = []
  const waiters = []
  const state = { requests, closed: false, ended: false }
  const wake = () => {
    while (waiters.length > 0 && (chunks.length > 0 || state.closed || state.ended)) waiters.shift()()
  }
  const enqueue = (response) => {
    if (response === DROP) {
      state.ended = true
      chunks.push({ eof: true })
      wake()
      return
    }
    const text = typeof response === 'string' ? response : JSON.stringify(response)
    chunks.push(encoder.encode(`${text}\n`))
    wake()
  }
  const wait_chunk = (timeout) => new Promise((resolve, reject) => {
    if (chunks.length > 0 || state.closed || state.ended) return resolve()
    let timer = 0
    const ready = () => {
      clearTimeout(timer)
      resolve()
    }
    waiters.push(ready)
    timer = setTimeout(() => {
      const at = waiters.indexOf(ready)
      if (at >= 0) waiters.splice(at, 1)
      const error = new Error('audio: control request timed out')
      error.name = 'TimeoutError'
      error.code = 'ETIMEDOUT'
      reject(error)
    }, Math.max(1, timeout ?? 5000))
  })
  const connection = {
    sendmsg: async (bytes) => {
      if (state.closed || state.ended) return new Error('audio: control connection closed')
      const request = JSON.parse(decoder.decode(bytes).replace(/\n$/, ''))
      requests.push(request)
      const response = handler(request, state)
      if (response !== null && response !== undefined && typeof response.then === 'function') {
        response.then((value) => {
          if (value !== null && value !== undefined && !state.closed) enqueue(value)
        })
      } else if (response !== null && response !== undefined) enqueue(response)
      return bytes.length
    },
    recvmsg: async ({ timeout } = {}) => {
      await wait_chunk(timeout)
      if (chunks.length === 0) return state.ended || state.closed ? null : { data: new Uint8Array(0), fds: [] }
      const next = chunks.shift()
      if (next.eof === true) return null
      return { data: next, fds: [] }
    },
    close: async () => {
      state.closed = true
      wake()
    },
  }
  return { connection, state, requests }
}

test('a high-priority mute completes while a normal snapshot is in flight', async () => {
  let snapshot_count = 0
  let release_snapshot = null
  const connections = []
  const connect = async () => {
    const made = make_connection((request) => {
      if (request.op === 'snapshot') {
        snapshot_count += 1
        if (snapshot_count === 1) return { ok: true, state: SNAPSHOT }
        return new Promise((resolve) => {
          release_snapshot = () => resolve({ ok: true, state: SNAPSHOT })
        })
      }
      if (request.op === 'set_mute') return { ok: true, state: with_mute(true) }
      return { ok: true }
    })
    connections.push(made)
    return made.connection
  }
  const backend = create_service_backend({ socket: '/tmp/audio.sock', connect, now: () => 0, timeout_ms: 2000 })
  assert.equal((await backend.poll()).sink, SNAPSHOT.sink)
  const snapshot_pending = backend.poll()
  await sleep(5)
  assert.equal(snapshot_count, 2)
  assert.equal(typeof release_snapshot, 'function', 'the second snapshot is in flight')
  const muted = await Promise.race([
    backend.set_mute(0, true),
    sleep(100).then(() => new Error('mute waited for the snapshot')),
  ])
  assert.equal(muted, null)
  assert.equal(connections.length, 2, 'the action used its own control connection')
  assert.deepEqual(connections[1].requests.map((request) => request.op), ['set_mute'])
  release_snapshot()
  assert.equal((await snapshot_pending).sink, SNAPSHOT.sink)
  await backend.close()
})

test('control client routes high-priority requests onto a second lane while a snapshot is in flight', async () => {
  let release_snapshot = null
  const connections = []
  const connect = async () => {
    const made = make_connection((request) => {
      if (request.op === 'snapshot') {
        return new Promise((resolve) => {
          release_snapshot = () => resolve({ ok: true, state: SNAPSHOT })
        })
      }
      return { ok: true }
    })
    connections.push(made)
    return made.connection
  }
  const client = create_control_client({ path: '/tmp/audio.sock', connect })
  assert.equal(await client.open(), null)
  const snapshot = client.request('snapshot')
  await sleep(5)
  assert.deepEqual(connections[0].requests.map((request) => request.op), ['snapshot'])
  const action = await Promise.race([
    client.request('set_mute', { mute: true }, { priority: 'high' }),
    sleep(100).then(() => new Error('action waited for the snapshot')),
  ])
  assert.deepEqual(action, { ok: true })
  assert.equal(connections.length, 2)
  assert.deepEqual(connections[1].requests.map((request) => request.op), ['set_mute'])
  release_snapshot()
  await snapshot
  await client.close()
})

const provider_with_deferred_poll = async () => {
  let polls = 0
  let release_poll = null
  const listeners = new Set()
  const backend = {
    open: async () => null,
    poll: () => {
      polls += 1
      if (polls === 1) return Promise.resolve(SNAPSHOT)
      return new Promise((resolve) => {
        release_poll = resolve
      })
    },
    reconcile: async () => null,
    readLevels: async () => null,
    close: async () => null,
    on_change(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set_default: async () => null,
    set_volume: async () => null,
    set_mute: async () => null,
    set_profile: async () => null,
    set_port: async () => null,
  }
  const provider = create_audio({ backend })
  await provider.refresh(1000)
  return {
    provider,
    release: (snapshot) => {
      const done = release_poll
      release_poll = null
      done(snapshot)
    },
    has_release: () => typeof release_poll === 'function',
    emit: (snapshot) => {
      for (const listener of [...listeners]) listener(snapshot)
    },
  }
}

test('an in-flight poll started before an action cannot overwrite the committed action', async () => {
  const { provider, release, has_release } = await provider_with_deferred_poll()
  const refreshing = provider.refresh(5000)
  await flush()
  assert.equal(has_release(), true, 'the slow poll is in flight')
  assert.equal(await provider.act('audio:mute'), true)
  assert.equal(row_of(provider.menu(), 'audio:mute').checked, true)
  release(with_mute(false))
  await refreshing
  await flush()
  assert.equal(row_of(provider.menu(), 'audio:mute').checked, true, 'the stale poll was discarded')
})

test('an empty first snapshot triggers an early poll instead of waiting for the full interval', async () => {
  const empty = { sink: '', source: '', levels: null, devices: [], nodes: [] }
  let polls = 0
  const backend = {
    poll: async () => {
      polls += 1
      return polls === 1 ? empty : SNAPSHOT
    },
    reconcile: async () => null,
    readLevels: async () => null,
    close: async () => null,
    set_default: async () => null,
    set_volume: async () => null,
    set_mute: async () => null,
    set_profile: async () => null,
    set_port: async () => null,
  }
  const provider = create_audio({ backend })
  await provider.refresh(1000)
  assert.equal(polls, 1)
  assert.equal(provider.element().title, 'No audio device')
  await provider.refresh(1250)
  assert.equal(polls, 2, 'the empty snapshot kept the provider dirty')
  assert.equal(provider.menu().subtitle, 'Speaker · 79%')
  await provider.refresh(1300)
  assert.equal(polls, 2, 'a populated snapshot clears the dirty retry')
})

test('a stale push arriving after an action commit cannot overwrite the optimistic state', async () => {
  const { provider, emit } = await provider_with_deferred_poll()
  assert.equal(await provider.act('audio:mute'), true)
  assert.equal(row_of(provider.menu(), 'audio:mute').checked, true)
  emit(with_mute(false))
  await flush()
  assert.equal(row_of(provider.menu(), 'audio:mute').checked, true, 'committed state survives the stale push')
  assert.equal(provider.menu().sections.some((entry) => entry.items.some((item) => item.pending === true)), false)
})
