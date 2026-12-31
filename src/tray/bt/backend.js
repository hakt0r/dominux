import { noop, the_error } from '../../async.js'
import {
  ADAPTER_IFACE,
  BATTERY_IFACE,
  BLUEZ,
  call,
  DEVICE_IFACE,
  MEDIA_CONTROL_IFACE,
  OBJECT_MANAGER,
  PROPERTIES,
  properties_of,
  ROOT_PATH,
  set_property,
  UI_TIMEOUT_MS,
  variant,
} from './bluez.js'
import { adapter_from, compare_devices, device_from } from './device.js'
const DISCOVERY_MS = 30000
const PAIR_TIMEOUT_MS = 25000
const ALREADY_EXISTS = 'org.bluez.Error.AlreadyExists'
const IN_PROGRESS = 'org.bluez.Error.InProgress'
const FAILED = 'org.bluez.Error.Failed'
const error_name = (value) => (value instanceof Error ? String(value.name ?? '') : '')
const already_running = (value) => {
  const name = error_name(value)
  return name === ALREADY_EXISTS || name === IN_PROGRESS
}
const no_discovery = (value) =>
  error_name(value) === FAILED && /no discovery started|not discovering/i.test(String(value?.message ?? ''))
const named = (name, detail) => Object.assign(new Error(detail || name), { name })
const missing_adapter = () => named('org.bluez.Error.DoesNotExist', 'no Bluetooth adapter')
const missing_device = (address) => named('org.bluez.Error.DoesNotExist', `unknown device ${address}`)
const battery_of = (props) =>
  Number.isInteger(props?.Percentage) && props.Percentage >= 0 && props.Percentage <= 100 ? props.Percentage : null
const same_value = (left, right) =>
  left === right ||
  (Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
    left.every((value, index) => value === right[index]))
const same_record = (left, right) =>
  left === right ||
  (left != null && right != null && Object.keys(left).length === Object.keys(right).length &&
    Object.keys(left).every((key) => same_value(left[key], right[key])))
