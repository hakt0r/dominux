// tray-dbusmenu — recursive layouts, node properties, icons, AboutToShow per
// node, clicked/opened/closed events and live LayoutUpdated/ItemsProperties
// updates, driven by a fake com.canonical.dbusmenu service.

import { assert, test } from 'test:runner'
import { create_menu_client, MENU_IFACE, PROPERTIES_IFACE } from '../src/tray/sni/menu.js'
import { apply_props_update, parse_tree } from '../src/tray/sni/menu-tree.js'
import { item, menu, section } from '../src/tray/provider.js'

const SERVICE = 'org.example.Menu'
const PATH = '/MenuBar'

const variant = (value) => ({ signature: 'v', value })
const props_of = (entries) => new Map(Object.entries(entries).map(([name, value]) => [name, variant(value)]))
const node = (id, entries, children = []) => [
  id,
  props_of(entries),
  children.map((child) => ({ signature: '(ia{sv}av)', value: child })),
]

const ICON_DATA = [1, 1, Uint8Array.from([255, 255, 0, 0])]
const MAIN_LAYOUT = node(0, { 'children-display': 'submenu' }, [
  node(1, { label: '_One', shortcut: ['Ctrl+1'], disposition: 'warning', 'icon-data': ICON_DATA }),
  node(2, { label: 'More', 'children-display': 'submenu' }, [
    node(3, { label: '_Two', 'icon-name': 'themeicon', 'accessible-desc': 'Pick two' }),
    node(4, { label: 'Deeper', 'children-display': 'submenu' }, [
      node(5, { label: 'Deep toggle', 'toggle-type': 'checkmark', 'toggle-state': 1, enabled: false }),
      node(6, { label: '', type: 'separator' }),
    ]),
    node(7, { label: 'Hidden', visible: false }),
  ]),
])

const create_bus = ({ replies = new Map() } = {}) => {
  const calls = []
  const handlers = []
  const bus = {
    calls,
    async call(request) {
      calls.push(request)
      if (typeof bus.override === 'function') {
        const custom = bus.override(request)
        if (custom !== undefined) return custom
      }
      const reply = replies.get(`${request.interface}.${request.member}`)
      return reply === undefined ? new Error(`fake: no reply for ${request.member}`) : reply(request)
    },
    on(rule, handler) {
      const entry = { rule, handler }
      handlers.push(entry)
      return () => {
        const at = handlers.indexOf(entry)
        if (at >= 0) handlers.splice(at, 1)
      }
    },
    async deliver(message) {
      const full = { type: 'signal', ...message }
      for (const entry of [...handlers]) {
        const rule = entry.rule
        if (rule.type !== undefined && rule.type !== full.type) continue
        if (rule.sender !== undefined && rule.sender !== full.sender) continue
        if (rule.interface !== undefined && rule.interface !== full.interface) continue
        if (rule.member !== undefined && rule.member !== full.member) continue
        if (rule.path !== undefined && rule.path !== full.path) continue
        await entry.handler(full)
      }
    },
  }
  return bus
}

const base_replies = () => {
  const state = { layout: MAIN_LAYOUT, revision: 1 }
  const replies = new Map([
    [`${MENU_IFACE}.AboutToShow`, () => [true]],
    [`${MENU_IFACE}.GetLayout`, () => [state.revision, state.layout]],
    [`${MENU_IFACE}.Event`, () => []],
    [`${MENU_IFACE}.AboutToShowGroup`, () => [[], []]],
    [`${MENU_IFACE}.GetGroupProperties`, () => []],
    [`${PROPERTIES_IFACE}.GetAll`, () => [
      new Map([
        ['Version', variant(3)],
        ['TextDirection', variant('ltr')],
        ['Status', variant('normal')],
        ['IconThemePath', variant('/menu/icons')],
      ]),
    ]],
  ])
  return { state, replies }
}

const fake_resolver = () => {
  const calls = []
  const resolver = {
    calls,
    async resolve(name, options) {
      calls.push({ name, options })
      if (name !== 'themeicon') return null
      return { width: 1, height: 1, rgba: Uint8Array.from([200, 100, 50, 255]) }
    },
  }
  return resolver
}

const client_of = async ({ bus, resolver = null, now = () => 4242 } = {}) => {
  const client = create_menu_client({ bus, service: SERVICE, path: PATH, resolver, target: 16, scale: 1, now })
  const model = await client.model({ title: 'T', icon: 'x' })
  return { client, model }
}

