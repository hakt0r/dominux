import { assert, test } from 'test:runner'
import { menu_document, render_menu } from '../src/tray/kit.js'
import { item, KINDS, menu, section } from '../src/tray/provider.js'

const nested_model = () =>
  menu({
    title: 'M',
    width: 280,
    sections: [
      section('', [
        item({
          action: 'menu:1',
          label: 'One',
          image: 'data:image/png;base64,AAA',
          trailing: 'Ctrl+1',
          accessible: 'A11y',
        }),
        item({
          action: 'menu-open:2',
          label: 'More',
          submenu: [section('', [item({ action: 'menu:3', label: 'Deep', kind: 'toggle', checked: true })])],
        }),
      ]),
    ],
  })

const client_script = (model = nested_model()) => {
  const scripts = [...menu_document(model).matchAll(/<script>([\s\S]*?)<\/script>/g)].map((match) => match[1])
  return scripts[scripts.length - 1]
}

const action_row = (action) => ({
  dataset: { action },
  classList: { add: () => {}, remove: () => {} },
})

const submenu_row = (action, submenu = true) => ({
  dataset: { action, submenu },
  classList: { add: () => {}, remove: () => {} },
  closest: (selector) => (selector === '[data-action]' ? action_row(action) : null),
})

const page = ({ hover = null, rows = [], activeElement = null, hit = () => null } = {}) => {
  const sent = []
  const listeners = {}
  const window = {
    devicePixelRatio: 1,
    webkit: { messageHandlers: { dominux: { postMessage: (body) => sent.push(JSON.parse(body)) } } },
  }
  const document = {
    addEventListener: (type, handler) => {
      listeners[type] = [...(listeners[type] ?? []), handler]
    },
    querySelector: (selector) => (selector === '.row.hover' ? hover : null),
    querySelectorAll: (selector) => (selector === '[data-row]' ? rows : []),
    elementFromPoint: hit,
    activeElement,
  }
  const names = ['window', 'document', 'requestAnimationFrame', 'setTimeout', 'ResizeObserver']
  const run = new Function(...names, client_script())
  run(window, document, () => {}, () => {}, undefined)
  const fire = (type, event) => {
    for (const handler of listeners[type] ?? []) handler(event)
  }
  return { sent, window, document, listeners, fire }
}

const slider_element = (dataset = {}) => {
  const fill = { style: {} }
  const slider = {
    dataset: { action: 'audio:volume-set', value: '0.41', max: '1', percent: '41', ...dataset },
    style: {},
    setAttribute: () => {},
    querySelector: (selector) => (selector === 'i' ? fill : null),
    closest: (selector) => (selector === '[data-slider]' ? slider : null),
    getBoundingClientRect: () => ({ left: 0, width: 100 }),
    fill,
  }
  return slider
}

const slider_model = () =>
  menu({
    title: 'Audio',
    width: 380,
    sections: [
      section('Output', [
        item({
          kind: 'slider',
          action: 'audio:volume-set',
          icon_action: 'audio:mute',
          icon_accessible: 'Mute Speaker',
          label: 'Speaker',
          detail: 'Card · Speaker',
          icon: '󰕾',
          trailing: '41%',
          value: 0.41,
          max: 1,
          checked: false,
        }),
      ]),
    ],
  })

test('the menu document renders nested submenus, images, shortcuts and accessible labels', () => {
  const document = menu_document(nested_model(), {}, 0, 280)
  assert.ok(document.includes('class="ico img" src="data:image/png;base64,AAA"'))
  assert.ok(document.includes('data-action="menu-open:2"'))
  assert.ok(document.includes('data-submenu="true"'))
  assert.ok(document.includes('<div class="submenu" role="group">'))
  assert.ok(document.includes('Deep'))
  assert.ok(document.includes('<span class="tr">Ctrl+1</span>'))
  assert.ok(document.includes('aria-label="A11y"'))
  assert.ok(document.includes('--w:280px'))
  const built = menu({
    title: 'Built',
    sections: [
      section('', [
        item({ action: 'menu:4', label: 'Sub', submenu: [section('', [item({ action: 'menu:5', label: 'Leaf' })])] }),
      ]),
    ],
  })
  const built_document = menu_document(built)
  assert.ok(built_document.includes('data-action="menu-open:4"'))
  assert.ok(built_document.includes('data-submenu="true"'))
})

test('Right opens a hovered submenu and Left sends its close event', () => {
  const opened = page({ hover: submenu_row('menu-open:2') })
  assert.equal(opened.window.__dominux_key({ keyval: 0xff53, state: 0, text: '' }), true)
  assert.deepEqual(opened.sent, [{ type: 'action', action: 'menu-open:2', fields: {} }])
  const closed = page({ hover: submenu_row('menu-open:2') })
  assert.equal(closed.window.__dominux_key({ keyval: 0xff51, state: 0, text: '' }), true)
  assert.deepEqual(closed.sent, [{ type: 'action', action: 'menu-close:2', fields: {} }])
})

test('Enter activates the hovered row and Escape dismisses', () => {
  const row = submenu_row('menu:1', false)
  const entered = page({ hover: row })
  assert.equal(entered.window.__dominux_key({ keyval: 0xff0d, state: 0, text: '' }), true)
  assert.deepEqual(entered.sent, [{ type: 'action', action: 'menu:1', fields: {} }])
  const escaped = page()
  assert.equal(escaped.window.__dominux_key({ keyval: 0xff1b, state: 0, text: '' }), true)
  assert.deepEqual(escaped.sent, [{ type: 'dismiss' }])
})

