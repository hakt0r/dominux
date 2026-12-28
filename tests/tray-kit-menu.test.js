import { assert, test } from 'test:runner'
import { menu_document } from '../src/tray/kit.js'
import { item, menu, section } from '../src/tray/provider.js'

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

const page = ({ hover = null, rows = [] } = {}) => {
  const sent = []
  const window = {
    devicePixelRatio: 1,
    webkit: { messageHandlers: { dominux: { postMessage: (body) => sent.push(JSON.parse(body)) } } },
  }
  const document = {
    addEventListener: () => {},
    querySelector: (selector) => (selector === '.row.hover' ? hover : null),
    querySelectorAll: (selector) => (selector === '[data-action]' ? rows : []),
    elementFromPoint: () => null,
    activeElement: null,
  }
  const names = ['window', 'document', 'requestAnimationFrame', 'setTimeout', 'ResizeObserver']
  const run = new Function(...names, client_script())
  run(window, document, () => {}, () => {}, undefined)
  return { sent, window, document }
}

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
