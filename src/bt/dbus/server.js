import {
  bluez_error,
  DBUS_IFACE,
  DBUS_PATH,
  error_name,
  error_reason,
  INTROSPECTABLE,
  OBJECT_MANAGER,
  PROPERTIES,
  ROOT_PATH,
} from './names.js'
import { create_object_tree } from './objects.js'
import { introspect_xml } from './introspect.js'
import { attempt, noop } from '../../async.js'
const EMPTY_BODY = []
const result = (signature = '', body = EMPTY_BODY, fds = []) => ({ signature, body, fds })
const quiet = (sent) => {
  if (sent !== null && typeof sent === 'object' && typeof sent.catch === 'function') sent.catch(noop)
  return sent
}
const emit_quiet = (bus, fields) =>
  quiet(typeof bus.emit === 'function' ? bus.emit(fields) : bus.send({ type: 'signal', ...fields }))
const reply = (bus, message, value) =>
  quiet(
    bus.send({
      type: 'method_return',
      destination: message.sender,
      replySerial: message.serial,
      signature: value.signature,
      body: value.body,
      ...(Array.isArray(value.fds) && value.fds.length > 0 ? { fds: value.fds, unixFds: value.fds.length } : {}),
    }),
  )
const reply_error = (bus, message, name, reason) =>
  quiet(
    bus.send({
      type: 'error',
      destination: message.sender,
      replySerial: message.serial,
      errorName: name,
      signature: 's',
      body: [reason],
    }),
  )