test('Up/Down and Tab move hover across rows without sending actions', () => {
  const focused = []
  const row_a = { ...submenu_row('menu:1', false), focus: () => focused.push('a'), scrollIntoView: () => {} }
  const row_b = { ...submenu_row('menu:3', false), focus: () => focused.push('b'), scrollIntoView: () => {} }
  const keyboard = page({ rows: [row_a, row_b] })
  assert.equal(keyboard.window.__dominux_key({ keyval: 0xff54, state: 0, text: '' }), true)
  assert.equal(keyboard.window.__dominux_key({ keyval: 0xff09, state: 0, text: '' }), true)
  assert.deepEqual(keyboard.sent, [])
  assert.equal(focused.length, 2)
})

test('the provider normalizes slider items and dedicated icon actions', () => {
  assert.equal(KINDS.includes('slider'), true)
  const slider = item({
    kind: 'slider',
    action: 'audio:volume-set',
    icon_action: 'audio:mute',
    icon_accessible: 'Mute Speaker',
    label: 'Volume',
    value: 30,
    max: 100,
    trailing: '30%',
  })
  assert.equal(slider.kind, 'slider')
  assert.equal(slider.value, 30)
  assert.equal(slider.max, 100)
  assert.equal(slider.icon_action, 'audio:mute')
  assert.equal(slider.icon_accessible, 'Mute Speaker')
  const clamped = item({ kind: 'slider', value: 120, max: 100 })
  assert.equal(clamped.value, 100)
  assert.equal(clamped.max, 100)
  const defaulted = item({ kind: 'slider', value: 2 })
  assert.equal(defaulted.max, 1)
  assert.equal(defaulted.value, 1)
})

test('a slider row renders a focusable track and a separate mute icon button', () => {
  const body = render_menu(slider_model())
  assert.ok(body.includes('class="track slider"'))
  assert.ok(body.includes('data-slider="true"'))
  assert.ok(body.includes('data-action="audio:volume-set"'))
  assert.ok(body.includes('role="slider" tabindex="0"'))
  assert.ok(body.includes('aria-valuenow="41"'))
  assert.ok(body.includes('aria-valuetext="41%"'))
  assert.ok(body.includes('class="ico-btn" data-action="audio:mute"'))
  assert.ok(body.includes('aria-label="Mute Speaker"'))
  assert.ok(body.includes('aria-pressed="false"'))
  assert.ok(!body.includes('<div class="row kind-slider tone-text" role="button"'))
})

test('the icon button inherits the menu font so private-use glyphs resolve', () => {
  const rule = /\.ico-btn\{([^}]*)\}/.exec(menu_document(slider_model()))
  assert.ok(rule !== null)
  assert.ok(rule[1].split(';').includes('font:inherit'))
})

test('clicking a slider track sends its action with the pointer percentage', () => {
  const slider = slider_element()
  const view = page()
  view.fire('click', { target: slider, clientX: 75, preventDefault: () => {} })
  assert.deepEqual(view.sent, [{ type: 'action', action: 'audio:volume-set:75', fields: {} }])
  assert.equal(slider.dataset.percent, '75')
  assert.equal(slider.fill.style.width, '75%')
})

test('dragging a slider updates the fill while moving and sends once on release', () => {
  const slider = slider_element()
  const view = page()
  const event = (clientX) => ({ target: slider, clientX, preventDefault: () => {} })
  view.fire('pointerdown', event(20))
  assert.equal(slider.fill.style.width, '20%')
  assert.deepEqual(view.sent, [])
  view.fire('pointermove', event(80))
  assert.equal(slider.fill.style.width, '80%')
  assert.deepEqual(view.sent, [])
  view.fire('pointerup', event(80))
  assert.deepEqual(view.sent, [{ type: 'action', action: 'audio:volume-set:80', fields: {} }])
})

test('keyboard arrows adjust a hovered or focused slider by five percent', () => {
  const slider = slider_element()
  const view = page({ activeElement: slider })
  assert.equal(view.window.__dominux_key({ keyval: 0xff53, state: 0, text: '' }), true)
  assert.deepEqual(view.sent, [{ type: 'action', action: 'audio:volume-set:46', fields: {} }])
  view.sent.length = 0
  assert.equal(view.window.__dominux_key({ keyval: 0xff51, state: 0, text: '' }), true)
  assert.deepEqual(view.sent, [{ type: 'action', action: 'audio:volume-set:41', fields: {} }])
})

test('the DOM keydown listener adjusts a focused slider with arrow keys', () => {
  const slider = slider_element()
  const view = page()
  view.fire('keydown', { key: 'ArrowRight', target: slider, preventDefault: () => {} })
  assert.deepEqual(view.sent, [{ type: 'action', action: 'audio:volume-set:46', fields: {} }])
})

test('a native press and release on a slider sets volume instead of dismissing', () => {
  const slider = slider_element()
  const view = page({ hit: () => slider })
  view.window.__dominux_hit(30, 10, 'press')
  assert.deepEqual(view.sent, [])
  view.window.__dominux_hit(30, 10, 'release')
  assert.deepEqual(view.sent, [{ type: 'action', action: 'audio:volume-set:30', fields: {} }])
})
