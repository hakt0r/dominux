// host — the menu window is owned by one output: right-aligned to that
// display and opened below a top panel or above a bottom one.

import { test, assert } from 'test:runner'
import { create_host } from '../src/tray/host.js'
import { item, menu, section } from '../src/tray/provider.js'

const model = () =>
  menu({ title: 'Test', sections: [section('', [item({ action: 'x', label: 'X' })])] })

const fake_popup = () => {
  const opens = []
  return {
    opens,
    async prefetch() {
      return true
    },
    async open(box) {
      opens.push(box)
      return {
        closed: false,
        update: async () => true,
        move: async () => true,
        poll: async () => null,
        close: async () => true,
      }
    },
  }
}

const registry = () => ({
  list: [{ id: 'test' }],
  has: () => true,
  menu: () => model(),
  act: async () => true,
  refresh_one: async () => true,
})

const open = async (anchor, screen) => {
  const popup = fake_popup()
  const host = create_host({ registry: registry(), popup, anchor, screen, milli: 1000 })
  await host.open('test', 100, 12)
  return popup.opens[0]
}

test('a top panel opens its menu under itself on that output', async () => {
  const box = await open(
    { width: 1680, height: 24, y: 0, outputHeight: 1050, position: 'top' },
    { width: 3600, height: 1050 },
  )
  assert.equal(box.x, 3600 - 340)
  assert.equal(box.y, 24)
})

test('a bottom panel opens its menu above itself on that output', async () => {
  const box = await open(
    { width: 1920, height: 24, y: 1050, outputHeight: 1080, position: 'bottom' },
    { width: 3840, height: 1080 },
  )
  assert.equal(box.x, 3840 - 340)
  assert.equal(box.y, 1050 + 1080 - 24 - 810)
})
