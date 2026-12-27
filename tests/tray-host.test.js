// tray-host — the scaled menu geometry and the host's prefetch contract. A fake
// registry and a fake popup stand in for the daemon and WebKit.

import { test, assert } from 'test:runner'
import { menu_document, menu_metrics } from '../src/tray/kit.js'
import { create_host, menu_height } from '../src/tray/host.js'
import { item, menu, section } from '../src/tray/provider.js'

const net_model = () =>
  menu({ title: 'Network', sections: [section('Wi-Fi', [item({ action: 'toggle', label: 'Wi-Fi' })])] })

const bt_model = () =>
  menu({ title: 'Bluetooth', width: 280, sections: [section('', [item({ action: 'scan', label: 'Scan' })])] })

const fixture_model = () =>
  menu({ title: 'Network', footer: 'nmcli', sections: [section('Wi-Fi', [item({ label: 'a' }), item({ label: 'b' })])] })

const with_title = (model, title) => menu({ ...model, title })

const fake_popup = () => {
  const calls = []
  const inbox = []
  const handle = () => ({
    async update(document) {
      calls.push(['update', document])
      return true
    },
    async move(box) {
      calls.push(['move', box])
      return true
    },
    async poll() {
      return inbox.shift() ?? null
    },
    async close() {
      calls.push(['close'])
      return true
    },
  })
  return {
    calls,
    inbox,
    async open(box) {
      calls.push(['open', box])
      return handle()
    },
    async prefetch(document, width, height) {
      calls.push(['prefetch', document, width, height])
      return true
    },
  }
}

const fake_registry = () => ({
  menu: (id) => (id === 'net' ? net_model() : id === 'bt' ? bt_model() : null),
  act: async () => true,
})

const kind_calls = (popup, kind) => popup.calls.filter(([name]) => name === kind)

const host_of = (popup, milli) => create_host({ registry: fake_registry(), popup, milli })
const host_on = (popup, milli, screen) => create_host({ registry: fake_registry(), popup, milli, screen })

test('a menu is right-aligned to the screen edge', async () => {
  const popup = fake_popup()
  const host = host_on(popup, 2000, { width: 2880, height: 1800 })
  await host.open('net', 90, 24)
  const opened = kind_calls(popup, 'open')[0][1]
  assert.equal(opened.x, 2880 - 680)
  assert.equal(opened.y, 24)
})

test('a tall menu is clamped to three quarters of the screen', async () => {
  const popup = fake_popup()
  const tall = {
    menu: () => menu({ title: 'Tall', sections: [section('Many', Array.from({ length: 80 }, (_, index) => item({ label: `row ${index}` })))] }),
    act: async () => true,
  }
  const host = create_host({ registry: tall, popup, milli: 2000, screen: { width: 2880, height: 1800 } })
  await host.open('net', 90, 24)
  const opened = kind_calls(popup, 'open')[0][1]
  assert.equal(opened.height, Math.round(1800 * 0.75))
})

test('a content size message cannot exceed the screen clamp', async () => {
  const popup = fake_popup()
  const host = host_on(popup, 2000, { width: 2880, height: 1800 })
  await host.open('net', 90, 24)
  popup.inbox.push({ type: 'size', seq: 1, width: 640, height: 4000 })
  await host.poll()
  const moved = kind_calls(popup, 'move')[0][1]
  assert.equal(moved.height, Math.round(1800 * 0.75))
  assert.equal(moved.x, 2880 - 680)
})

test('a menu switch keeps the full-height window geometry fixed', async () => {
  const popup = fake_popup()
  const host = host_on(popup, 2000, { width: 2880, height: 1800 })
  await host.open('net', 90, 24)
  await host.open('bt', 90, 24)
  popup.inbox.push({ type: 'size', seq: host.seq, width: 560, height: 240 })
  await host.poll()
  const moved = kind_calls(popup, 'move')[0][1]
  assert.equal(moved.width, 680)
  assert.equal(moved.height, Math.round(1800 * 0.75))
})

test('a size report from a replaced document is ignored', async () => {
  const popup = fake_popup()
  const host = host_on(popup, 2000, { width: 2880, height: 1800 })
  await host.open('net', 90, 24)
  popup.inbox.push({ type: 'size', seq: 1, width: 640, height: 4000 })
  await host.poll()
  const moved = kind_calls(popup, 'move')[0][1]
  assert.equal(moved.width, 680)
  assert.equal(moved.height, Math.round(1800 * 0.75))
  await host.open('bt', 90, 24)
  popup.inbox.push({ type: 'size', seq: 1, width: 560, height: 240 })
  await host.poll()
  assert.equal(kind_calls(popup, 'move').length, 1)
})

test('menu_metrics at 1x are today’s numbers', () => {
  assert.deepEqual(menu_metrics(1000), {
    ratio: 1,
    pad: 8,
    header: 44,
    row: 34,
    section_pad: 8,
    footer: 26,
    width: 320,
    font: 13,
  })
})

