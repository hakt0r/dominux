import { create_item, ITEM_IFACES, ITEM_PATH } from './item.js'
import { ITEM_SIGNALS } from './props.js'

export const WATCHER_IFACE = 'org.kde.StatusNotifierWatcher'
export const LEGACY_WATCHER_IFACE = 'org.freedesktop.StatusNotifierWatcher'
export const WATCHER_IFACES = Object.freeze([WATCHER_IFACE, LEGACY_WATCHER_IFACE])
export const WATCHER_NAME_ORDER = Object.freeze([LEGACY_WATCHER_IFACE, WATCHER_IFACE])
export const WATCHER_PATH = '/StatusNotifierWatcher'
export const PROTOCOL_VERSION = 0

const DBUS_IFACE = 'org.freedesktop.DBus'
const PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties'
const DBUS_PATH = '/org/freedesktop/DBus'
const INVALID_ARGS = 'org.freedesktop.DBus.Error.InvalidArgs'
const UNKNOWN_METHOD = 'org.freedesktop.DBus.Error.UnknownMethod'

const the_error = (error) => error
const noop = () => {}
const address_of = (message) => String(message.body?.[0] ?? '')
const is_unique = (name) => String(name).startsWith(':')
const NAME_PRIMARY_OWNER = 1
const NAME_ALREADY_OWNER = 4
const name_owned = (reply) =>
  !(reply instanceof Error) && [NAME_PRIMARY_OWNER, NAME_ALREADY_OWNER].includes(Math.trunc(Number(reply?.code)))

const owner_of_reply = (reply) => {
  if (reply instanceof Error || reply === null || reply === undefined) return null
  const value = Array.isArray(reply) ? reply[0] : reply
  return typeof value === 'string' && value !== '' ? value : null
}

const registered_name = (entry) =>
  entry.path === ITEM_PATH ? entry.service : `${entry.service}${entry.path}`

