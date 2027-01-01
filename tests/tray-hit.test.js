// tray-hit — the page's own pointer geometry, run outside WebKit. Native presses,
// drags and releases drive it through `elementFromPoint` and `devicePixelRatio`;
// clicks that miss an action must never dismiss the menu.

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

const plain = () => ({
  classList: { add: () => {}, remove: () => {} },
  closest: () => null,
})

const slider = (dataset = {}) => {
  const fill = { style: {} }
  const element = {
    dataset: { action: 'audio:volume-set', value: '0.41', max: '1', percent: '41', ...dataset },
    setAttribute: () => {},
    querySelector: (selector) => (selector === 'i' ? fill : null),
    closest: (selector) => (selector === '[data-slider]' ? element : null),
    getBoundingClientRect: () => ({ left: 0, width: 100 }),
  }
  return { element, fill }
}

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

const without_id = (message) => {
  const copy = { ...message }
  delete copy.action_id
  return copy
}

test('pressing a row emits its action and physical coordinates are scaled', () => {
  const seen = []
  const { sent, window } = page({
    ratio: 2,
    hit: (x, y) => {
      seen.push([x, y])
      return row('toggle')
    },
  })
  window.__dominux_hit(240, 160, 'press')
  assert.deepEqual(seen, [[120, 80]])
  assert.deepEqual(sent.map(without_id), [{ type: 'action', action: 'toggle', fields: {} }])
  assert.equal(typeof sent[0].action_id, 'string')
})

test('a press that misses every action sends nothing and never dismisses', () => {
  const empty = page()
  empty.window.__dominux_hit(120, 80, 'press')
  empty.window.__dominux_hit(20, 400, 'press')
  assert.deepEqual(empty.sent, [])
  const padding = page({ hit: () => plain() })
  padding.window.__dominux_hit(10, 10, 'press')
  padding.window.__dominux_hit(10, 10, 'release')
  assert.deepEqual(padding.sent, [])
})

test('a press on a disabled slider leaves it untouched', () => {
  const { element } = slider({ disabled: 'true' })
  const { sent, window } = page({ hit: () => element })
  window.__dominux_hit(40, 10, 'press')
  window.__dominux_hit(80, 10, 'drag')
  window.__dominux_hit(80, 10, 'release')
  assert.deepEqual(sent, [])
  assert.equal(element.dataset.percent, '41')
})

test('a click on a slider sets the pointer value once on release', () => {
  const { element, fill } = slider()
  const { sent, window } = page({ ratio: 2, hit: () => element })
  window.__dominux_hit(150, 20, 'press')
  assert.equal(fill.style.width, '75%')
  assert.deepEqual(sent, [])
  window.__dominux_hit(150, 20, 'release')
  assert.deepEqual(sent.map(without_id), [{ type: 'action', action: 'audio:volume-set:75', fields: {} }])
})

test('dragging a slider paints live and sends the released value once', () => {
  const { element, fill } = slider()
  const { sent, window } = page({ ratio: 2, hit: () => element })
  window.__dominux_hit(80, 20, 'press')
  assert.equal(fill.style.width, '40%')
  window.__dominux_hit(160, 20, 'drag')
  assert.equal(fill.style.width, '80%')
  assert.deepEqual(sent, [])
  window.__dominux_hit(180, 20, 'release')
  assert.equal(fill.style.width, '90%')
  assert.deepEqual(sent.map(without_id), [{ type: 'action', action: 'audio:volume-set:90', fields: {} }])
})

test('drags outside a held press do not move a slider or send', () => {
  const { element, fill } = slider()
  const { sent, window } = page({ hit: () => element })
  window.__dominux_hit(90, 20, 'drag')
  window.__dominux_hit(90, 20, 'release')
  assert.equal(fill.style.width, undefined)
  assert.deepEqual(sent, [])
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

test('a wheel scroll sends one report even when the scroll event echoes it', () => {
  const sent = []
  const listeners = {}
  const window = {
    devicePixelRatio: 2,
    webkit: { messageHandlers: { dominux: { postMessage: (body) => sent.push(JSON.parse(body)) } } },
  }
  const main = {
    scrollTop: 0,
    scrollHeight: 400,
    clientHeight: 200,
    addEventListener: (type, listener) => {
      listeners[type] = listener
    },
  }
  const document = {
    addEventListener: (type, listener) => {
      listeners[type] = listener
    },
    querySelector: (selector) => (selector === 'main' ? main : null),
    querySelectorAll: () => [],
  }
  const run = new Function(
    'window',
    'document',
    'requestAnimationFrame',
    'setTimeout',
    'ResizeObserver',
    client_script(),
  )
  run(window, document, () => {}, () => {}, undefined)
  window.__dominux_scroll(120)
  listeners.scroll()
  assert.deepEqual(sent, [{ type: 'scroll', top: 60, max: 200 }])
  window.__dominux_scroll(40)
  listeners.scroll()
  assert.equal(sent.length, 2, 'a real position change still reports')
})
