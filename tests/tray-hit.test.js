// tray-hit — the page's own click geometry, run outside WebKit. The hit test
// that turns an outside press into `dismiss` is a pure function of
// elementFromPoint and `devicePixelRatio`, so the generated document can be
// exercised directly.

import { assert, test } from 'test:runner'
import { menu_document } from '../src/tray/kit.js'
import { item, menu, section } from '../src/tray/provider.js'

const model = () => menu({ title: 'M', sections: [section('', [item({ action: 'toggle', label: 'Toggle' })])] })

const client_script = () => {
  const scripts = [...menu_document(model()).matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1])
  return scripts[scripts.length - 1]
}

const action_row = (action) => ({
  dataset: { action },
  classList: { add: () => {}, remove: () => {} },
})

const row = (action) => ({
  classList: { add: () => {}, remove: () => {} },
  closest: (selector) => (selector === '[data-action]' ? action_row(action) : null),
})

const page = ({ ratio = 1, hit = null } = {}) => {
  const sent = []
  const window = {
    devicePixelRatio: ratio,
    webkit: { messageHandlers: { dominux: { postMessage: (body) => sent.push(JSON.parse(body)) } } },
  }
  const document = {
    addEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
    elementFromPoint: (x, y) => (hit === null ? null : hit(x, y)),
  }
  const names = ['window', 'document', 'requestAnimationFrame', 'setTimeout', 'ResizeObserver']
  const run = new Function(...names, client_script())
  run(window, document, () => {}, () => {}, undefined)
  return { sent, window, document }
}

test('a click on a row emits its action in the page coordinate space', () => {
  const { sent, window } = page({ hit: () => row('toggle') })
  window.__dominux_hit(120, 80, 'click')
  assert.deepEqual(sent, [{ type: 'action', action: 'toggle', fields: {} }])
})

test('a click outside every row dismisses the menu', () => {
  const { sent, window } = page()
  window.__dominux_hit(120, 80, 'click')
  assert.deepEqual(sent, [{ type: 'dismiss' }])
})

test('outside coordinates below the card still hit-test as a dismissal', () => {
  const { sent, window } = page({ hit: (x, y) => (y > 200 ? null : row('toggle')) })
  window.__dominux_hit(20, 400, 'click')
  assert.deepEqual(sent, [{ type: 'dismiss' }])
})

test('physical coordinates are divided by the device pixel ratio', () => {
  const seen = []
  const { window } = page({
    ratio: 2,
    hit: (x, y) => {
      seen.push([x, y])
      return row('toggle')
    },
  })
  window.__dominux_hit(240, 160, 'click')
  assert.deepEqual(seen, [[120, 80]])
})

test('hover moves do not dismiss or activate anything', () => {
  const { sent, window } = page({ hit: () => row('toggle') })
  window.__dominux_hit(10, 10, 'move')
  assert.deepEqual(sent, [])
})

test('scrolling is reported back in physical pixels', () => {
  const { sent, window, document } = page({ ratio: 2 })
  const main = { scrollTop: 0, scrollHeight: 400, clientHeight: 200 }
  document.querySelector = (selector) => (selector === 'main' ? main : null)
  window.__dominux_scroll(120)
  assert.equal(main.scrollTop, 60)
  assert.deepEqual(sent, [{ type: 'scroll', top: 60, max: 200 }])
})