export const create_watcher = ({
  bus,
  icon_target = undefined,
  target = undefined,
  icon_resolver = null,
  resolver = null,
  theme_resolver = null,
  milli = 1000,
  height = null,
  scale = null,
  icon_theme = 'hicolor',
  theme = undefined,
  icon_color = '#ffffff',
  color = undefined,
} = {}) => {
  const items = new Map()
  const bindings = new Map()
  const owners = new Map()
  const hosts = new Map()
  const listeners = []
  const owned_names = []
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

  const announce_host = (member) =>
    bus.emit({ path: WATCHER_PATH, interface: WATCHER_IFACE, member, signature: '', body: [] })

  const host_live = () => {
    for (const owner of hosts.values()) {
      if (owner !== null && owner !== undefined && owner !== '') return true
    }
    return false
  }

  const properties = () =>
    new Map([
      ['RegisteredStatusNotifierItems', { signature: 'as', value: [...items.values()].map(registered_name) }],
      ['IsStatusNotifierHostRegistered', { signature: 'b', value: host_live() }],
      ['ProtocolVersion', { signature: 'i', value: PROTOCOL_VERSION }],
    ])

  const announce_properties = () => {
    for (const iface of WATCHER_IFACES) {
      bus.emit({
        path: WATCHER_PATH,
        interface: PROPERTIES_IFACE,
        member: 'PropertiesChanged',
        signature: 'sa{sv}as',
        body: [iface, properties(), []],
      })
    }
  }

  const resolve_owner = async (service) => {
    if (service === '' || is_unique(service)) return service
    if (owners.has(service)) return owners.get(service)
    const owner = owner_of_reply(await bus.call({
      destination: DBUS_PATH,
      path: DBUS_PATH,
      interface: DBUS_IFACE,
      member: 'GetNameOwner',
      signature: 's',
      body: [service],
    }).catch(the_error))
    if (owner === null) return null
    owners.set(service, owner)
    return owner
  }

  const sender_owns = (entry, owner, message) => {
    const sender = String(message?.sender ?? '')
    if (sender === entry.service) return true
    return owner !== null && owner !== undefined && sender === owner
  }

  const subscribe = (entry, owner) => {
    const offs = []
    const sender = owner ?? entry.service
    for (const iface of ITEM_IFACES) {
      for (const member of ITEM_SIGNALS) {
        const rule = { type: 'signal', sender, interface: iface, member }
        const handler = (message) =>
          sender_owns(entry, owner, message) ? entry.refresh(message.member) : null
        const off = bus.on(rule, handler)
        if (typeof off === 'function') offs.push(off)
        else offs.push(noop)
      }
    }
    return () => offs.forEach((off) => off())
  }

  const watch_item = (entry, owner) => {
    const off = subscribe(entry, owner ?? null)
    bindings.set(entry.key, { off, owner: owner ?? null })
  }

  const unwatch = (key) => {
    const binding = bindings.get(key)
    if (binding !== undefined) binding.off()
    bindings.delete(key)
  }

  const forget = (key) => {
    const entry = items.get(key)
    if (entry === undefined) return
    unwatch(key)
    if (typeof entry.stop === 'function') entry.stop()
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
    const owner = await resolve_owner(service)
    const entry = create_item({
      bus,
      service,
      path,
      target: icon_target ?? target,
      milli,
      height,
      scale,
      theme: icon_theme ?? theme,
      color: icon_color ?? color,
      resolver: icon_resolver ?? resolver ?? theme_resolver,
    })
    items.set(key, entry)
    watch_item(entry, owner)
    const refreshed = await entry.refresh()
    if (refreshed instanceof Error) console.error('dominux sni: refresh failed: ' + refreshed.message)
    announce('StatusNotifierItemRegistered', key)
    announce_properties()
    return { signature: '', body: [] }
  }

  const register_item = async (message) => {
    const address = address_of(message)
    if (address === '') return new Error('sni: empty item address')
    if (!message.sender) return new Error('sni: registration without a sender')
    const path = address.startsWith('/') ? address : ITEM_PATH
    const service = address.startsWith('/') ? message.sender : address
    if (!service) return new Error('sni: registration without a sender')
    return add_item(service, path)
  }

  const register_host = async (message) => {
    const host = address_of(message)
    if (host === '') return new Error('sni: empty host service')
    if (hosts.has(host)) {
      const owner = await resolve_owner(host)
      if (owner !== null && hosts.get(host) !== owner) {
        hosts.set(host, owner)
        announce_properties()
      }
      return { signature: '', body: [] }
    }
    const owner = await resolve_owner(host)
    hosts.set(host, owner)
    announce_host('StatusNotifierHostRegistered')
    announce_properties()
    return { signature: '', body: [] }
  }

  const METHODS = {
    RegisterStatusNotifierItem: register_item,
    RegisterStatusNotifierHost: register_host,
    RegisteredStatusNotifierItems: () => ({ signature: 'as', body: [[...items.values()].map(registered_name)] }),
    IsStatusNotifierHostRegistered: () => ({ signature: 'b', body: [host_live()] }),
    ProtocolVersion: () => ({ signature: 'i', body: [PROTOCOL_VERSION] }),
  }

  const on_properties = (message) => {
    const [iface, name] = message.body ?? []
    if (!WATCHER_IFACES.includes(String(iface))) {
      return reply_error(message, UNKNOWN_METHOD, `sni: ${iface} has no properties here`)
    }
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

  const rebind_owner = async (entries, owner) => {
    const jobs = []
    for (const [key, entry] of entries) {
      unwatch(key)
      watch_item(entry, owner)
      jobs.push(Promise.resolve().then(() => entry.refresh()).catch(noop))
    }
    await Promise.all(jobs)
  }

  const drop_host = (host) => {
    if (!hosts.has(host)) return false
    hosts.delete(host)
    announce_host('StatusNotifierHostUnregistered')
    return true
  }

  const on_owner_changed = async (message) => {
    const [name, , new_owner] = message.body ?? []
    if (typeof name !== 'string' || name === '') return
    if (new_owner === '') {
      const vanished = new Set([name])
      if (owners.has(name)) owners.delete(name)
      for (const [well_known, owner] of [...owners]) {
        if (owner === name) {
          owners.delete(well_known)
          vanished.add(well_known)
        }
      }
      const removed_hosts = []
      for (const [host, owner] of [...hosts]) {
        if (host === name || owner === name || vanished.has(host)) {
          hosts.delete(host)
          removed_hosts.push(host)
        }
      }
      const targets = []
      for (const [key, entry] of items) {
        const binding = bindings.get(key)
        if (vanished.has(entry.service) || binding?.owner === name) targets.push(key)
      }
      for (const key of targets) forget(key)
      for (const host of removed_hosts) announce_host('StatusNotifierHostUnregistered')
      if (removed_hosts.length > 0) announce_properties()
      return
    }
    if (name === undefined || is_unique(name)) return
    owners.set(name, new_owner)
    const entries = [...items].filter(([, entry]) => entry.service === name)
    if (entries.length > 0) await rebind_owner(entries, new_owner)
    if (hosts.has(name)) {
      hosts.set(name, new_owner)
      announce_properties()
    }
  }

  const release_names = async () => {
    for (const name of owned_names.splice(0)) await bus.release_name(name).catch(noop)
  }

  const start = async () => {
    if (started) return true
    started = true
    const self = typeof bus.unique_name === 'string' && bus.unique_name !== '' ? bus.unique_name : null
    if (self !== null) hosts.set(self, self)
    listen({ type: 'signal', path: DBUS_PATH, interface: DBUS_IFACE, member: 'NameOwnerChanged' }, on_owner_changed)
    for (const iface of WATCHER_IFACES) {
      listen({ type: 'method_call', path: WATCHER_PATH, interface: iface }, on_call)
    }
    listen({ type: 'method_call', path: WATCHER_PATH, interface: PROPERTIES_IFACE }, on_properties)
    for (const name of WATCHER_NAME_ORDER) {
      const owned = await bus.request_name(name, 0).catch(the_error)
      if (!name_owned(owned)) {
        await stop()
        if (owned instanceof Error) return owned
        const detail = `${name} is already owned on the bus`
        return Object.assign(new Error(`sni: ${detail}`), { code: 'name-taken', name })
      }
      owned_names.push(name)
    }
    if (self !== null) announce_host('StatusNotifierHostRegistered')
    announce_properties()
    return true
  }

  const stop = async () => {
    if (!started) return
    started = false
    for (const off of listeners.splice(0)) off()
    for (const entry of items.values()) if (typeof entry.stop === 'function') entry.stop()
    for (const binding of bindings.values()) binding.off()
    bindings.clear()
    items.clear()
    owners.clear()
    hosts.clear()
    await release_names()
  }

  const lookup = (key) => items.get(String(key)) ?? new Error(`sni: unknown item ${key}`)

  const through = async (key, fn) => {
    const entry = lookup(key)
    return entry instanceof Error ? entry : fn(entry)
  }

  return Object.freeze({
    start,
    stop,
    pump: async () => bus.pump(),
    items: () => [...items.values()].map((entry) => entry.record()),
    record: (key) => {
      const entry = items.get(String(key))
      return entry === undefined ? null : entry.record()
    },
    menu_for: (key) => through(key, (entry) => entry.menu()),
    activate: (key, x, y) => through(key, (entry) => entry.activate(x, y)),
    secondary: (key, x, y) => through(key, (entry) => entry.secondary(x, y)),
    context: (key, x, y) => through(key, (entry) => entry.context(x, y)),
    scroll: (key, delta, orientation) => through(key, (entry) => entry.scroll(delta, orientation)),
    select: (key, action) => through(key, (entry) => entry.select(action)),
    menu_about_to_show: (key, node_id) => through(key, (entry) => entry.about_to_show(node_id)),
    menu_about_to_show_group: (key, ids) => through(key, (entry) => entry.about_to_show_group(ids)),
    menu_properties: (key) => through(key, (entry) => entry.menu_properties()),
    menu_group_properties: (key, ids, names) => through(key, (entry) => entry.group_properties(ids, names)),
    menu_revision: (key) => {
      const entry = items.get(String(key))
      return entry === undefined ? null : entry.menu_revision()
    },
    menu_dirty: (key) => {
      const entry = items.get(String(key))
      return entry === undefined ? false : entry.menu_dirty()
    },
  })
}

export { registered_name }
