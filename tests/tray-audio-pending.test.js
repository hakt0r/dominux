// tray audio pending/optimistic model — optimistic state is visible before a
// slow backend settles, dead replies cannot overwrite newer desired values,
// volume slider updates coalesce per node and refresh snapshots keep overlays.

import { assert, test } from 'test:runner'
import { create_audio } from '../src/tray/audio/index.js'
import { volume_of } from '../src/tray/audio/scale.js'
import { create_host } from '../src/tray/host.js'
import { create_menu_proxy } from '../src/tray/menu-proxy.js'
import { create_registry } from '../src/tray/registry.js'
import { fake_popup, kind_calls } from './tray-host-helpers.js'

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
    ],
    ports: [
      { index: 0, direction: 1, device: 0, name: '[Out] HDMI1', description: 'HDMI 1', available: 2, active: false },
      { index: 3, direction: 1, device: 0, name: '[Out] Speaker', description: 'Speaker', available: 2, active: true },
    ],
  }],
  nodes: [
    { id: 63, name: 'speaker', description: 'Speaker', class: 'Audio/Sink', volume: 0.0688, mute: false, device: 10 },
    { id: 61, name: 'hdmi', description: 'HDMI', class: 'Audio/Sink', volume: 1, mute: true, device: 10 },
    { id: 65, name: 'mic', description: 'Mic', class: 'Audio/Source', volume: 0.729, mute: false, device: 10 },
    { id: 70, name: 'firefox', description: 'Firefox', class: 'Stream/Output/Audio', app: 'Firefox', media: 'Video', volume: 0.125, device: 10 },
  ],
}
const rows = (model) => model.sections.flatMap((entry) => entry.items)
const row_of = (model, action) =>
  rows(model).find((entry) => entry.action === action || entry.icon_action === action) ?? null
const slider_of = (model, action) =>
  rows(model).find((entry) => entry.kind === 'slider' && entry.action === action) ?? null
const failure_of = (model) => rows(model).find((entry) => entry.kind === 'label' && entry.tone === 'bad') ?? null
const deferred = () => {
  let resolve = null
  const promise = new Promise((done) => {
    resolve = done
  })
  return { promise, resolve }
}
const flush = async (rounds = 32) => {
  for (let step = 0; step < rounds; step += 1) await Promise.resolve()
}

