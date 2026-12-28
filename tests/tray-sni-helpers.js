// tray sni — a fake bus speaks the shapes in docs/DBUS.md: property maps of
// `{ signature, value }`, method replies as body arrays, errors as Error values.
// No daemon, no sockets: the watcher is driven entirely by delivered messages.

import { create_watcher, WATCHER_IFACE, WATCHER_PATH } from '../src/tray/sni/watcher.js'
import { FALLBACK_GLYPH } from '../src/tray/sni/icon.js'
import { item, menu, section } from '../src/tray/provider.js'

const ITEM_IFACE = 'org.kde.StatusNotifierItem'
const MENU_IFACE = 'com.canonical.dbusmenu'
const BUTTON = 1234

const infer = (value) => (typeof value === 'boolean' ? 'b' : typeof value === 'number' ? 'i' : 's')
const variant = (value, signature = infer(value)) => ({ signature, value })
const props_of = (entries) => new Map(Object.entries(entries).map(([name, value]) => [name, variant(value)]))
const field = (name, value) => ({ name, ...variant(value) })

const matches = (rule, message) => {
  if ((rule.type ?? 'signal') !== message.type) return false
  return ['sender', 'interface', 'member', 'path'].every((key) => rule[key] === undefined || rule[key] === message[key])
}

const create_bus = ({ properties = new Map(), replies = new Map() } = {}) => {
  const calls = []
  const sent = []
  const emitted = []
  const names = []
  const handlers = []
  return {
    unique_name: ':1.1',
    calls,
    sent,
    emitted,
    names,
    async call(request) {
      calls.push(request)
      const reply = replies.get(`${request.interface}.${request.member}`)
      return reply === undefined ? new Error(`fake: no reply for ${request.member}`) : reply(request)
    },
    async get_all_properties(request) {
      calls.push({ ...request, member: 'GetAll' })
      const value = properties.get(`${request.destination}${request.path}`)
      return value === undefined ? new Error('fake: no properties') : value
    },
    on(rule, handler) {
      const entry = { rule, handler }
      handlers.push(entry)
      return () => {
        const at = handlers.indexOf(entry)
        if (at >= 0) handlers.splice(at, 1)
      }
    },
    async request_name(name) {
      names.push(name)
      return { code: 1 }
    },
    async release_name(name) {
      names.push(`-${name}`)
      return { code: 1 }
    },
    send(fields) {
      sent.push(fields)
    },
    emit(fields) {
      emitted.push(fields)
    },
    async pump() {
      return 0
    },
    async deliver(message) {
      const full = { type: 'signal', ...message }
      for (const entry of [...handlers]) if (matches(entry.rule, full)) await entry.handler(full)
    },
  }
}

const node = (id, entries, children = []) => [
  id,
  props_of(entries),
  children.map((child) => ({ signature: '(ia{sv}av)', value: child })),
]

const LAYOUT = node(0, { 'children-display': 'submenu' }, [
  node(10, { label: 'Copy', enabled: false }),
  node(11, { label: '', type: 'separator' }),
  node(12, { label: 'Spelling', 'children-display': 'submenu' }, [
    node(13, { label: 'English', 'toggle-type': 'radio', 'toggle-state': 1, 'icon-name': 'flag' }),
    node(14, { label: 'German', 'toggle-type': 'radio', 'toggle-state': 0 }),
    node(15, { label: '', type: 'separator' }),
    node(16, { label: 'Custom', 'toggle-type': 'checkbox', 'toggle-state': 1, 'icon-name': 'checkmark' }),
    node(17, { label: 'Hidden', visible: false }),
  ]),
  node(18, { label: 'Quit', 'icon-name': 'application-exit' }),
])

const menu_replies = () =>
  new Map([
    [`${MENU_IFACE}.AboutToShow`, () => [true]],
    [`${MENU_IFACE}.GetLayout`, () => [3, LAYOUT]],
    [`${MENU_IFACE}.Event`, () => []],
  ])

const fill = (width, height, pixel) => {
  const data = new Uint8Array(width * height * 4)
  for (let at = 0; at < data.length; at += 4) data.set(pixel, at)
  return data
}

const CLIPMAN_PIXMAP = [2, 2, Uint8Array.from([255, 255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 10, 20, 30])]
const CLIPMAN_PIXELS = [CLIPMAN_PIXMAP]

const item_props = (extra = {}) =>
  props_of({
    Id: 'clipman',
    Title: 'Clipman',
    Status: 'Active',
    IconName: 'clipman',
    IconPixmap: CLIPMAN_PIXELS,
    Menu: '/MenuBar',
    ItemIsMenu: false,
    ToolTip: ['', [], 'Clipboard', '2 items'],
    ...extra,
  })

const setup = async ({ props = item_props(), menu_replies: replies = menu_replies() } = {}) => {
  const bus = create_bus({
    properties: new Map([['org.example.Item/StatusNotifierItem', props]]),
    replies,
  })
  const watcher = create_watcher({ bus })
  await watcher.start()
  return { bus, watcher }
}

const register = (bus, body, sender = ':1.7', serial = 40) =>
  bus.deliver({
    type: 'method_call',
    sender,
    path: WATCHER_PATH,
    interface: WATCHER_IFACE,
    member: 'RegisterStatusNotifierItem',
    body,
    serial,
  })

const call_method = (bus, member, body = [], extra = {}) =>
  bus.deliver({
    type: 'method_call',
    sender: extra.sender ?? ':1.7',
    path: WATCHER_PATH,
    interface: WATCHER_IFACE,
    member,
    body,
    serial: extra.serial ?? 41,
  })

const reply_to = (bus, serial) => bus.sent.find((message) => message.replySerial === serial) ?? null

const properties_call = (bus, member, body, serial) =>
  bus.deliver({
    type: 'method_call',
    sender: ':1.7',
    path: WATCHER_PATH,
    interface: 'org.freedesktop.DBus.Properties',
    member,
    body,
    serial,
  })

const menu_bus = (order, { about_to_show = true } = {}) => {
  const replies = menu_replies()
  const bus = create_bus({ replies })
  const call = bus.call
  bus.call = async (request) => {
    order.push(request.member)
    if (!about_to_show && request.member === 'AboutToShow') return new Error('UnknownMethod')
    return call(request)
  }
  return bus
}

const expected_menu = () =>
  menu({
    title: 'Clipman',
    icon: FALLBACK_GLYPH,
    sections: [
      section('', [
        item({ action: 'menu:10', label: 'Copy', disabled: true }),
        item({ kind: 'label', label: '' }),
      ]),
      section('Spelling', [
        item({ kind: 'radio', action: 'menu:13', label: 'English', icon: '󰄯', checked: true }),
        item({ kind: 'radio', action: 'menu:14', label: 'German', checked: false }),
        item({ kind: 'label', label: '' }),
        item({ kind: 'toggle', action: 'menu:16', label: 'Custom', icon: '󰄬', checked: true }),
      ]),
      section('', [item({ action: 'menu:18', label: 'Quit', icon: '󰅂' })]),
    ],
  })

export {
  BUTTON,
  call_method,
  CLIPMAN_PIXELS,
  CLIPMAN_PIXMAP,
  create_bus,
  expected_menu,
  field,
  fill,
  infer,
  ITEM_IFACE,
  item_props,
  LAYOUT,
  matches,
  menu_bus,
  MENU_IFACE,
  menu_replies,
  node,
  properties_call,
  props_of,
  register,
  reply_to,
  setup,
  variant,
}
