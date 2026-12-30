// popup-chrome — menu chrome layout tokens, optional model fields, gutter-aware
// popup geometry and the native alpha snapshot/mask contract.

import { assert, test } from 'test:runner'
import { readFile } from 'rt:io'
import { MENU_CHROME, menu_document, menu_metrics, menu_window_width, render_menu } from '../src/tray/kit.js'
import { create_host, menu_height } from '../src/tray/host.js'
import { item, menu, section } from '../src/tray/provider.js'

const source_of = (relative) => readFile(new URL(relative, import.meta.url).pathname, { encoding: 'utf8' })
const raw_item = (spec, extra = {}) => ({ ...item(spec), ...extra })
const raw_model = (items, extra = {}) => ({
  title: 'Chrome',
  subtitle: '',
  icon: '',
  width: 320,
  sections: [{ title: 'General', items }],
  ...extra,
})
const fake_popup = () => {
  const opened = []
  const handle = {
    async update() { return true },
    async move() { return true },
    async poll() { return null },
    async close() { return true },
  }
  return {
    opened,
    async open(box) {
      opened.push(box)
      return handle
    },
    async prefetch() { return true },
  }
}
const host_for = (popup, options) => {
  const model = menu({
    title: 'Network',
    width: 320,
    sections: [section('', [item({ action: 'a', label: 'A' })])],
  })
  return create_host({ registry: { menu: () => model, act: async () => true }, popup, ...options })
}

test('menu chrome tokens stay on the shared radius, gutter and spacing grid', () => {
  assert.equal(MENU_CHROME.radius, 12)
  for (const key of ['gutter_x', 'gutter_top', 'gutter_bottom', 'edge']) {
    assert.equal(MENU_CHROME[key] % 2, 0, `${key} is on the 2px grid`)
    assert.ok(MENU_CHROME[key] > 0 && MENU_CHROME[key] <= 20, `${key} stays compact`)
  }
  const metrics = menu_metrics(1000)
  assert.equal(metrics.gutter_x, MENU_CHROME.gutter_x)
  assert.equal(metrics.edge, MENU_CHROME.edge)
  assert.equal(menu_window_width(320, 1000), 320 + 2 * MENU_CHROME.gutter_x)
  assert.equal(menu_window_width(320, 2000), (320 + 2 * MENU_CHROME.gutter_x) * 2)
})

test('the menu document leaves a transparent gutter for the shadow and bottom alignment', () => {
  const page = menu_document(menu({ title: 'M', sections: [] }), {}, 2, 320, { bottom: true })
  assert.ok(page.includes('<div class="frame is-bottom">'))
  assert.ok(page.includes('padding:8px 14px 14px'))
  assert.ok(page.includes('border-radius:12px'))
  assert.ok(page.includes('box-shadow:0 8px 18px rgba(0,0,0,.42)'))
  assert.ok(!page.includes('0 14px 34px'))
  assert.ok(page.includes('max-height:calc(100vh - 22px)'))
  assert.ok(page.includes('html,body{width:100%;height:100%'))
  assert.ok(page.includes('background:transparent;overflow:hidden'))
  assert.ok(page.includes('.frame.is-bottom{justify-content:flex-end}'))
})

test('a menu ends after its content with no footer line or esc label', () => {
  const body = render_menu(raw_model([raw_item({ action: 'a', label: 'A' })]))
  assert.ok(!body.includes('<footer'))
  assert.ok(!body.includes('>esc<'))
  assert.ok(!body.includes('click to toggle'))
  const page = menu_document(menu({ title: 'M', sections: [] }), {}, 0, 320)
  assert.ok(!page.includes('footer{'))
  assert.ok(!page.includes('.hint'))
})
test('every menu kind and optional field renders without losing data', () => {
  const rows = [
    raw_item(
      { action: 'toggle', label: 'Bluetooth', detail: 'off', kind: 'toggle', checked: true, trailing: 'on' },
      { badge: 2 },
    ),
    raw_item({ action: 'radio', label: 'Radio', kind: 'radio', checked: true }),
    raw_item({ action: 'dead', label: 'Disabled', disabled: true }),
    raw_item({ label: 'Meter', kind: 'meter', value: 0.3 }),
    raw_item({ label: 'Range' }, { kind: 'slider', value: 30, max: 100 }),
    raw_item({ kind: 'input', name: 'ssid', label: 'SSID', value: 'home', detail: 'network name' }),
    raw_item({ kind: 'secret', name: 'secret', label: 'Password', value: '' }),
    raw_item({
      kind: 'select',
      name: 'profile',
      label: 'Profile',
      options: [{ value: 'a', label: 'A', checked: true }, { value: 'b', label: 'B' }],
    }),
    raw_item({ action: 'sub', label: 'More', submenu: [section('', [item({ action: 'leaf', label: 'Leaf' })])] }),
  ]
  const body = render_menu(raw_model(rows))
  assert.ok(body.includes('class="badge">2'))
  assert.ok(body.includes('<span class="tr">on</span>'))
  assert.ok(body.includes('data-disabled="true"'))
  assert.ok(body.includes('aria-disabled="true"'))
  assert.ok(body.includes('data-row="true"'))
  assert.ok(body.includes('style="width:30%"'))
  assert.ok(body.includes('class="track slider"'))
  assert.ok(body.includes('<input type="password" data-field="secret"'))
  assert.ok(body.includes('<select data-field="profile">'))
  assert.ok(body.includes('value="a" selected'))
  assert.ok(body.includes('<span class="fd">network name</span>'))
  assert.ok(body.includes('<div class="submenu" role="group">'))
})

