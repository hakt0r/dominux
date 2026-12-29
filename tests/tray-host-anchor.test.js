import { assert, test } from 'test:runner'
import { create_host } from '../src/tray/host.js'
import { menu_document } from '../src/tray/kit.js'
import { item, menu, section } from '../src/tray/provider.js'

const model_of = (width) =>
  menu({
    title: 'T',
    width,
    sections: [section('', [item({ action: 'a', label: 'A' })])],
  })

const fake_popup = () => {
  const calls = []
  const inbox = []
  const evals = []
  const handle = () => ({
    async update(document) {
      calls.push(['update', document])
      return true
    },
    async move(box) {
      calls.push(['move', box])
      return true
    },
    async eval(script) {
      evals.push(script)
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
    evals,
    async open(box) {
      calls.push(['open', box])
      return handle()
    },
    async prefetch() {
      return true
    },
  }
}

const open_box = (popup) => popup.calls.find(([name]) => name === 'open')[1]

test('the host uses the menu model width, scaled by the display ratio', async () => {
  const popup = fake_popup()
  const registry = { menu: () => model_of(280), act: async () => true }
  const host = create_host({ registry, popup, milli: 1000 })
  await host.open('x', 40, 24)
  assert.equal(open_box(popup).width, 280 + 2 * 14)
  assert.ok(open_box(popup).document.includes('--w:280px'))
  const popup2 = fake_popup()
  const host2 = create_host({ registry, popup: popup2, milli: 2000 })
  await host2.open('x', 40, 24)
  assert.equal(open_box(popup2).width, (280 + 2 * 14) * 2)
  assert.ok(open_box(popup2).document.includes('--w:280px'))
})

test('negative output origins clamp instead of forcing x to zero', async () => {
  const popup = fake_popup()
  const registry = { menu: () => model_of(320), act: async () => true }
  const host = create_host({
    registry,
    popup,
    anchor: {
      height: 24,
      y: -1080,
      outputHeight: 1080,
      outputWidth: 1920,
      output: { x: -1920, y: -1080, width: 1920, height: 1080 },
      position: 'top',
    },
  })
  await host.open('x', -1820, 12)
  assert.equal(open_box(popup).x, -1820 - 14)
  await host.open('x', -2000, 12)
  const moved = popup.calls.filter(([name]) => name === 'move').pop()
  assert.equal(moved, undefined, 'a resident update does not move until the frame is ready')
  popup.inbox.push({ type: 'size', seq: host.seq, width: 320, height: 100 })
  await host.poll()
  const box = popup.calls.filter(([name]) => name === 'move').pop()[1]
  assert.equal(box.x, -1920 + 4)
})

test('a menu clamps against the right edge of its own output, not the screen', async () => {
  const popup = fake_popup()
  const registry = { menu: () => model_of(320), act: async () => true }
  const host = create_host({
    registry,
    popup,
    anchor: {
      width: 1920,
      height: 24,
      y: 0,
      outputWidth: 1920,
      outputHeight: 1080,
      output: { x: 1920, y: 0, width: 1920, height: 1080 },
      position: 'top',
    },
    screen: { width: 3840, height: 1080 },
  })
  await host.open('x', 2000, 12)
  assert.equal(open_box(popup).x, 2000 - 14)
  await host.open('x', 3800, 12)
  popup.inbox.push({ type: 'size', seq: host.seq, width: 320, height: 100 })
  await host.poll()
  const box = popup.calls.filter(([name]) => name === 'move').pop()[1]
  assert.equal(box.x, 1920 + 1920 - 4 - (320 + 2 * 14))
})

test('key messages are forwarded to the offscreen page through __dominux_key', async () => {
  const popup = fake_popup()
  const registry = { menu: () => model_of(320), act: async () => true }
  const host = create_host({ registry, popup })
  await host.open('x', 40, 24)
  popup.inbox.push({ type: 'key', keyval: 0xff54, state: 0, text: '' })
  const message = await host.poll()
  assert.equal(message.type, 'key')
  assert.equal(popup.evals.length, 1)
  assert.ok(popup.evals[0].startsWith('window.__dominux_key && window.__dominux_key('))
  assert.ok(popup.evals[0].includes('"keyval":65364'))
  assert.ok(popup.evals[0].includes('"text":""'))
  assert.equal(host.open_id, 'x')
})

test('the kit page defines the __dominux_key handler', () => {
  const page = menu_document(model_of(320))
  assert.ok(page.includes('window.__dominux_key = (message) =>'))
  assert.ok(page.includes('0xff1b'))
  assert.ok(page.includes('move_hover'))
})