test('a recursive dbusmenu layout maps every node property into nested sections', async () => {
  const { replies, state } = base_replies()
  const bus = create_bus({ replies })
  const resolver = fake_resolver()
  const { client, model } = await client_of({ bus, resolver })
  assert.equal(state.revision, 1)
  assert.deepEqual(resolver.calls.map((entry) => entry.name), ['themeicon'])
  assert.equal(resolver.calls[0].options.target, 16)
  const first = model.sections[0].items[0]
  assert.equal(first.label, 'One')
  assert.equal(first.mnemonic, 'O')
  assert.equal(first.trailing, 'Ctrl+1')
  assert.equal(first.tone, 'warn')
  assert.ok(first.image.startsWith('data:image/png;base64,'))
  assert.equal(first.action, 'menu:1')
  const more = model.sections[1]
  assert.equal(more.title, 'More')
  const two = more.items[0]
  assert.equal(two.label, 'Two')
  assert.equal(two.mnemonic, 'T')
  assert.equal(two.detail, 'Pick two')
  assert.equal(two.accessible, 'Pick two')
  assert.equal(two.icon, '󰅂')
  assert.ok(two.image.startsWith('data:image/png;base64,'))
  const deeper = more.items[1]
  assert.equal(deeper.action, 'menu:4')
  assert.equal(deeper.submenu.length, 1)
  assert.equal(deeper.submenu[0].title, '')
  assert.equal(deeper.submenu[0].items.length, 2)
  const toggle = deeper.submenu[0].items[0]
  assert.equal(toggle.kind, 'toggle')
  assert.equal(toggle.checked, true)
  assert.equal(toggle.disabled, true)
  assert.equal(deeper.submenu[0].items[1].kind, 'label')
  assert.equal(deeper.submenu[0].items[1].label, '')
  assert.equal(more.items.some((entry) => entry.label === 'Hidden'), false)
  assert.deepEqual(model, menu({ title: 'T', icon: 'x', sections: model.sections }))
  client.stop()
})

test('model renders without a resolver and falls back to Nerd glyphs', async () => {
  const { replies } = base_replies()
  const bus = create_bus({ replies })
  const { client, model } = await client_of({ bus })
  const two = model.sections[1].items[0]
  assert.equal(two.image, undefined)
  assert.equal(two.icon, '󰅂')
  const first = model.sections[0].items[0]
  assert.ok(first.image.startsWith('data:image/png;base64,'), 'icon-data is decoded in JS')
  client.stop()
})

test('AboutToShow runs per node and Event sends clicked, opened and closed', async () => {
  const { replies } = base_replies()
  const bus = create_bus({ replies })
  const { client } = await client_of({ bus })
  const calls = () => bus.calls.filter((entry) => entry.member !== 'GetLayout')
  assert.deepEqual(calls().map((entry) => [entry.member, entry.body]), [
    ['AboutToShow', [0]],
  ])
  assert.equal(await client.open(4), true)
  assert.equal(await client.close_node(4), true)
  assert.equal(await client.click(1), true)
  const events = bus.calls.filter((entry) => entry.member === 'Event')
  assert.deepEqual(events.map((entry) => entry.body), [
    [4, 'opened', { signature: 'i', value: 0 }, 4242],
    [4, 'closed', { signature: 'i', value: 0 }, 4242],
    [1, 'clicked', { signature: 'i', value: 0 }, 4242],
  ])
  const shown = bus.calls.filter((entry) => entry.member === 'AboutToShow')
  assert.deepEqual(shown.map((entry) => entry.body), [[0], [4]])
  client.stop()
})

test('a node whose AboutToShow fails is not asked again and AboutToShowGroup works', async () => {
  const { replies } = base_replies()
  const bus = create_bus({ replies })
  bus.override = (request) => {
    if (request.member === 'AboutToShow' && request.body?.[0] === 4) return new Error('UnknownMethod')
    return undefined
  }
  const { client } = await client_of({ bus })
  assert.equal(await client.about_to_show(4), false)
  assert.equal(await client.about_to_show(4), false)
  assert.equal(bus.calls.filter((entry) => entry.member === 'AboutToShow' && entry.body[0] === 4).length, 1)
  const grouped = await client.about_to_show_group([0, 4])
  assert.deepEqual(grouped, [[], []])
  const call = bus.calls.find((entry) => entry.member === 'AboutToShowGroup')
  assert.equal(call.signature, 'ai')
  assert.deepEqual(call.body, [[0, 4]])
  const props = await client.group_properties([1, 3], ['label'])
  assert.deepEqual(props, [])
  const group = bus.calls.find((entry) => entry.member === 'GetGroupProperties')
  assert.equal(group.signature, 'aias')
  assert.deepEqual(group.body, [[1, 3], ['label']])
  assert.equal(client.revision(), 1)
  client.stop()
})

test('menu properties are read from org.freedesktop.DBus.Properties', async () => {
  const { replies } = base_replies()
  const bus = create_bus({ replies })
  const { client } = await client_of({ bus })
  const props = await client.properties()
  assert.deepEqual(props, { Version: 3, TextDirection: 'ltr', Status: 'normal', IconThemePath: '/menu/icons' })
  const call = bus.calls.find((entry) => entry.interface === PROPERTIES_IFACE && entry.member === 'GetAll')
  assert.equal(call.signature, 's')
  assert.deepEqual(call.body, [MENU_IFACE])
  client.stop()
})

