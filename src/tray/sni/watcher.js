// watcher — owns org.kde.StatusNotifierWatcher. Items register either by bus
// name or by object path on the caller; the watcher keeps their last known
// properties and announces arrivals and departures on the same object.

import { create_item, ITEM_IFACES, ITEM_PATH } from './item.js'

export const WATCHER_IFACE = 'org.kde.StatusNotifierWatcher'
export const WATCHER_PATH = '/StatusNotifierWatcher'
export const PROTOCOL_VERSION = 0

const ITEM_SIGNALS = Object.freeze(['NewIcon', 'NewTitle', 'NewStatus', 'NewToolTip'])
const DBUS_IFACE = 'org.freedesktop.DBus'
const PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties'
const DBUS_PATH = '/org/freedesktop/DBus'
const INVALID_ARGS = 'org.freedesktop.DBus.Error.InvalidArgs'
const UNKNOWN_METHOD = 'org.freedesktop.DBus.Error.UnknownMethod'

const the_error = (error) => error
const noop = () => {}
const address_of = (message) => String(message.body?.[0] ?? '')

export const create_watcher = ({ bus }) => {
  const items = new Map()
  const bindings = new Map()
  const hosts = new Set()
  const listeners = []
  let started = false

  const listen = (rule, handler) => {
    const off = bus.on(rule, handler)
    if (typeof off === 'function') listeners.push(off)
  }

  const reply = (message, signature, body) =>
    bus.send({ type: 'method_return', destination: message.sender, replySerial: message.serial, signature, body })

  const reply_error = (message, errorName, reason) =>
    bus.send({
      type: 'error',
      destination: message.sender,
      replySerial: message.serial,
      errorName,
      signature: 's',
      body: [reason],
    })

  const announce = (member, key) =>
    bus.emit({ path: WATCHER_PATH, interface: WATCHER_IFACE, member, signature: 's', body: [key] })

  const properties = () =>
    new Map([
      ['RegisteredStatusNotifierItems', { signature: 'as', value: [...items.keys()] }],
      ['IsStatusNotifierHostRegistered', { signature: 'b', value: hosts.size > 0 }],
      ['ProtocolVersion', { signature: 'i', value: PROTOCOL_VERSION }],
    ])

  const announce_properties = () =>
    bus.emit({
      path: WATCHER_PATH,
      interface: PROPERTIES_IFACE,
      member: 'PropertiesChanged',
      signature: 'sa{sv}as',
      body: [WATCHER_IFACE, properties(), []],
    })

  const watch_item = (entry) => {
    const offs = []
    for (const iface of ITEM_IFACES) {
      for (const member of ITEM_SIGNALS) {
        offs.push(bus.on({ type: 'signal', sender: entry.service, interface: iface, member }, () => entry.refresh()))
      }
    }
    bindings.set(entry.key, () => offs.forEach((off) => off()))
  }

  const forget = (key) => {
    const off = bindings.get(key)
    if (off !== undefined) off()
    bindings.delete(key)
    items.delete(key)
    announce('StatusNotifierItemUnregistered', key)
    announce_properties()
  }

  const add_item = async (service, path) => {
    const key = `${service}:${path}`
    const existing = items.get(key)
    if (existing !== undefined) {
      await existing.refresh()
      return { signature: '', body: [] }
    }
    const entry = create_item({ bus, service, path })
    items.set(key, entry)
    watch_item(entry)
    await entry.refresh()
    announce('StatusNotifierItemRegistered', key)
    announce_properties()
    return { signature: '', body: [] }
  }

  const register_item = async (message) => {
    const address = address_of(message)
    if (address === '') return new Error('sni: empty item address')
    const path = address.startsWith('/') ? address : ITEM_PATH
    const service = address.startsWith('/') ? message.sender : address
    if (!service) return new Error('sni: registration without a sender')
    return add_item(service, path)
  }

  const register_host = (message) => {
    const host = address_of(message)
    if (host === '') return new Error('sni: empty host service')
    hosts.add(host)
    announce_properties()
    return { signature: '', body: [] }
  }

  const METHODS = {
    RegisterStatusNotifierItem: register_item,
    RegisterStatusNotifierHost: register_host,
    RegisteredStatusNotifierItems: () => ({ signature: 'as', body: [[...items.keys()]] }),
    IsStatusNotifierHostRegistered: () => ({ signature: 'b', body: [hosts.size > 0] }),
    ProtocolVersion: () => ({ signature: 'i', body: [PROTOCOL_VERSION] }),
  }

  const on_properties = (message) => {
    const [iface, name] = message.body ?? []
    if (iface !== WATCHER_IFACE) return reply_error(message, UNKNOWN_METHOD, `sni: ${iface} has no properties here`)
    if (message.member === 'GetAll') return reply(message, 'a{sv}', [properties()])
    const value = properties().get(String(name))
    if (value === undefined) return reply_error(message, INVALID_ARGS, `sni: unknown property ${name}`)
    return reply(message, 'v', [value])
  }

  const on_call = async (message) => {
    const handler = METHODS[message.member]
    if (handler === undefined) return reply_error(message, UNKNOWN_METHOD, `sni: ${message.member} is not served`)
    const result = await handler(message)
    if (result instanceof Error) return reply_error(message, INVALID_ARGS, result.message)
    return reply(message, result.signature, result.body)
  }

  const on_owner_changed = (message) => {
    const [name, , owner] = message.body ?? []
    if (owner !== '') return
    hosts.delete(name)
    for (const [key, entry] of [...items]) if (entry.service === name) forget(key)
  }

  const start = async () => {
    if (started) return true
    started = true
    listen({ type: 'signal', path: DBUS_PATH, interface: DBUS_IFACE, member: 'NameOwnerChanged' }, on_owner_changed)
    listen({ type: 'method_call', path: WATCHER_PATH, interface: WATCHER_IFACE }, on_call)
    listen({ type: 'method_call', path: WATCHER_PATH, interface: PROPERTIES_IFACE }, on_properties)
    const owned = await bus.request_name(WATCHER_IFACE, 0).catch(the_error)
    if (owned instanceof Error) return owned
    if (typeof bus.unique_name === 'string' && bus.unique_name !== '') hosts.add(bus.unique_name)
    announce_properties()
    return true
  }

  const stop = async () => {
    if (!started) return
    started = false
    for (const off of listeners.splice(0)) off()
    for (const off of bindings.values()) off()
    bindings.clear()
    items.clear()
    hosts.clear()
    await bus.release_name(WATCHER_IFACE).catch(noop)
  }

  const lookup = (key) => items.get(String(key)) ?? new Error(`sni: unknown item ${key}`)

  return Object.freeze({
    start,
    stop,
    pump: async () => bus.pump(),
    items: () => [...items.values()].map((entry) => entry.record()),
    menu_for: async (key) => {
      const entry = lookup(key)
      return entry instanceof Error ? entry : entry.menu()
    },
    activate: async (key, x, y) => {
      const entry = lookup(key)
      return entry instanceof Error ? entry : entry.activate(x, y)
    },
    secondary: async (key, x, y) => {
      const entry = lookup(key)
      return entry instanceof Error ? entry : entry.secondary(x, y)
    },
    select: async (key, action) => {
      const entry = lookup(key)
      return entry instanceof Error ? entry : entry.select(action)
    },
  })
}
