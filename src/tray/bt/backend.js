// backend — a live BlueZ object map. GetManagedObjects seeds it once; the
// ObjectManager and PropertiesChanged signals keep it current. Actions are
// serialized per adapter/address so the tray never has two operations in flight.

import {
  ADAPTER_IFACE, BATTERY_IFACE, BLUEZ, DEVICE_IFACE, MEDIA_CONTROL_IFACE, OBJECT_MANAGER, PROPERTIES,
  ROOT_PATH, call, properties_of, set_property, variant,
} from './bluez.js'
import { adapter_from, compare_devices, device_from } from './device.js'

const DISCOVERY_MS = 30000
const PAIR_TIMEOUT_MS = 25000
const the_noop = () => {}
const the_error = (error) => error

const named = (name, detail) => {
  const error = new Error(detail || name)
  error.name = name
  return error
}

const missing_adapter = () => named('org.bluez.Error.DoesNotExist', 'no Bluetooth adapter')
const missing_device = (address) => named('org.bluez.Error.DoesNotExist', `unknown device ${address}`)

const battery_of = (props) => {
  const value = props?.Percentage
  return Number.isInteger(value) && value >= 0 && value <= 100 ? value : null
}

export const create_backend = ({ bus, now = Date.now, discovery_ms = DISCOVERY_MS } = {}) => {
  const raw = new Map()
  const adapters = new Map()
  const devices = new Map()
  const queues = new Map()
  let listening = false
  let loaded = false
  let discovery_deadline = 0

  const materialize = (path) => {
    const interfaces = raw.get(path)
    if (interfaces === undefined) {
      adapters.delete(path)
      devices.delete(path)
      return
    }
    const adapter_props = interfaces.get(ADAPTER_IFACE)
    if (adapter_props === undefined) adapters.delete(path)
    else adapters.set(path, adapter_from(path, adapter_props))
    const device_props = interfaces.get(DEVICE_IFACE)
    if (device_props === undefined) {
      devices.delete(path)
      return
    }
    const battery = battery_of(interfaces.get(BATTERY_IFACE))
    devices.set(path, device_from(path, device_props, battery, interfaces.has(MEDIA_CONTROL_IFACE)))
  }

  const apply_added = (path, interfaces) => {
    const merged = raw.get(path) ?? new Map()
    for (const [iface, props] of interfaces instanceof Map ? interfaces : []) merged.set(iface, properties_of(props))
    raw.set(path, merged)
    materialize(path)
  }

  const apply_removed = (path, ifaces) => {
    const merged = raw.get(path)
    if (merged === undefined) return
    for (const iface of Array.isArray(ifaces) ? ifaces : []) merged.delete(iface)
    if (merged.size === 0) raw.delete(path)
    materialize(path)
  }

  const apply_changed = (path, iface, changed, invalidated) => {
    const merged = raw.get(path) ?? new Map()
    const props = { ...(merged.get(iface) ?? {}), ...properties_of(changed) }
    for (const name of Array.isArray(invalidated) ? invalidated : []) delete props[name]
    merged.set(iface, props)
    raw.set(path, merged)
    materialize(path)
  }

  const patch = (path, iface, values) => {
    const merged = raw.get(path) ?? new Map()
    merged.set(iface, { ...(merged.get(iface) ?? {}), ...values })
    raw.set(path, merged)
    materialize(path)
  }

  const read_objects = async () => {
    const reply = await call(bus, ROOT_PATH, OBJECT_MANAGER, 'GetManagedObjects')
    if (reply instanceof Error) return reply
    const objects = reply[0]
    if (!(objects instanceof Map)) return new Error('bluez: GetManagedObjects returned no object map')
    raw.clear()
    for (const [path, interfaces] of objects) apply_added(path, interfaces)
    return true
  }

  const listen = () => {
    if (listening) return
    listening = true
    bus.on({ type: 'signal', sender: BLUEZ, interface: OBJECT_MANAGER, member: 'InterfacesAdded' },
      (info) => apply_added(info.body?.[0], info.body?.[1]))
    bus.on({ type: 'signal', sender: BLUEZ, interface: OBJECT_MANAGER, member: 'InterfacesRemoved' },
      (info) => apply_removed(info.body?.[0], info.body?.[1]))
    bus.on({ type: 'signal', interface: PROPERTIES, member: 'PropertiesChanged' },
      (info) => apply_changed(info.path, info.body?.[0], info.body?.[1], info.body?.[2]))
  }

  const start = async () => {
    if (loaded) return true
    listen()
    const reply = await read_objects()
    if (reply instanceof Error) return reply
    loaded = true
    return true
  }

  const serialize = (key, task) => {
    const previous = queues.get(key) ?? Promise.resolve()
    const next = previous.then(task, task)
    const settled = next.then(the_noop, the_noop)
    queues.set(key, settled)
    settled.then(() => {
      if (queues.get(key) === settled) queues.delete(key)
    })
    return next
  }

  const adapter = () => [...adapters.values()][0] ?? null
  const devices_of = () => [...devices.values()].sort(compare_devices)
  const device = (address) => devices_of().find((entry) => entry.address === String(address).toUpperCase()) ?? null
  const record = (path) => devices.get(path) ?? adapters.get(path) ?? null

  const on_adapter = (target, name, signature, value) =>
    serialize(`adapter:${target.path}`, async () => {
      const result = await set_property(bus, target.path, ADAPTER_IFACE, name, signature, value)
      if (!(result instanceof Error)) patch(target.path, ADAPTER_IFACE, { [name]: value })
      return result
    })

  const power = async (on, options = {}) => {
    const target = adapter()
    if (target === null) return missing_adapter()
    const changed = await on_adapter(target, 'Powered', 'b', on)
    if (changed instanceof Error || !on || options.pairable !== true) return changed
    return on_adapter(target, 'Pairable', 'b', true)
  }

  const ensure_powered = async () => {
    const target = adapter()
    if (target === null) return missing_adapter()
    return target.powered ? undefined : power(true, { pairable: true })
  }

  const set_discoverable = (on) => {
    const target = adapter()
    return target === null ? missing_adapter() : on_adapter(target, 'Discoverable', 'b', on)
  }

  const set_pairable = (on) => {
    const target = adapter()
    return target === null ? missing_adapter() : on_adapter(target, 'Pairable', 'b', on)
  }

  const start_discovery = async (options = {}) => {
    const target = adapter()
    if (target === null) return missing_adapter()
    return serialize(`adapter:${target.path}`, async () => {
      const filter = new Map([
        ['Transport', variant('s', options.transport ?? 'auto')],
        ['DuplicateData', variant('b', false)],
      ])
      await call(bus, target.path, ADAPTER_IFACE, 'SetDiscoveryFilter', 'a{sv}', [filter])
      const started = await call(bus, target.path, ADAPTER_IFACE, 'StartDiscovery')
      if (!(started instanceof Error)) {
        discovery_deadline = now() + discovery_ms
        patch(target.path, ADAPTER_IFACE, { Discovering: true })
      }
      return started
    })
  }

  const stop_discovery = async () => {
    const target = adapter()
    if (target === null) return missing_adapter()
    discovery_deadline = 0
    return serialize(`adapter:${target.path}`, async () => {
      const stopped = await call(bus, target.path, ADAPTER_IFACE, 'StopDiscovery')
      if (!(stopped instanceof Error)) patch(target.path, ADAPTER_IFACE, { Discovering: false })
      return stopped
    })
  }

  const tick = (at = now()) => {
    if (discovery_deadline === 0 || at < discovery_deadline) return
    discovery_deadline = 0
    const target = adapter()
    if (target !== null && target.discovering) stop_discovery().catch(the_error)
  }

  const with_device = (address, task) => {
    const entry = device(address)
    return entry === null ? Promise.resolve(missing_device(address)) : task(entry)
  }

  const device_call = (entry, member, timeout) =>
    serialize(entry.address, async () => {
      const result = await call(bus, entry.path, DEVICE_IFACE, member, '', [], timeout)
      if (!(result instanceof Error)) patch_device(entry, member)
      return result
    })

  const patch_device = (entry, member) => {
    if (member === 'Pair') return patch(entry.path, DEVICE_IFACE, { Paired: true })
    if (member === 'Connect') return patch(entry.path, DEVICE_IFACE, { Connected: true })
    if (member === 'Disconnect') return patch(entry.path, DEVICE_IFACE, { Connected: false, ServicesResolved: false })
    return undefined
  }

  const pair = (address) => with_device(address, (entry) => device_call(entry, 'Pair', PAIR_TIMEOUT_MS))
  const connect = (address) => with_device(address, (entry) => device_call(entry, 'Connect', PAIR_TIMEOUT_MS))
  const disconnect = (address) => with_device(address, (entry) => device_call(entry, 'Disconnect'))

  const set_device_property = (address, name, signature, value) =>
    with_device(address, (entry) =>
      serialize(entry.address, async () => {
        const result = await set_property(bus, entry.path, DEVICE_IFACE, name, signature, value)
        if (!(result instanceof Error)) patch(entry.path, DEVICE_IFACE, { [name]: value })
        return result
      }))

  const set_trusted = (address, value) => set_device_property(address, 'Trusted', 'b', value)
  const set_alias = (address, value) => set_device_property(address, 'Alias', 's', value)

  const remove_device = (address) =>
    with_device(address, (entry) => {
      const adapter_path = entry.adapter_path || adapter()?.path
      if (!adapter_path) return Promise.resolve(missing_adapter())
      return serialize(entry.address, async () => {
        const removed = await call(bus, adapter_path, ADAPTER_IFACE, 'RemoveDevice', 'o', [entry.path])
        if (!(removed instanceof Error)) {
          raw.delete(entry.path)
          materialize(entry.path)
        }
        return removed
      })
    })

  const best_known = () => {
    const candidates = devices_of().filter((entry) => !entry.connected)
    const paired = candidates.filter((entry) => entry.paired)
    return paired[0] ?? candidates[0] ?? null
  }

  return Object.freeze({
    start,
    tick,
    adapter,
    devices: devices_of,
    device,
    record,
    power,
    ensure_powered,
    set_discoverable,
    set_pairable,
    start_discovery,
    stop_discovery,
    pair,
    connect,
    disconnect,
    set_trusted,
    set_alias,
    remove_device,
    best_known,
  })
}
