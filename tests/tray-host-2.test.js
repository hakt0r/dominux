// tray-host — the scaled menu geometry and the host's prefetch contract. A fake
// registry and a fake popup stand in for the daemon and WebKit.

import { assert, test } from 'test:runner'
import { create_host } from '../src/tray/host.js'
import { menu } from '../src/tray/provider.js'
import { bt_model, fake_popup, fake_registry, host_of, kind_calls, net_model, with_title } from './tray-host-helpers.js'

test('a popup without prefetch still opens', async () => {
  const popup = {
    async open() {
      return {
        async update() {
          return true
        },
        async move() {
          return true
        },
        async poll() {
          return null
        },
        async close() {
          return true
        },
      }
    },
  }
  const host = host_of(popup)
  assert.equal(await host.open('net', 40, 24), 'net')
})

test('a top panel opens its menu under itself on that output', async () => {
  const popup = fake_popup()
  const host = create_host({
    registry: fake_registry(),
    popup,
    milli: 1000,
    anchor: { width: 1680, height: 24, y: 0, outputHeight: 1050, position: 'top' },
    screen: { width: 3600, height: 1050 },
  })
  await host.open('net', 2000, 12)
  const box = kind_calls(popup, 'open')[0][1]
  assert.equal(box.x, 2000 - 14)
  assert.equal(box.y, 24)
})

test('a slow provider refresh never blocks the menu from opening', async () => {
  let release = null
  const pending = new Promise((resolve) => {
    release = resolve
  })
  const registry = {
    menu: () => net_model(),
    refresh_one: () => pending,
    act: async () => true,
  }
  const popup = fake_popup()
  const host = create_host({ registry, popup })
  assert.equal(await host.open('net', 40, 24), 'net')
  assert.equal(kind_calls(popup, 'open').length, 1)
  release(true)
  await host.close()
})

test('a background refresh re-renders the open menu only when its model changed', async () => {
  let version = 1
  let release = null
  const pending = new Promise((resolve) => {
    release = resolve
  })
  const pushed = []
  const registry = {
    menu: (id) => (id === 'net' ? with_title(net_model(), `Network ${version}`) : null),
    refresh_one: () => {
      pushed.push(version)
      return pending
    },
    act: async () => true,
  }
  const popup = fake_popup()
  const host = create_host({ registry, popup })
  await host.open('net', 40, 24)
  assert.ok(kind_calls(popup, 'update').length === 0)
  version = 2
  release(true)
  for (let step = 0; step < 12; step += 1) await Promise.resolve()
  const updates = kind_calls(popup, 'update')
  assert.equal(updates.length, 1)
  assert.ok(updates[0][1].includes('Network 2'))
  assert.equal(kind_calls(popup, 'open').length, 1)
})

test('a stale refresh cannot re-render a menu the user already switched away from', async () => {
  let release = null
  const pending = new Promise((resolve) => {
    release = resolve
  })
  let net_version = 1
  const registry = {
    menu: (id) => {
      if (id === 'bt') return bt_model()
      if (id !== 'net') return null
      return with_title(net_model(), `Network ${net_version}`)
    },
    refresh_one: () => pending,
    act: async () => true,
  }
  const popup = fake_popup()
  const host = create_host({ registry, popup })
  await host.open('net', 40, 24)
  await host.open('bt', 40, 24)
  net_version = 2
  release(true)
  for (let step = 0; step < 12; step += 1) await Promise.resolve()
  const updates = kind_calls(popup, 'update')
  assert.equal(updates.length, 1)
  assert.ok(updates[0][1].includes('<title>Bluetooth</title>'))
  assert.equal(host.open_id, 'bt')
})

test('a newer icon click drops the earlier click still awaiting its update', async () => {
  const popup = fake_popup()
  let release = null
  let started = null
  const began = new Promise((resolve) => {
    started = resolve
  })
  const calls = popup.calls
  const base = popup.open
  popup.open = async (box) => {
    const handle = await base(box)
    const update = handle.update
    return {
      ...handle,
      async update(document) {
        if (document.includes('<title>Bluetooth</title>')) {
          started()
          await new Promise((resolve) => {
            release = resolve
          })
        }
        return update(document)
      },
      async move(box2) {
        return handle.move(box2)
      },
      async poll() {
        return null
      },
      async close() {
        return handle.close()
      },
    }
  }
  const host = create_host({ registry: fake_registry(), popup })
  await host.open('net', 40, 24)
  const first = host.open('bt', 40, 24)
  await began
  const second = host.open('net', 60, 24)
  release()
  assert.equal(await first, null)
  assert.equal(await second, 'net')
  assert.equal(host.open_id, 'net')
  const last = calls.filter(([name]) => name === 'update').pop()
  assert.ok(last[1].includes('<title>Network</title>'))
})

test('actions and dismiss from the displayed menu ignore a stale document sequence', async () => {
  const seen = []
  const registry = {
    menu: (id) => (id === 'net' ? net_model() : null),
    act: async (id, action) => seen.push(`${id}:${action}`),
  }
  const popup = fake_popup()
  const host = create_host({ registry, popup })
  await host.open('net', 40, 24)
  const seq = host.seq
  popup.inbox.push({ type: 'action', action: 'toggle', seq: seq + 5 })
  await host.poll()
  assert.deepEqual(seen, ['net:toggle'])
  popup.inbox.push({ type: 'dismiss', seq: seq + 5 })
  await host.poll()
  assert.equal(host.open_id, null)
})

test('actions for another menu id are ignored', async () => {
  const seen = []
  const registry = {
    menu: (id) => (id === 'net' ? net_model() : id === 'bt' ? bt_model() : null),
    act: async (id, action) => seen.push(`${id}:${action}`),
  }
  const popup = fake_popup()
  const host = create_host({ registry, popup })
  await host.open('net', 40, 24)
  popup.inbox.push({ type: 'action', action: 'toggle', menu: 'bt' })
  await host.poll()
  assert.deepEqual(seen, [])
  popup.inbox.push({ type: 'action', action: 'toggle', menu: 'net' })
  await host.poll()
  assert.deepEqual(seen, ['net:toggle'])
})

test('a bottom panel opens its menu above itself on that output', async () => {
  const popup = fake_popup()
  const host = create_host({
    registry: fake_registry(),
    popup,
    milli: 1000,
    anchor: { width: 1920, height: 24, y: 1050, outputHeight: 1080, position: 'bottom' },
    screen: { width: 3840, height: 1080 },
  })
  await host.open('net', 2100, 12)
  const box = kind_calls(popup, 'open')[0][1]
  assert.equal(box.x, 2100 - 14)
  assert.equal(box.y, 1050 + 1080 - 24 - 810)
})