const mock_backend = (snapshot = SNAPSHOT) => {
  const calls = []
  const gates = new Map()
  const listeners = new Set()
  let current = snapshot
  const record = (label, ...args) => calls.push([label, ...args])
  const defer = (label) => {
    const gate = deferred()
    if (!gates.has(label)) gates.set(label, [])
    gates.get(label).push(gate)
    return gate
  }
  const wait = (label) => {
    const queue = gates.get(label)
    return queue !== undefined && queue.length > 0 ? queue.shift().promise : Promise.resolve(null)
  }
  const backend = {
    open: async () => null,
    poll: () => {
      record('poll')
      return Promise.resolve(current)
    },
    reconcile: async () => null,
    readLevels: async () => null,
    close: async () => null,
    on_change(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    set_default: (name, source) => {
      record('default', name, source)
      return wait('default')
    },
    set_volume: (id, linear) => {
      record('volume', id, linear)
      return wait('volume')
    },
    set_mute: (id, mute) => {
      record('mute', id, mute)
      return wait('mute')
    },
    set_profile: (id, profile) => {
      record('profile', id, profile)
      return wait('profile')
    },
    set_port: (id, index) => {
      record('port', id, index)
      return wait('port')
    },
  }
  return {
    backend,
    calls,
    defer,
    emit: (next) => {
      current = next
      for (const listener of [...listeners]) listener(next)
    },
  }
}
const provider_of = async () => {
  const mock = mock_backend()
  const provider = create_audio({ backend: mock.backend })
  await provider.refresh(1000)
  mock.calls.length = 0
  return { provider, ...mock }
}
const called = (calls, label) => calls.filter((entry) => entry[0] === label)

test('pending mute is optimistic and marked before the backend resolves', async () => {
  const { provider, calls, defer } = await provider_of()
  const gate = defer('mute')
  const changes = []
  provider.on_change(() => changes.push(1))
  const acted = provider.act('audio:mute')
  const row = row_of(provider.menu(), 'audio:mute')
  assert.equal(row.checked, true, 'mute flips optimistically')
  assert.equal(row.pending, true, 'the affected slider row is pending')
  assert.equal(provider.element().tone, 'dim')
  await flush()
  assert.equal(called(calls, 'mute').length, 1)
  assert.ok(changes.length >= 1, 'the provider announces optimistic changes')
  gate.resolve(null)
  assert.equal(await acted, true)
  const done = row_of(provider.menu(), 'audio:mute')
  assert.equal(done.checked, true)
  assert.equal(done.pending, undefined, 'completion clears pending')
})

test('default sink, profile and port apply optimistic overlays and pending rows', async () => {
  const { provider, defer } = await provider_of()
  const sink_gate = defer('default')
  const sink_act = provider.act('audio:sink:61')
  assert.equal(slider_of(provider.menu(), 'audio:volume-set').label, 'HDMI')
  assert.equal(slider_of(provider.menu(), 'audio:volume-set').pending, true)
  await provider.act('audio:devices')
  const sink_row = row_of(provider.menu(), 'audio:sink:61')
  assert.equal(sink_row.checked, true)
  assert.equal(sink_row.pending, true)
  sink_gate.resolve(null)
  assert.equal(await sink_act, true)
  assert.equal(row_of(provider.menu(), 'audio:sink:61').pending, undefined)

  await provider.act('audio:collapse')
  const profile_gate = defer('profile')
  const profile_act = provider.act('audio:profile:10:0')
  await provider.act('audio:devices')
  await provider.act('audio:more-device:63')
  await provider.act('audio:device-profiles:63')
  const profile_row = row_of(provider.menu(), 'audio:profile:10:0')
  assert.equal(profile_row.checked, true, 'profile choice is optimistic')
  assert.equal(profile_row.pending, true)
  profile_gate.resolve(null)
  assert.equal(await profile_act, true)
  assert.equal(row_of(provider.menu(), 'audio:profile:10:0').pending, undefined)

  await provider.act('audio:back')
  const port_gate = defer('port')
  const port_act = provider.act('audio:port:10:0')
  await provider.act('audio:device-ports:63')
  const pending_port = row_of(provider.menu(), 'audio:port:10:0')
  assert.ok(pending_port !== null, 'the desired port stays visible while pending')
  assert.equal(pending_port.checked, true)
  assert.equal(pending_port.pending, true)
  port_gate.resolve(null)
  assert.equal(await port_act, true)
  assert.equal(row_of(provider.menu(), 'audio:port:10:0'), null, 'the chosen port leaves the inactive list')
})

test('volume updates coalesce to one in-flight request and send the latest percent', async () => {
  const { provider, calls, defer } = await provider_of()
  const first = defer('volume')
  const started = provider.act('audio:volume-set:20')
  await flush()
  assert.equal(called(calls, 'volume').length, 1)
  assert.ok(Math.abs(called(calls, 'volume')[0][2] - volume_of(20)) < 1e-9)
  const middle = provider.act('audio:volume-set:70')
  const latest = provider.act('audio:volume-set:50')
  const slider = slider_of(provider.menu(), 'audio:volume-set')
  assert.equal(slider.value, 0.5, 'the newest optimism is visible')
  assert.equal(slider.pending, true)
  assert.equal(called(calls, 'volume').length, 1, 'at most one set_volume is in flight')
  first.resolve(null)
  await Promise.all([started, middle, latest])
  const volumes = called(calls, 'volume')
  assert.equal(volumes.length, 2, 'only the latest queued percent is sent')
  assert.ok(Math.abs(volumes[1][2] - volume_of(50)) < 1e-9)
  assert.equal(slider_of(provider.menu(), 'audio:volume-set').value, 0.5)
  assert.equal(slider_of(provider.menu(), 'audio:volume-set').pending, undefined)
})

test('refresh and backend pushes do not overwrite a pending optimistic value', async () => {
  const { provider, calls, defer, emit } = await provider_of()
  const gate = defer('mute')
  const acted = provider.act('audio:mute')
  await flush()
  const polls = called(calls, 'poll').length
  await provider.refresh(2000)
  assert.equal(called(calls, 'poll').length, polls, 'snapshot polling skips while an action is pending')
  assert.equal(row_of(provider.menu(), 'audio:mute').checked, true)
  assert.equal(row_of(provider.menu(), 'audio:mute').pending, true)
  emit({ ...SNAPSHOT, nodes: SNAPSHOT.nodes.map((node) => node.id === 63 ? { ...node, mute: false, volume: 0.027 } : node) })
  assert.equal(row_of(provider.menu(), 'audio:mute').checked, true, 'pending overlay survives a push snapshot')
  assert.equal(row_of(provider.menu(), 'audio:mute').pending, true)
  gate.resolve(new Error('permission denied'))
  assert.equal(await acted, false)
  assert.equal(row_of(provider.menu(), 'audio:mute').checked, false, 'the failed latest action rolls back')
  assert.equal(row_of(provider.menu(), 'audio:mute').pending, undefined)
  assert.equal(failure_of(provider.menu()).label, 'permission denied')
})

test('a stale reply cannot overwrite a newer optimistic action or its rollback', async () => {
  const { provider, defer } = await provider_of()
  const first = defer('mute')
  const second = defer('mute')
  const first_act = provider.act('audio:mute')
  await flush()
  const second_act = provider.act('audio:mute')
  assert.equal(row_of(provider.menu(), 'audio:mute').checked, false, 'the second toggle wins optimistically')
  assert.equal(row_of(provider.menu(), 'audio:mute').pending, true)
  first.resolve(null)
  await flush()
  assert.equal(row_of(provider.menu(), 'audio:mute').checked, false, 'the older success did not overwrite')
  assert.equal(row_of(provider.menu(), 'audio:mute').pending, true)
  second.resolve(new Error('busy'))
  assert.equal(await second_act, false)
  assert.equal(await first_act, true)
  assert.equal(row_of(provider.menu(), 'audio:mute').checked, true, 'rollback returns to the last committed value')
  assert.equal(failure_of(provider.menu()).label, 'busy')
})

test('a stale failure is ignored after a newer success', async () => {
  const { provider, defer } = await provider_of()
  const first = defer('mute')
  const second = defer('mute')
  const first_act = provider.act('audio:mute')
  await flush()
  const second_act = provider.act('audio:mute')
  second.resolve(null)
  assert.equal(await second_act, true)
  assert.equal(row_of(provider.menu(), 'audio:mute').checked, false)
  first.resolve(new Error('stale failure'))
  assert.equal(await first_act, false)
  assert.equal(failure_of(provider.menu()), null, 'the stale failure does not surface')
  assert.equal(row_of(provider.menu(), 'audio:mute').checked, false)
})

test('a failed action rolls back and the next success clears the inline error', async () => {
  const { provider, defer } = await provider_of()
  const failing = defer('mute')
  const failed = provider.act('audio:mute')
  failing.resolve(new Error('device busy'))
  assert.equal(await failed, false)
  assert.equal(row_of(provider.menu(), 'audio:mute').checked, false)
  assert.equal(failure_of(provider.menu()).label, 'device busy')
  const succeeding = defer('mute')
  const succeeded = provider.act('audio:mute')
  assert.equal(row_of(provider.menu(), 'audio:mute').checked, true)
  succeeding.resolve(null)
  assert.equal(await succeeded, true)
  assert.equal(failure_of(provider.menu()), null, 'success clears the stale action error')
  assert.equal(row_of(provider.menu(), 'audio:mute').checked, true)
})

test('expansion and navigation stay synchronous and never touch the backend', async () => {
  const { provider, calls } = await provider_of()
  const acted = provider.act('audio:devices')
  assert.equal(row_of(provider.menu(), 'audio:sink:63').kind, 'radio')
  assert.equal(called(calls, 'volume').length, 0)
  assert.equal(called(calls, 'mute').length, 0)
  assert.equal(called(calls, 'default').length, 0)
  assert.equal(await acted, true)
  await provider.act('audio:collapse')
  assert.equal(row_of(provider.menu(), 'audio:devices') !== null, true)
  assert.equal(calls.length, 0, 'expansion made no backend call')
})

test('host renders pending rows while a slow action runs and accepts a distinct action', async () => {
  const { provider, defer } = await provider_of()
  const registry = create_registry([provider])
  const proxy = create_menu_proxy({ registry, sni_menus: new Map(), watcher_of: () => null })
  const popup = fake_popup()
  const host = create_host({ registry: proxy, popup })
  await host.open('audio', 40, 24)
  const mute_gate = defer('mute')
  const volume_gate = defer('volume')
  popup.inbox.push({ type: 'action', action: 'audio:mute', menu: 'audio', action_id: 'mute-1' })
  await host.poll()
  await flush(64)
  const pending_update = kind_calls(popup, 'update').at(-1)?.[1] ?? ''
  assert.ok(pending_update.includes('data-action="audio:mute"'), 'the optimistic menu rendered')
  assert.ok(pending_update.includes('aria-busy="true"'), 'the pending row is visible')
  popup.inbox.push({ type: 'action', action: 'audio:volume-set:55', menu: 'audio', action_id: 'volume-1' })
  await host.poll()
  await flush(64)
  const after_volume = kind_calls(popup, 'update').at(-1)?.[1] ?? ''
  assert.ok(after_volume.includes('55%'), 'a second distinct action was accepted while mute is still slow')
  mute_gate.resolve(null)
  volume_gate.resolve(new Error('volume failed'))
  await flush(96)
  await host.poll()
  await flush(96)
  const updates = kind_calls(popup, 'update')
  const final = updates.at(-1)?.[1] ?? ''
  assert.ok(final.includes('volume failed'), 'the failed action error is rendered')
  assert.equal(final.includes('aria-busy="true"'), false, 'pending cleared after settlement')
  assert.equal(provider.menu().sections.some((entry) => entry.items.some((item) => item.pending === true)), false)
  await host.close()
})