test('LayoutUpdated bumps the revision and the next model reflects the new tree', async () => {
  const { replies, state } = base_replies()
  const bus = create_bus({ replies })
  const { client, model } = await client_of({ bus })
  assert.equal(model.sections[0].items[0].label, 'One')
  state.revision = 2
  state.layout = node(0, { 'children-display': 'submenu' }, [
    node(1, { label: 'Uno' }),
    node(2, { label: 'More', 'children-display': 'submenu' }, []),
  ])
  await bus.deliver({
    sender: SERVICE,
    path: PATH,
    interface: MENU_IFACE,
    member: 'LayoutUpdated',
    body: [2, 0],
  })
  assert.equal(client.revision(), 2)
  assert.equal(client.dirty(), true)
  const next = await client.model({ title: 'T', icon: 'x' })
  assert.equal(next.sections[0].items[0].label, 'Uno')
  assert.equal(client.dirty(), false)
  await bus.deliver({
    sender: SERVICE,
    path: PATH,
    interface: MENU_IFACE,
    member: 'LayoutUpdated',
    body: [1, 0],
  })
  assert.equal(client.revision(), 2, 'stale revisions are ignored')
  client.stop()
})

test('ItemsPropertiesUpdated patches labels and removes properties in place', async () => {
  const { replies } = base_replies()
  const bus = create_bus({ replies })
  const { client } = await client_of({ bus })
  await bus.deliver({
    sender: SERVICE,
    path: PATH,
    interface: MENU_IFACE,
    member: 'ItemsPropertiesUpdated',
    body: [
      [[1, new Map([['label', { signature: 's', value: 'Renamed' }]])]],
      [[3, ['icon-name']]],
    ],
  })
  assert.equal(client.dirty(), true)
  const next = await client.model({ title: 'T', icon: 'x' })
  assert.equal(next.sections[0].items[0].label, 'Renamed')
  assert.equal(next.sections[1].items[0].image, undefined)
  assert.equal(next.sections[1].items[0].icon, '')
  assert.equal(next.sections[1].items[0].detail, 'Pick two')
  client.stop()
})

test('apply_props_update merges and removes node properties on a parsed tree', () => {
  const tree = parse_tree(MAIN_LAYOUT)
  const changed = apply_props_update(
    tree,
    new Map([[1, new Map([['label', variant('Changed')], ['enabled', variant(false)]])]]),
    [[3, ['accessible-desc']]],
  )
  assert.ok(changed.has(1))
  assert.ok(changed.has(3))
  const first = tree.children.find((entry) => entry.id === 1)
  const three = tree.children.find((entry) => entry.id === 2).children.find((entry) => entry.id === 3)
  assert.equal(first.props.get('label').value, 'Changed')
  assert.equal(three.props.has('accessible-desc'), false)
})

test('malformed layouts and stale in-flight replies are Error values', async () => {
  const { replies } = base_replies()
  const bus = create_bus({ replies })
  replies.set(`${MENU_IFACE}.GetLayout`, () => [1, 'bad'])
  const client = create_menu_client({ bus, service: SERVICE, path: PATH })
  assert.ok((await client.model()) instanceof Error)
  client.stop()

  const order = []
  const pending = []
  const bus2 = create_bus({
    replies: new Map([
      [`${MENU_IFACE}.AboutToShow`, () => [true]],
      [`${MENU_IFACE}.GetLayout`, () => [1, MAIN_LAYOUT]],
      [`${MENU_IFACE}.Event`, () => []],
    ]),
  })
  const stale = create_menu_client({ bus: bus2, service: SERVICE, path: PATH })
  await stale.model({ title: 'T' })
  bus2.override = (request) => {
    if (request.member !== 'GetLayout') return undefined
    const { promise, resolve } = Promise.withResolvers()
    pending.push({ resolve, order })
    return promise
  }
  const older = stale.model({ title: 'T' })
  const newer = stale.model({ title: 'T' })
  order.push('resolved-ish')
  pending[1].resolve([2, node(0, { 'children-display': 'submenu' }, [node(1, { label: 'Newer' })])])
  const latest = await newer
  assert.equal(latest.sections[0].items[0].label, 'Newer')
  pending[0].resolve([3, node(0, { 'children-display': 'submenu' }, [node(1, { label: 'Older' })])])
  assert.ok((await older) instanceof Error)
  stale.stop()
})

test('unknown actions stay errors and never call Event', async () => {
  const { replies } = base_replies()
  const bus = create_bus({ replies })
  const { client } = await client_of({ bus })
  assert.ok((await client.select('nope')) instanceof Error)
  assert.ok((await client.select('menu:abc')) instanceof Error)
  assert.equal(bus.calls.filter((entry) => entry.member === 'Event').length, 0)
  client.stop()
})