const set_record = (map, path, next) => {
  if (next === null) return map.delete(path)
  if (same_record(map.get(path), next)) return false
  map.set(path, next)
  return true
}
const adapter_record = (path, interfaces) => {
  const props = interfaces.get(ADAPTER_IFACE)
  return props === undefined ? null : adapter_from(path, props)
}
const device_record = (path, interfaces) => {
  const props = interfaces.get(DEVICE_IFACE)
  if (props === undefined) return null
  return device_from(path, props, battery_of(interfaces.get(BATTERY_IFACE)), interfaces.has(MEDIA_CONTROL_IFACE))
}
export const create_backend = (
  { bus, now = Date.now, discovery_ms = DISCOVERY_MS, on_change = noop } = {},
) => {
  const raw = new Map()
  const adapters = new Map()
  const devices = new Map()
  const queues = new Map()
  let listening = false
  let loading = false
  let loaded = false
  let discovery_deadline = 0
  const materialize = (path) => {
    const interfaces = raw.get(path) ?? null
    const adapter_changed = set_record(adapters, path, interfaces === null ? null : adapter_record(path, interfaces))
    const device_changed = set_record(devices, path, interfaces === null ? null : device_record(path, interfaces))
    if (loading === false && (adapter_changed || device_changed)) on_change()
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
    const reply = await call(bus, ROOT_PATH, OBJECT_MANAGER, 'GetManagedObjects', '', [], UI_TIMEOUT_MS)
    if (reply instanceof Error) return reply
    const objects = reply[0]
    if (!(objects instanceof Map)) return new Error('Bluetooth service returned no object map')
    loading = true
    raw.clear()
    for (const [path, interfaces] of objects) apply_added(path, interfaces)
    loading = false
    return true
  }
  const listen = () => {
    if (listening) return
    listening = true
    bus.on(
      { type: 'signal', sender: BLUEZ, interface: OBJECT_MANAGER, member: 'InterfacesAdded' },
      (info) => apply_added(info.body?.[0], info.body?.[1]),
    )
    bus.on(
      { type: 'signal', sender: BLUEZ, interface: OBJECT_MANAGER, member: 'InterfacesRemoved' },
      (info) => apply_removed(info.body?.[0], info.body?.[1]),
    )
    bus.on(
      { type: 'signal', interface: PROPERTIES, member: 'PropertiesChanged' },
      (info) => apply_changed(info.path, info.body?.[0], info.body?.[1], info.body?.[2]),
    )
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
    const settled = next.then(noop, noop)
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
      const result = await set_property(bus, target.path, ADAPTER_IFACE, name, signature, value, UI_TIMEOUT_MS)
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
  const with_adapter = (name, value) => {
    const target = adapter()
    return target === null ? missing_adapter() : on_adapter(target, name, 'b', value)
  }
  const set_discoverable = (on) => with_adapter('Discoverable', on)
  const set_pairable = (on) => with_adapter('Pairable', on)
  const start_discovery = async (options = {}) => {
    const target = adapter()
    if (target === null) return missing_adapter()
    return serialize(`adapter:${target.path}`, async () => {
      const was_discovering = target.discovering === true
      const previous_deadline = discovery_deadline
      const filter = new Map([['Transport', variant('s', options.transport ?? 'auto')], [
        'DuplicateData',
        variant('b', false),
      ]])
      // Patch optimistically and arm the stop deadline before the D-Bus round trip.
      discovery_deadline = now() + discovery_ms
      patch(target.path, ADAPTER_IFACE, { Discovering: true })
      const restore = () => {
        discovery_deadline = previous_deadline
        if (!was_discovering) patch(target.path, ADAPTER_IFACE, { Discovering: false })
      }
      const filtered = await call(
        bus,
        target.path,
        ADAPTER_IFACE,
        'SetDiscoveryFilter',
        'a{sv}',
        [filter],
        UI_TIMEOUT_MS,
      )
      if (filtered instanceof Error) {
        restore()
        return filtered
      }
      const started = await call(bus, target.path, ADAPTER_IFACE, 'StartDiscovery', '', [], UI_TIMEOUT_MS)
      if (started instanceof Error && !already_running(started)) {
        restore()
        return started
      }
      discovery_deadline = now() + discovery_ms
      patch(target.path, ADAPTER_IFACE, { Discovering: true })
      return started instanceof Error ? [] : started
    })
  }
  const stop_discovery = async () => {
    const target = adapter()
    if (target === null) return missing_adapter()
    discovery_deadline = 0
    return serialize(`adapter:${target.path}`, async () => {
      if (target.discovering !== true) {
        patch(target.path, ADAPTER_IFACE, { Discovering: false })
        return []
      }
      const stopped = await call(bus, target.path, ADAPTER_IFACE, 'StopDiscovery', '', [], UI_TIMEOUT_MS)
      if (stopped instanceof Error && !already_running(stopped) && !no_discovery(stopped)) return stopped
      patch(target.path, ADAPTER_IFACE, { Discovering: false })
      return stopped instanceof Error ? [] : stopped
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
  const patch_device = (entry, member) => {
    if (member === 'Pair') return patch(entry.path, DEVICE_IFACE, { Paired: true })
    if (member === 'Connect') return patch(entry.path, DEVICE_IFACE, { Connected: true })
    if (member === 'Disconnect') return patch(entry.path, DEVICE_IFACE, { Connected: false, ServicesResolved: false })
    return undefined
  }
  const device_call = (entry, member, timeout = UI_TIMEOUT_MS) =>
    serialize(entry.address, async () => {
      if (member === 'Pair' && entry.paired === true) return []
      if (member === 'Connect' && entry.connected === true) return []
      if (member === 'Disconnect' && entry.connected !== true) return []
      const result = await call(bus, entry.path, DEVICE_IFACE, member, '', [], timeout)
      if (!(result instanceof Error)) return patch_device(entry, member) ?? result
      if (already_running(result)) {
        patch_device(entry, member)
        return []
      }
      return result
    })
  const pair = (address) => with_device(address, (entry) => device_call(entry, 'Pair', PAIR_TIMEOUT_MS))
  const connect = (address) => with_device(address, (entry) => device_call(entry, 'Connect', PAIR_TIMEOUT_MS))
  const disconnect = (address) => with_device(address, (entry) => device_call(entry, 'Disconnect'))
  const set_device_property = (address, name, signature, value) =>
    with_device(address, (entry) =>
      serialize(entry.address, async () => {
        if (name === 'Trusted' && entry.trusted === (value === true)) return []
        if (name === 'Alias' && entry.alias === String(value)) return []
        const result = await set_property(bus, entry.path, DEVICE_IFACE, name, signature, value, UI_TIMEOUT_MS)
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
        const removed = await call(bus, adapter_path, ADAPTER_IFACE, 'RemoveDevice', 'o', [entry.path], UI_TIMEOUT_MS)
        if (!(removed instanceof Error)) {
          raw.delete(entry.path)
          materialize(entry.path)
        }
        return removed
      })
    })
  const best_known = () => {
    const candidates = devices_of().filter((entry) => !entry.connected)
    return candidates.find((entry) => entry.paired) ?? candidates[0] ?? null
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