const same_value = (left, right) => {
  if (left === right) return true
  if (left instanceof Uint8Array && right instanceof Uint8Array) {
    return left.length === right.length && left.every((byte, index) => byte === right[index])
  }
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => same_value(value, right[index]))
  }
  if (left instanceof Map && right instanceof Map) {
    return left.size === right.size &&
      [...left].every(([key, value]) => right.has(key) && same_value(value, right.get(key)))
  }
  return false
}
const variant_changed = (before, after) => {
  if (before == null) return after != null
  if (after == null) return true
  return !same_value(before.signature, after.signature) || !same_value(before.value, after.value)
}
export const create_server = ({ bus, now = Date.now } = {}) => {
  const tree = create_object_tree()
  const disconnects = new Set()
  const listeners = []
  let started = false
  const method_result = (value) => {
    if (value instanceof Error) return value
    if (value == null || value === true) return result()
    if (typeof value === 'object' && ('signature' in value || 'body' in value || 'fds' in value)) {
      return result(value.signature ?? '', value.body ?? EMPTY_BODY, value.fds ?? [])
    }
    return result()
  }
  const read_property = (path, iface, name) => {
    const def = tree.definition(path, iface)
    if (def === null) return bluez_error('UnknownMethod', `${path} has no ${iface}`)
    const value = tree.property(path, iface, name)
    if (value === undefined) return bluez_error('InvalidArgs', `${iface}.${name} is not a property`)
    if (value === null) return bluez_error('InvalidArgs', `${iface}.${name} is not present`)
    return value
  }
  const get_property = (path, message) => {
    const [iface, name] = message.body ?? []
    const value = read_property(path, String(iface ?? ''), String(name ?? ''))
    return value instanceof Error ? value : result('v', [value])
  }
  const get_all = (path, message) => {
    const [iface] = message.body ?? []
    const def = tree.definition(path, String(iface ?? ''))
    if (def === null) return bluez_error('UnknownMethod', `${path} has no ${iface}`)
    return result('a{sv}', [tree.properties(path, String(iface)) ?? new Map()])
  }
  const set_property = async (path, message) => {
    const [iface, name, variant] = message.body ?? []
    const interface_name = String(iface ?? '')
    const property_name = String(name ?? '')
    const def = tree.definition(path, interface_name)
    if (def === null) return bluez_error('UnknownMethod', `${path} has no ${interface_name}`)
    const prop = def.properties?.[property_name]
    if (prop === undefined) return bluez_error('InvalidArgs', `${interface_name}.${property_name} is not a property`)
    if (typeof prop.set !== 'function') {
      return bluez_error('InvalidArgs', `${interface_name}.${property_name} is read-only`)
    }
    if (variant?.signature !== prop.signature) {
      return bluez_error('InvalidArguments', `${interface_name}.${property_name} expects ${prop.signature}`)
    }
    const before = tree.property(path, interface_name, property_name)
    const info = {
      path,
      interface: interface_name,
      name: property_name,
      sender: message.sender ?? '',
      message,
      server,
      tree,
      now,
    }
    const value = await attempt(() => prop.set(variant.value, info))
    if (value instanceof Error) return value
    if (variant_changed(before, tree.property(path, interface_name, property_name))) {
      tree.notify(path, interface_name, property_name)
    }
    return result()
  }
  const properties_call = (path, message) => {
    if (message.member === 'Get') return get_property(path, message)
    if (message.member === 'GetAll') return get_all(path, message)
    if (message.member === 'Set') return set_property(path, message)
    return bluez_error('UnknownMethod', `${PROPERTIES}.${message.member} is not served`)
  }
  const introspect_call = (path, message) =>
    message.member === 'Introspect'
      ? result('s', [introspect_xml(path, tree)])
      : bluez_error('UnknownMethod', `${INTROSPECTABLE}.${message.member} is not served`)
  const object_manager_call = (path, message) => {
    if (path !== ROOT_PATH) return bluez_error('UnknownMethod', `${OBJECT_MANAGER} lives at /`)
    return message.member === 'GetManagedObjects'
      ? result('a{oa{sa{sv}}}', [tree.managed_objects()])
      : bluez_error('UnknownMethod', `${OBJECT_MANAGER}.${message.member} is not served`)
  }
  const method_call = async (path, message) => {
    const iface = String(message.interface ?? '')
    if (iface === PROPERTIES) return properties_call(path, message)
    if (iface === INTROSPECTABLE) return introspect_call(path, message)
    if (iface === OBJECT_MANAGER) return object_manager_call(path, message)
    const def = tree.definition(path, iface)
    if (def === null) return bluez_error('UnknownMethod', `${path} has no ${iface}`)
    const method = def.methods?.[message.member]
    if (method === undefined) return bluez_error('UnknownMethod', `${iface}.${message.member} is not served`)
    if ((method.in ?? '') !== (message.signature ?? '')) {
      return bluez_error('InvalidArguments', `${iface}.${message.member} expects ${method.in ?? ''}`)
    }
    const context = {
      path,
      interface: iface,
      member: message.member,
      sender: message.sender ?? '',
      message,
      server,
      tree,
      now,
    }
    const value = await attempt(() => method.handler(message, context))
    return method_result(value)
  }
  const route = async (message) => {
    const path = String(message.path ?? '')
    if (path === ROOT_PATH) {
      if (message.interface === OBJECT_MANAGER) return object_manager_call(path, message)
      if (message.interface === INTROSPECTABLE) return introspect_call(path, message)
      return bluez_error('UnknownMethod', `${path} has no ${message.interface}`)
    }
    if (!tree.has(path)) return bluez_error('UnknownObject', `unknown object ${path}`)
    return method_call(path, message)
  }
  const handle_call = async (message) => {
    const value = await route(message)
    if (value instanceof Error) return reply_error(bus, message, error_name(value), error_reason(value))
    return reply(bus, message, value)
  }
  const flush = () => {
    const events = tree.drain()
    const emit = (fields) => emit_quiet(bus, fields)
    for (const event of events.removed) {
      emit({
        path: ROOT_PATH,
        interface: OBJECT_MANAGER,
        member: 'InterfacesRemoved',
        signature: 'oas',
        body: [event.path, event.interfaces],
      })
    }
    for (const event of events.added) {
      emit({
        path: ROOT_PATH,
        interface: OBJECT_MANAGER,
        member: 'InterfacesAdded',
        signature: 'oa{sa{sv}}',
        body: [event.path, event.interfaces],
      })
    }
    for (const event of events.changed) {
      emit({
        path: event.path,
        interface: PROPERTIES,
        member: 'PropertiesChanged',
        signature: 'sa{sv}as',
        body: [event.interface, event.changed, event.invalidated],
      })
    }
    return events.removed.length + events.added.length + events.changed.length
  }
  const on_owner_changed = (message) => {
    const [name, , owner] = message.body ?? []
    if (owner !== '') return
    for (const handler of [...disconnects]) {
      attempt(() => handler(String(name ?? ''))).catch(noop)
    }
  }
  const start = () => {
    if (started) return true
    started = true
    listeners.push(bus.on({ type: 'method_call' }, handle_call))
    listeners.push(
      bus.on({ type: 'signal', path: DBUS_PATH, interface: DBUS_IFACE, member: 'NameOwnerChanged' }, on_owner_changed),
    )
    return true
  }
  const stop = () => {
    if (!started) return false
    started = false
    for (const off of listeners.splice(0)) if (typeof off === 'function') off()
    return true
  }
  const on_disconnect = (handler) => {
    disconnects.add(handler)
    return () => {
      disconnects.delete(handler)
    }
  }
  const signal = (path, iface, member, signature = '', body = EMPTY_BODY) =>
    emit_quiet(bus, { path, interface: iface, member, signature, body })
  const tree_forward = (name) => (...args) => tree[name](...args)
  const server = {
    tree,
    start,
    stop,
    flush,
    now,
    add_interface: tree_forward('add_interface'),
    remove_interface: tree_forward('remove_interface'),
    remove_object: tree_forward('remove_object'),
    notify: tree_forward('notify'),
    definition: tree_forward('definition'),
    property: tree_forward('property'),
    properties: tree_forward('properties'),
    managed_objects: () => tree.managed_objects(),
    on_disconnect,
    signal,
  }
  return server
}
