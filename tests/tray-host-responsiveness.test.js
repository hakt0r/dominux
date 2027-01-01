// tray-host — responsiveness regressions: slow actions never block polling or
// writes, clicks from the displayed document survive an in-flight rerender,
// duplicate action ids collapse, scroll is retained, and stale completions are
// preempted by dismiss/open.

import { assert, test } from 'test:runner'
import { create_host } from '../src/tray/host.js'
import { item, menu, section } from '../src/tray/provider.js'
import { fake_popup, host_of, kind_calls, net_model } from './tray-host-helpers.js'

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

const model_of = (title) =>
  menu({
    title,
    sections: [section('', [item({ kind: 'toggle', action: 'toggle', label: 'Toggle', checked: false })])],
  })

test('host.poll does not wait for a slow action and still processes geometry', async () => {
  const gate = deferred()
  let title = 'Network 1'
  let started = false
  const registry = {
    menu: () => model_of(title),
    act: async () => {
      started = true
      await gate.promise
      title = 'Network 2'
    },
  }
  const popup = fake_popup()
  const host = create_host({ registry, popup })
  await host.open('net', 40, 24)
  const moves = kind_calls(popup, 'move').length
  popup.inbox.push({ type: 'action', action: 'toggle', menu: 'net', action_id: 'slow-1' })
  const message = await host.poll()
  assert.equal(message.type, 'action')
  assert.equal(started, true, 'the provider action was started')
  assert.equal(kind_calls(popup, 'update').length, 0, 'the slow action has not rerendered yet')
  popup.inbox.push({ type: 'size', seq: host.seq, width: 320, height: 180 })
  await host.poll()
  assert.equal(kind_calls(popup, 'move').length, moves + 1, 'geometry still settles while the action runs')
  assert.equal(kind_calls(popup, 'update').length, 0)
  gate.resolve(true)
  await flush()
  const updates = kind_calls(popup, 'update')
  assert.ok(updates.length >= 1)
  assert.ok(updates.at(-1)[1].includes('Network 2'))
})

test('a click during an in-flight document update is accepted', async () => {
  const started = deferred()
  const release = deferred()
  const seen = []
  let listener = null
  let title = 'Network 1'
  const registry = {
    menu: () => model_of(title),
    act: async (id, action) => seen.push(`${id}:${action}`),
    on_change: (handler) => {
      listener = handler
      return () => {}
    },
  }
  const inbox = []
  const calls = []
  const popup = {
    calls,
    inbox,
    async open() {
      return {
        async update(document) {
          calls.push(['update', document])
          if (document.includes('Network 2')) {
            started.resolve(true)
            await release.promise
          }
          return true
        },
        async move() {
          return true
        },
        async poll() {
          return inbox.shift() ?? null
        },
        async close() {
          return true
        },
      }
    },
    async prefetch() {
      return true
    },
  }
  const host = create_host({ registry, popup })
  await host.open('net', 40, 24)
  const displayed_seq = host.seq
  title = 'Network 2'
  listener()
  await started.promise
  assert.equal(host.seq, displayed_seq + 1, 'the new document sequence was already committed')
  inbox.push({
    type: 'action',
    action: 'toggle',
    menu: 'net',
    seq: displayed_seq,
    action_id: 'during-rerender',
  })
  await host.poll()
  assert.deepEqual(seen, ['net:toggle'], 'the click from the displayed menu was not dropped')
  release.resolve(true)
  await flush()
  assert.equal(host.open_id, 'net')
})

test('duplicate action ids are suppressed', async () => {
  const seen = []
  const registry = {
    menu: () => net_model(),
    act: async (id, action) => seen.push(`${id}:${action}`),
  }
  const popup = fake_popup()
  const host = create_host({ registry, popup })
  await host.open('net', 40, 24)
  popup.inbox.push({ type: 'action', action: 'toggle', menu: 'net', action_id: 'duplicate' })
  popup.inbox.push({ type: 'action', action: 'toggle', menu: 'net', action_id: 'duplicate' })
  await host.poll()
  await host.poll()
  assert.deepEqual(seen, ['net:toggle'])
})

test('scroll is retained for the next rendered document and stale sizes are dropped', async () => {
  const popup = fake_popup()
  let title = 'Network 1'
  const registry = {
    menu: () => menu({ title, sections: [section('', [item({ kind: 'toggle', action: 'toggle', label: 'Toggle' })])] }),
    act: async () => {
      title = 'Network 2'
    },
  }
  const host = create_host({ registry, popup })
  await host.open('net', 40, 24)
  popup.inbox.push({ type: 'scroll', menu: 'net', top: 180, max: 600 })
  await host.poll()
  const displayed_seq = host.seq
  popup.inbox.push({ type: 'action', action: 'toggle', menu: 'net', action_id: 'scroll-action' })
  await host.poll()
  await flush()
  const update = kind_calls(popup, 'update').at(-1)[1]
  assert.ok(update.includes('window.__dominux_scroll_top=180'))
  assert.ok(update.includes('window.__dominux_menu="net"'))
  assert.ok(update.includes('Network 2'))
  const moves = kind_calls(popup, 'move').length
  popup.inbox.push({ type: 'size', seq: displayed_seq, width: 320, height: 100 })
  await host.poll()
  assert.equal(kind_calls(popup, 'move').length, moves, 'a stale document cannot resize the menu')
  popup.inbox.push({ type: 'size', seq: host.seq, width: 320, height: 100 })
  await host.poll()
  assert.equal(kind_calls(popup, 'move').length, moves + 1)
})

test('dismiss preempts a slow action so it cannot render afterwards', async () => {
  const gate = deferred()
  const registry = {
    menu: () => net_model(),
    act: async () => {
      await gate.promise
    },
  }
  const popup = fake_popup()
  const host = create_host({ registry, popup })
  await host.open('net', 40, 24)
  popup.inbox.push({ type: 'action', action: 'toggle', menu: 'net', action_id: 'preempt-dismiss' })
  await host.poll()
  popup.inbox.push({ type: 'dismiss', menu: 'net' })
  await host.poll()
  assert.equal(host.open_id, null)
  const updates = kind_calls(popup, 'update').length
  gate.resolve(true)
  await flush()
  assert.equal(host.open_id, null)
  assert.equal(kind_calls(popup, 'update').length, updates, 'the stale action did not render after dismiss')
})

test('a stale action completion cannot render into a newly opened menu', async () => {
  const gate = deferred()
  const registry = {
    menu: (id) => (id === 'net' ? model_of('Network') : model_of('Bluetooth')),
    act: async () => {
      await gate.promise
    },
  }
  const popup = fake_popup()
  const host = create_host({ registry, popup })
  await host.open('net', 40, 24)
  popup.inbox.push({ type: 'action', action: 'toggle', menu: 'net', action_id: 'preempt-open' })
  await host.poll()
  await host.open('bt', 40, 24)
  const updates = kind_calls(popup, 'update')
  const count = updates.length
  assert.ok(updates.at(-1)[1].includes('<title>Bluetooth</title>'))
  gate.resolve(true)
  await flush()
  assert.equal(host.open_id, 'bt')
  assert.equal(kind_calls(popup, 'update').length, count)
  assert.ok(kind_calls(popup, 'update').at(-1)[1].includes('<title>Bluetooth</title>'))
})