test('menu metrics grow monotonically and stay integers', () => {
  const steps = [1000, 1500, 2000].map(menu_metrics)
  const keys = ['pad', 'header', 'row', 'section_pad', 'footer', 'width', 'font']
  for (const key of keys) {
    for (let at = 1; at < steps.length; at += 1) {
      assert.ok(Number.isInteger(steps[at][key]), `${key} is an integer`)
      assert.ok(steps[at][key] >= steps[at - 1][key], `${key} does not shrink`)
    }
  }
  assert.equal(steps[0].ratio, 1)
  assert.equal(steps[1].ratio, 1.5)
  assert.equal(steps[2].ratio, 2)
  assert.ok(steps[2].width > steps[0].width)
})

test('menu_height with one argument is unchanged and doubles at 2x', () => {
  assert.equal(menu_height(fixture_model()), 180)
  assert.equal(menu_height(fixture_model(), 2000), 360)
})

test('menu_document does not depend on the display scale', () => {
  assert.equal(menu_document(net_model(), {}), menu_document(net_model(), {}))
  assert.ok(menu_document(net_model()).includes('font-size:13px'))
  assert.ok(menu_document(net_model()).includes('window.__dominux_seq=0'))
})

test('a 1x host opens at the base size', async () => {
  const popup = fake_popup()
  const host = host_of(popup)
  await host.open('net', 40, 24)
  const opened = kind_calls(popup, 'open')[0][1]
  assert.equal(opened.width, 340)
  assert.equal(opened.height, menu_height(net_model()))
  assert.ok(opened.document.includes('font-size:13px'))
})

test('a 2x host opens at the scaled size with a logical document', async () => {
  const popup = fake_popup()
  const host = host_of(popup, 2000)
  await host.open('net', 40, 24)
  const opened = kind_calls(popup, 'open')[0][1]
  assert.equal(opened.width, 680)
  assert.equal(opened.height, menu_height(net_model(), 2000))
  assert.ok(opened.document.includes('font-size:13px'))
  assert.ok(opened.document.includes('--w:340px'))
  assert.ok(!opened.document.includes('font-size:25px'))
})

test('the opened document is prefetched at the opened size', async () => {
  const popup = fake_popup()
  const host = host_of(popup, 2000)
  await host.open('net', 40, 24)
  const opened = kind_calls(popup, 'open')[0][1]
  const prefetched = kind_calls(popup, 'prefetch').find(([, document]) => document === opened.document)
  assert.ok(prefetched !== undefined)
  assert.deepEqual(prefetched, ['prefetch', opened.document, opened.width, opened.height])
})

const without_seq = (document) => document.replace(/window\.__dominux_seq=\d+/, 'window.__dominux_seq=0')

test('warming a menu renders the document the next open reuses', async () => {
  const popup = fake_popup()
  const host = host_of(popup, 2000)
  await host.warm('bt')
  const warmed = kind_calls(popup, 'prefetch').find(([, document]) => document.includes('<title>Bluetooth</title>'))
  assert.ok(warmed !== undefined)
  await host.open('bt', 40, 24)
  const opened = kind_calls(popup, 'open')[0][1]
  assert.equal(without_seq(warmed[1]), without_seq(opened.document))
  assert.equal(warmed[2], opened.width)
  assert.equal(warmed[3], opened.height)
})

test('an action re-render updates in place without prefetching again', async () => {
  const popup = fake_popup()
  const host = host_of(popup)
  await host.open('net', 40, 24)
  const before = kind_calls(popup, 'prefetch').length
  popup.inbox.push({ type: 'action', action: 'toggle' })
  await host.poll()
  assert.ok(kind_calls(popup, 'update').length >= 1)
  assert.equal(kind_calls(popup, 'prefetch').length, before)
})

test('switching to a different id reloads the resident window in place', async () => {
  const popup = fake_popup()
  const host = host_of(popup, 2000)
  await host.open('net', 40, 24)
  const before = kind_calls(popup, 'prefetch').length
  await host.open('bt', 40, 24)
  assert.equal(kind_calls(popup, 'open').length, 1, 'the window is not reopened')
  assert.equal(kind_calls(popup, 'close').length, 0, 'the window is never unmapped')
  assert.equal(kind_calls(popup, 'prefetch').length, before, 'a switch does not queue a hidden load')
  const updated = kind_calls(popup, 'update')[0][1]
  assert.ok(updated.includes('<title>Bluetooth</title>'))
  assert.equal(host.open_id, 'bt')
})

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
  await host.open('net', 100, 12)
  const box = kind_calls(popup, 'open')[0][1]
  assert.equal(box.x, 3600 - 340)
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

test('page messages carrying the replaced document sequence are dropped', async () => {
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
  popup.inbox.push({ type: 'dismiss', seq: seq + 5 })
  await host.poll()
  assert.deepEqual(seen, [])
  assert.equal(host.open_id, 'net')
  popup.inbox.push({ type: 'action', action: 'toggle', seq })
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
  await host.open('net', 100, 12)
  const box = kind_calls(popup, 'open')[0][1]
  assert.equal(box.x, 3840 - 340)
  assert.equal(box.y, 1050 + 1080 - 24 - 810)
})
