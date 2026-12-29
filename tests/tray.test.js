// tray — the pure half: provider normalisation, the registry and the menu kit.
// Nothing here touches X11, WebKit or a system service.

import { assert, test } from 'test:runner'
import { create_provider, item, menu, section } from '../src/tray/provider.js'
import { create_registry } from '../src/tray/registry.js'
import { escape_html, menu_document, render_menu } from '../src/tray/kit.js'

const element = (text, tone = 'text', title = '') => ({ text, tone, title })

const provider_of = (spec = {}) =>
  create_provider({
    id: 'net',
    title: 'Network',
    element: () => element('net 12ms', 'good'),
    menu: () => menu({ title: 'Network', sections: [section('Wi-Fi', [item({ action: 'up', label: 'Up' })])] }),
    ...spec,
  })

test('menu normalises sections and items', () => {
  const model = menu({
    title: '  Net  ',
    sections: [section('Wi-Fi', [item({ action: 'a', label: 'A', kind: 'radio', checked: true })]), [
      item({ label: 'B' }),
    ]],
  })
  assert.equal(model.title, 'Net')
  assert.equal(model.width, 320)
  assert.equal(model.sections.length, 2)
  assert.equal(model.sections[0].items[0].kind, 'radio')
  assert.equal(model.sections[0].items[0].checked, true)
  assert.equal(model.sections[1].title, '')
  assert.equal(model.sections[1].items[0].kind, 'action')
})

test('item defaults to an action with a neutral tone', () => {
  const plain = item({ label: 'x', value: 2, tone: 'nope' })
  assert.equal(plain.kind, 'action')
  assert.equal(plain.tone, 'text')
  assert.equal(plain.value, 1)
  assert.equal(plain.checked, null)
})

test('provider ids are validated', () => {
  assert.throws(() => provider_of({ id: 'Net Work' }))
  assert.throws(() => provider_of({ id: '' }))
})

test('provider refresh respects its interval and survives a failing update', async () => {
  let reads = 0
  let fail = false
  const provider = provider_of({
    interval: 1000,
    update: async () => {
      reads += 1
      if (fail) throw new Error('backend down')
    },
  })
  await provider.refresh(1000)
  await provider.refresh(1500)
  assert.equal(reads, 1)
  fail = true
  const registry = create_registry([provider])
  assert.equal(await registry.refresh(3000), 1)
  assert.equal(provider.element().text, 'net 12ms')
})

test('registry dispatches actions to the owning provider', async () => {
  const seen = []
  const net = provider_of({ act: async (action) => seen.push(`net:${action}`) })
  const other = provider_of({ id: 'bt', title: 'Bluetooth', act: async (action) => seen.push(`bt:${action}`) })
  const registry = create_registry([net, other])
  assert.equal(await registry.act('bt', 'on'), true)
  assert.equal(await registry.act('missing', 'on'), false)
  assert.deepEqual(seen, ['bt:on'])
  assert.deepEqual(registry.elements().map((entry) => entry.id), ['net', 'bt'])
  assert.equal(registry.menu('bt').title, 'Network')
})

test('kit escapes every model field', () => {
  const model = menu({
    title: '<b>t</b>',
    subtitle: '&',
    sections: [section('<s>', [item({ action: 'a"b', label: '<img>', detail: "'" })])],
  })
  const body = render_menu(model)
  assert.ok(body.includes('&lt;b&gt;t&lt;/b&gt;'))
  assert.ok(!body.includes('<img>'))
  assert.ok(body.includes('data-action="a&quot;b"'))
  assert.equal(escape_html('<&>'), '&lt;&amp;&gt;')
})

test('kit renders the marker and meter states', () => {
  const body = render_menu(
    menu({
      title: 'M',
      sections: [
        section('', [
          item({ action: 'r', label: 'R', kind: 'radio', checked: true }),
          item({ action: 't', label: 'T', kind: 'toggle', checked: false }),
          item({ label: 'V', kind: 'meter', value: 0.25 }),
        ]),
      ],
    }),
  )
  assert.ok(body.includes('class="mk radio" data-on="true"'))
  assert.ok(body.includes('class="mk switch" data-on="false"'))
  assert.ok(body.includes('style="width:25%"'))
})

test('menu document carries the font stack and the theme', () => {
  const model = menu({ title: 'M', sections: [] })
  const page = menu_document(model, { accent: '#ff0000' })
  assert.ok(page.startsWith('<!doctype html>'))
  assert.ok(page.includes('SauceCodePro Nerd Font Mono'))
  assert.ok(page.includes('--accent:#ff0000'))
  assert.ok(page.includes('--w:320px'))
})

test('the menu document stays in logical pixels at every scale', () => {
  const model = menu({ title: 'M', sections: [] })
  const page = menu_document(model)
  assert.ok(page.includes('font-size:13px'))
  assert.ok(page.includes('--w:320px'))
  assert.ok(!page.includes('font-size:25px'))
})

test('the menu scrolls its body, not the page, with a themed bar', () => {
  const page = menu_document(menu({ title: 'M', sections: [] }))
  assert.ok(page.includes('main::-webkit-scrollbar'))
  assert.ok(page.includes('max-height:calc(100vh - 22px)'))
  assert.ok(page.includes('overflow-y:auto'))
  assert.ok(page.includes('background:transparent;overflow:hidden'))
})

test('the menu is a rounded panel (the popup has an alpha visual)', () => {
  const page = menu_document(menu({ title: 'M', sections: [] }))
  assert.ok(page.includes('.menu{display:flex'))
  assert.ok(page.includes('border-radius:12px'))
  assert.ok(page.includes('.frame{display:flex'))
  assert.ok(page.includes('padding:8px 14px 14px'))
})
