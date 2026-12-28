// sni-probe — register a StatusNotifierItem and a com.canonical.dbusmenu tree
// with the session's watcher. It is the end-to-end check for the bar's SNI
// strip and for dbusmenu mapping, and needs no NetworkManager or BlueZ.

import { connect } from '../src/dbus/index.js'
import { onSignal, SIG } from 'rt:os'

const SERVICE = 'org.dominux.SniProbe'
const ITEM_PATH = '/StatusNotifierItem'
const MENU_PATH = '/MenuBar'
const ITEM_IFACE = 'org.kde.StatusNotifierItem'
const MENU_IFACE = 'com.canonical.dbusmenu'
const PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties'
const WATCHER = 'org.kde.StatusNotifierWatcher'
const WATCHER_PATH = '/StatusNotifierWatcher'
const SIZE = 16
const ITEM_ID = 1
const ACTION_ID = 2
const QUIT_ID = 3

const the_error = (error) => error
const noop = () => {}

const icon_pixmap = () => {
  const argb = new Uint8Array(SIZE * SIZE * 4)
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const at = (y * SIZE + x) * 4
      const ring = Math.abs(Math.hypot(x - 7.5, y - 7.5) - 5) < 1.5
      argb[at] = ring ? 0xff : 0x00
      argb[at + 1] = ring ? 0xd3 : 0x22
      argb[at + 2] = ring ? 0xee : 0x22
      argb[at + 3] = ring ? 0xff : 0x33
    }
  }
  return [[SIZE, SIZE, argb]]
}

const item_properties = () =>
  new Map([
    ['Id', { signature: 's', value: 'sni-probe' }],
    ['Title', { signature: 's', value: 'SNI probe' }],
    ['Status', { signature: 's', value: 'Active' }],
    ['IconName', { signature: 's', value: 'network-wired' }],
    ['IconPixmap', { signature: 'a(iiay)', value: icon_pixmap() }],
    ['Menu', { signature: 'o', value: MENU_PATH }],
    ['ItemIsMenu', { signature: 'b', value: false }],
    ['Category', { signature: 's', value: 'ApplicationStatus' }],
  ])

const node = (id, label, children = []) => [
  id,
  new Map([
    ['label', { signature: 's', value: label }],
    ['enabled', { signature: 'b', value: true }],
    ['visible', { signature: 'b', value: true }],
  ]),
  children.map((child) => ({ signature: '(ia{sv}av)', value: child })),
]

const layout = () => [
  1,
  node(ITEM_ID, 'SNI probe', [node(ACTION_ID, 'Notify me'), node(QUIT_ID, 'Quit probe')]),
]

const reply = (bus, message, signature, body) =>
  bus.send({ type: 'method_return', destination: message.sender, replySerial: message.serial, signature, body })

const notify = (bus, summary, body) =>
  bus
    .call({
      destination: 'org.freedesktop.Notifications',
      path: '/org/freedesktop/Notifications',
      interface: 'org.freedesktop.Notifications',
      member: 'Notify',
      signature: 'susssasa{sv}i',
      body: [SERVICE, 0, '', summary, body, [], new Map(), 4000],
    })
    .catch(the_error)

const on_properties = (bus) => (message) => {
  if (message.member === 'GetAll') return reply(bus, message, 'a{sv}', [item_properties()])
  const value = item_properties().get(String(message.body?.[1] ?? ''))
  return value === undefined ? null : reply(bus, message, 'v', [value])
}

const on_item = (bus) => (message) => {
  if (message.member === 'Activate' || message.member === 'SecondaryActivate') {
    notify(bus, 'SNI probe', `${message.member} from the bar`)
  }
  return null
}

const on_menu = (bus, stop) => (message) => {
  switch (message.member) {
    case 'GetLayout':
      return reply(bus, message, 'u(ia{sv}av)', layout())
    case 'AboutToShow':
      return reply(bus, message, 'b', [false])
    case 'Event': {
      const [id] = message.body ?? []
      if (Number(id) === QUIT_ID) stop.value = 1
      if (Number(id) === ACTION_ID) notify(bus, 'SNI probe', 'the menu action ran')
      return reply(bus, message, '', [])
    }
    default:
      return null
  }
}

const run = async () => {
  const bus = await connect()
  if (bus instanceof Error) throw bus
  const owned = await bus.request_name(SERVICE, 0)
  if (owned instanceof Error) throw owned
  const stop = onSignal(SIG.SIGINT)
  const term = onSignal(SIG.SIGTERM)
  bus.on({ type: 'method_call', path: ITEM_PATH, interface: PROPERTIES_IFACE }, on_properties(bus))
  bus.on({ type: 'method_call', path: ITEM_PATH, interface: ITEM_IFACE }, on_item(bus))
  bus.on({ type: 'method_call', path: MENU_PATH, interface: MENU_IFACE }, on_menu(bus, stop))
  bus.call({
    destination: WATCHER,
    path: WATCHER_PATH,
    interface: WATCHER,
    member: 'RegisterStatusNotifierItem',
    signature: 's',
    body: [SERVICE],
  }).then((registered) => {
    console.log(registered instanceof Error ? `probe: ${registered.message}` : 'probe: registered')
  }).catch(noop)
  while (stop.value === 0 && term.value === 0) await bus.pump({ timeout: 200 }).catch(noop)
  await bus.release_name(SERVICE).catch(noop)
  await bus.close().catch(noop)
  return 0
}

await run().catch((error) => console.error(`probe: ${error.message}`))
