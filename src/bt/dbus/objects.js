import { ADDRESS_PATTERN, normalize_address } from '../address.js'
export { normalize_address }
const DEVICE_PATH_PATTERN = /\/dev_([0-9A-F]{2}(?:_[0-9A-F]{2}){5})$/
const prop_entries = (definition) => Object.entries(definition?.properties ?? {})
const is_exposed = (definition) => definition?.managed !== false
const info_of = (path, iface) => ({ path, interface: iface })

export const adapter_path = (index) => `/org/bluez/hci${Number(index)}`
export const device_path = (adapter, address) => {
  const normalized = normalize_address(address)
  return normalized === null ? null : `${adapter}/dev_${normalized.replace(/:/g, '_')}`
}
export const address_from_device_path = (path) => {
  const match = DEVICE_PATH_PATTERN.exec(String(path ?? ''))
  return match === null ? null : match[1].replace(/_/g, ':')
}
const read_prop = (prop, info) => {
  if (prop === undefined) return null
  const raw = typeof prop.get === 'function' ? prop.get(info) : prop.value
  return raw === undefined ? null : { signature: prop.signature, value: raw }
}
const read_iface_props = (definition, path, iface, names = null) => {
  const info = info_of(path, iface)
  const out = new Map()
  for (const [name, prop] of prop_entries(definition)) {
    if (names !== null && !names.has(name)) continue
    const value = read_prop(prop, info)
    if (value !== null) out.set(name, value)
  }
  return out
}
const name_set = (names) => {
  if (typeof names === 'string') return new Set([names])
  if (Array.isArray(names)) return new Set(names)
  if (names !== null && typeof names === 'object') return new Set(Object.keys(names))
  return new Set()
}
const add_to_map_set = (map, key, value, factory) => {
  const outer = map.get(key) ?? factory()
  outer.add(value)
  map.set(key, outer)
}
export const create_object_tree = () => {
  const objects = new Map()
  const added = new Map()
  const removed = new Map()
  const changed = new Map()
  const definition = (path, iface) => objects.get(path)?.interfaces.get(iface) ?? null
  const has = (path) => objects.has(path)
  const iface_names = (path) => [...(objects.get(path)?.interfaces.keys() ?? [])]
  const paths = () => [...objects.keys()]
  const ensure_path = (path) => {
    let entry = objects.get(path)
    if (entry === undefined) {
      entry = { interfaces: new Map() }
      objects.set(path, entry)
    }
    return entry
  }
  const drop_nested = (map, path, iface) => {
    const inner = map.get(path)
    if (inner === undefined) return
    inner.delete(iface)
    if (inner.size === 0) map.delete(path)
  }
  const queue_add = (path, iface) => add_to_map_set(added, path, iface, () => new Set())
  const notify = (path, iface, names) => {
    const def = definition(path, iface)
    if (def === undefined || def === null || !is_exposed(def)) return false
    if (added.get(path)?.has(iface) === true) return false
    if (removed.get(path)?.has(iface) === true) return false
    const names_set = name_set(names)
    if (names_set.size === 0) return false
    const path_map = changed.get(path) ?? new Map()
    const iface_set = path_map.get(iface) ?? new Set()
    for (const name of names_set) iface_set.add(name)
    path_map.set(iface, iface_set)
    changed.set(path, path_map)
    return true
  }
  const add_interface = (path, iface, def) => {
    const entry = ensure_path(path)
    const existing = entry.interfaces.get(iface)
    const was_removed = removed.get(path)?.has(iface) === true
    if (was_removed) drop_nested(removed, path, iface)
    entry.interfaces.set(iface, def)
    if (!is_exposed(def)) return true
    if (existing !== undefined || was_removed) {
      notify(path, iface, new Set(prop_entries(def).map(([name]) => name)))
      return true
    }
    if (changed.has(path)) changed.get(path).delete(iface)
    queue_add(path, iface)
    return true
  }
  const remove_interface = (path, iface) => {
    const entry = objects.get(path)
    if (entry === undefined) return false
    const def = entry.interfaces.get(iface)
    if (def === undefined) return false
    entry.interfaces.delete(iface)
    if (entry.interfaces.size === 0) objects.delete(path)
    if (added.get(path)?.has(iface) === true) {
      drop_nested(added, path, iface)
      if (changed.has(path)) changed.get(path).delete(iface)
      return true
    }
    if (changed.has(path)) changed.get(path).delete(iface)
    if (is_exposed(def)) add_to_map_set(removed, path, iface, () => new Set())
    return true
  }
  const remove_object = (path) => {
    const entry = objects.get(path)
    if (entry === undefined) return false
    for (const iface of [...entry.interfaces.keys()]) remove_interface(path, iface)
    objects.delete(path)
    return true
  }
  const properties = (path, iface) => {
    const def = definition(path, iface)
    return def === null ? null : read_iface_props(def, path, iface)
  }
  const property = (path, iface, name) => {
    const def = definition(path, iface)
    if (def === null) return undefined
    const prop = def.properties?.[name]
    return prop === undefined ? undefined : read_prop(prop, info_of(path, iface))
  }
  const managed_objects = () => {
    const out = new Map()
    for (const [path, entry] of objects) {
      const interfaces = new Map()
      for (const [iface, def] of entry.interfaces) {
        if (is_exposed(def)) interfaces.set(iface, read_iface_props(def, path, iface))
      }
      if (interfaces.size > 0) out.set(path, interfaces)
    }
    return out
  }
  const drain = () => {
    const events = { removed: [], added: [], changed: [] }
    for (const [path, ifaces] of removed) {
      const names = [...ifaces]
      if (names.length > 0) events.removed.push({ path, interfaces: names })
    }
    for (const [path, ifaces] of added) {
      const interfaces = new Map()
      const entry = objects.get(path)
      if (entry !== undefined) {
        for (const iface of ifaces) {
          const def = entry.interfaces.get(iface)
          if (def !== undefined && is_exposed(def)) interfaces.set(iface, read_iface_props(def, path, iface))
        }
      }
      if (interfaces.size > 0) events.added.push({ path, interfaces })
    }
    for (const [path, by_iface] of changed) {
      const entry = objects.get(path)
      if (entry === undefined) continue
      for (const [iface, names] of by_iface) {
        if (added.get(path)?.has(iface) === true) continue
        const def = entry.interfaces.get(iface)
        if (def === undefined || !is_exposed(def)) continue
        const props = read_iface_props(def, path, iface, names)
        if (props.size > 0) events.changed.push({ path, interface: iface, changed: props, invalidated: [] })
      }
    }
    added.clear()
    removed.clear()
    changed.clear()
    return events
  }
  const children = (path) => {
    const prefix = path === '/' ? '/' : `${path}/`
    const names = new Set()
    for (const candidate of objects.keys()) {
      if (candidate === path || !candidate.startsWith(prefix)) continue
      const segment = candidate.slice(prefix.length).split('/')[0]
      if (segment !== '') names.add(segment)
    }
    return [...names].sort()
  }
  return {
    add_interface,
    remove_interface,
    remove_object,
    notify,
    notify_all: (path, iface) => {
      const def = definition(path, iface)
      return def === null ? false : notify(path, iface, new Set(prop_entries(def).map(([name]) => name)))
    },
    has,
    definition,
    iface_names,
    properties,
    property,
    managed_objects,
    drain,
    paths,
    children,
  }
}