test('a 2.53x popup fits its shadow gutter inside the output with an edge margin', async () => {
  const popup = fake_popup()
  const host = host_for(popup, {
    milli: 2531,
    anchor: {
      width: 2880,
      height: 61,
      y: 0,
      outputWidth: 2880,
      outputHeight: 1800,
      output: { x: 0, y: 0, width: 2880, height: 1800 },
      position: 'top',
    },
    screen: { width: 2880, height: 1800 },
  })
  await host.open('x', 2800, 30)
  const box = popup.opened[0]
  const metrics = menu_metrics(2531)
  assert.equal(box.width, menu_window_width(320, 2531))
  assert.equal(box.height, Math.round(1800 * 0.75))
  assert.equal(box.y, 61)
  assert.ok(box.x >= metrics.edge)
  assert.ok(box.x + box.width <= 2880 - metrics.edge)
  const panel_left = box.x + metrics.gutter_x
  const panel_right = panel_left + Math.round(320 * metrics.ratio)
  assert.ok(panel_left >= metrics.edge + metrics.gutter_x)
  assert.ok(panel_right <= 2880 - metrics.edge - metrics.gutter_x)
  assert.ok(box.document.includes('class="frame"'))
  assert.ok(box.document.includes('--w:320px'))
  assert.ok(box.document.includes('font-size:13px'))
})

test('a bottom panel bottom-aligns the menu inside the gutter', async () => {
  const popup = fake_popup()
  const host = host_for(popup, {
    anchor: {
      width: 1920,
      height: 24,
      y: 1056,
      outputWidth: 1920,
      outputHeight: 1080,
      output: { x: 0, y: 0, width: 1920, height: 1080 },
      position: 'bottom',
    },
    screen: { width: 1920, height: 1080 },
  })
  await host.open('x', 200, 1060)
  const box = popup.opened[0]
  assert.ok(box.document.includes('<div class="frame is-bottom">'))
  assert.equal(box.height, Math.round(1080 * 0.75))
  assert.equal(box.y, 1080 - 24 - box.height)
})

test('the native popup requests transparent snapshots and shapes a 24-bit fallback', async () => {
  const snapshot = await source_of('../native/popup/popup_snapshot.c')
  assert.ok(snapshot.includes('WEBKIT_SNAPSHOT_OPTIONS_TRANSPARENT_BACKGROUND'))
  assert.ok(snapshot.includes('dx_shape_sync'))
  assert.ok(snapshot.includes('XShapeCombineMask'))
  assert.ok(snapshot.includes('CAIRO_FORMAT_ARGB32'))
  const document = await source_of('../native/popup/popup_document.c')
  assert.ok(document.includes('gdk_x11_screen_lookup_visual'))
  assert.ok(document.includes('gdk_screen_get_rgba_visual'))
  assert.ok(document.includes('gdk_visual_get_depth(visual) != 32'))
  assert.ok(document.includes('gtk_widget_set_visual(window, visual)'))
  assert.ok(document.includes('gtk_widget_set_app_paintable(window, TRUE)'))
  const window = await source_of('../native/popup/popup_window.c')
  assert.ok(window.includes('x < 0 && y < 0'))
  const makefile = await source_of('../native/Makefile')
  assert.ok(makefile.includes('-lXext'))
})

test('the native popup drives press, drag and release from its input connection', async () => {
  const input = await source_of('../native/popup/popup_input.c')
  assert.ok(input.includes('PointerMotionMask | ButtonMotionMask | Button1MotionMask'))
  assert.ok(input.includes('dx_hit(button->x, button->y, "press")'))
  assert.ok(input.includes('dx_hit(x, y, "drag")'))
  assert.ok(input.includes('dx_hit(button->x, button->y, "release")'))
  assert.ok(input.includes('DX_DRAG_INTERVAL_US'))
  assert.ok(!input.includes('"click"'))
  const focus = await source_of('../native/popup/popup_focus.c')
  assert.ok(!focus.includes('"click"'))
})

test('a pointer hit snapshots its DOM change so drag paint presents live', async () => {
  const input = await source_of('../native/popup/popup_input.c')
  const hit = /void dx_hit\([^}]*\}/.exec(input)?.[0] ?? ''
  const evaluate = /void dx_eval\([^}]*\}/.exec(input)?.[0] ?? ''
  assert.ok(hit.includes('dx_eval(script)'), 'a hit evaluates through the snapshotting path')
  assert.ok(!hit.includes('webkit_web_view_evaluate_javascript'), 'a hit cannot drop the snapshot callback')
  assert.ok(evaluate.includes('dx_on_eval_done'), 'eval completion requests a snapshot')
  assert.ok(input.includes('dx_request_snapshot()'), 'the completion path announces a fresh frame')
})
