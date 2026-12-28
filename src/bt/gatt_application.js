import {
  GATT_CHARACTERISTIC_IFACE, GATT_DESCRIPTOR_IFACE, GATT_SERVICE_IFACE, bluez_error,
} from './dbus/names.js'
import { gatt_characteristic_interface, gatt_descriptor_interface, gatt_service_interface } from './dbus/gatt.js'
import { as_list, as_uint, as_bytes, option_get } from './dbus/variants.js'
import { GATT_PROPERTIES } from './profiles/gatt/constants.js'
import { flags_from_properties } from './profiles/gatt/flags.js'
import { uuid_text } from './profiles/gatt/uuid.js'

const EMPTY = new Uint8Array(0)
const the_error = (error) => error

const text_value = (value) => (typeof value === 'string' ? value : '')

const bytes_value = (value) => as_bytes(value) ?? EMPTY

const props_of = (props) => {
  if (props instanceof Map) return props
  if (props !== null && typeof props === 'object') return new Map(Object.entries(props))
  return new Map()
}

const prop_value = (props, name) => option_get(props, name)

const path_join = (root, tail) => {
  const base = root === '/' ? '' : root.replace(/\/+$/, '')
  return `${base}/${tail}`
}

const under_root = (root, path) => path === root || path.startsWith(root === '/' ? '/' : `${root}/`)

const slice_value = (bytes, options) => {
  const offset = as_uint(option_get(options, 'offset'), 0)
  if (offset > bytes.length) return bluez_error('InvalidArguments', 'offset exceeds value length')
  const mtu = as_uint(option_get(options, 'mtu'), null)
  const limit = mtu !== null && mtu > 1 ? mtu - 1 : bytes.length - offset
  return bytes.slice(offset, offset + Math.min(limit, bytes.length - offset))
}

const splice_value = (bytes, value, options) => {
  const offset = as_uint(option_get(options, 'offset'), 0)
  if (offset > bytes.length) return bluez_error('InvalidArguments', 'offset exceeds value length')
  const out = new Uint8Array(Math.max(bytes.length, offset + value.length))
  out.set(bytes, 0)
  out.set(value, offset)
  return out
}

const invoke_bytes = (handler, bytes, options) => {
  const value = typeof handler === 'function' ? handler(bytes, options) : bytes
  return value instanceof Error ? value : bytes_value(value)
}

const make_value_model = ({ path, server, iface, initial, handlers, read_value = slice_value }) => {
  let current = bytes_value(initial)
  const value = () => current
  const read = async (options) => {
    if (typeof handlers.read === 'function') return handlers.read(options)
    return read_value(current, options)
  }
  const write = async (bytes, options) => {
    if (typeof handlers.write === 'function') {
      const result = await Promise.resolve().then(() => handlers.write(bytes, options)).catch(the_error)
      if (result instanceof Error) return result
      current = result instanceof Uint8Array ? result : splice_value(current, bytes, options)
    } else {
      const next = splice_value(current, bytes, options)
      if (next instanceof Error) return next
      current = next
    }
    if (server !== undefined && server !== null) server.notify(path, iface, 'Value')
    return null
  }
  return { get value() { return value }, set value(next) { current = bytes_value(next) }, read, write }
}

const characteristic_model = ({ path, server, raw, handlers, default_mtu }) => {
  const flags = raw.flags.length > 0 ? raw.flags : flags_from_properties(raw.properties ?? 0)
  const model = make_value_model({
    path, server, iface: GATT_CHARACTERISTIC_IFACE, initial: raw.value, handlers, read_value: slice_value,
  })
  const state = { notifying: false, write_acquired: false, notify_acquired: false }
  return {
    path,
    uuid: raw.uuid,
    service: raw.service,
    flags,
    mtu: raw.mtu ?? default_mtu,
    get value() { return model.value },
    set value(next) { model.value = next },
    get notifying() { return state.notifying },
    get write_acquired() { return state.write_acquired },
    get notify_acquired() { return state.notify_acquired },
    read: (options) => model.read(options),
    write: (bytes, options) => model.write(bytes, options),
    start_notify: async () => {
      if (typeof handlers.start_notify === 'function') {
        const result = await Promise.resolve().then(() => handlers.start_notify()).catch(the_error)
        if (result instanceof Error) return result
      }
      state.notifying = true
      if (server !== undefined && server !== null) server.notify(path, GATT_CHARACTERISTIC_IFACE, 'Notifying')
      return null
    },
    stop_notify: async () => {
      if (typeof handlers.stop_notify === 'function') {
        const result = await Promise.resolve().then(() => handlers.stop_notify()).catch(the_error)
        if (result instanceof Error) return result
      }
      state.notifying = false
      if (server !== undefined && server !== null) server.notify(path, GATT_CHARACTERISTIC_IFACE, 'Notifying')
      return null
    },
    notify: (bytes) => {
      model.value = bytes
      if (server !== undefined && server !== null) server.notify(path, GATT_CHARACTERISTIC_IFACE, 'Value')
      return null
    },
  }
}

const descriptor_model = ({ path, server, raw, handlers }) => {
  const model = make_value_model({
    path, server, iface: GATT_DESCRIPTOR_IFACE, initial: raw.value, handlers, read_value: slice_value,
  })
  return {
    path,
    uuid: raw.uuid,
    characteristic: raw.characteristic,
    get value() { return model.value },
    set value(next) { model.value = next },
    read: (options) => model.read(options),
    write: (bytes, options) => model.write(bytes, options),
  }
}

const normalize_uuid = (value) => {
  const normalized = uuid_text(value)
  return normalized === null ? bluez_error('InvalidArguments', `invalid UUID ${value}`) : normalized
}

const parse_entry_handlers = (entry) => (entry?.handlers ?? entry?.callbacks ?? {})

const entries_of = (source) => {
  if (source instanceof Map) return source
  if (source === null || typeof source !== 'object') return new Map()
  return new Map(Object.entries(source))
}

const interface_entry = (iface_value) => {
  if (iface_value instanceof Map) return { props: iface_value, handlers: {} }
  if (iface_value !== null && typeof iface_value === 'object' && iface_value.properties !== undefined) {
    return { props: props_of(iface_value.properties), handlers: parse_entry_handlers(iface_value) }
  }
  return { props: props_of(iface_value), handlers: {} }
}

const parse_managed = (root, source, context) => {
  const raw_services = []
  const raw_chars = []
  const raw_descs = []
  for (const [path, iface_map] of entries_of(source)) {
    if (typeof path !== 'string' || !under_root(root, path)) continue
    const interfaces = entries_of(iface_map)
    const service = interfaces.get(GATT_SERVICE_IFACE)
    if (service !== undefined) {
      const entry = interface_entry(service)
      raw_services.push({ path, props: entry.props, handlers: entry.handlers })
    }
    const characteristic = interfaces.get(GATT_CHARACTERISTIC_IFACE)
    if (characteristic !== undefined) {
      const entry = interface_entry(characteristic)
      raw_chars.push({ path, props: entry.props, handlers: entry.handlers })
    }
    const descriptor = interfaces.get(GATT_DESCRIPTOR_IFACE)
    if (descriptor !== undefined) {
      const entry = interface_entry(descriptor)
      raw_descs.push({ path, props: entry.props, handlers: entry.handlers })
    }
  }
  const services = new Map()
  for (const entry of raw_services) {
    const uuid = normalize_uuid(prop_value(entry.props, 'UUID'))
    if (uuid instanceof Error) return uuid
    services.set(entry.path, {
      path: entry.path,
      uuid,
      primary: prop_value(entry.props, 'Primary') !== false,
      device: text_value(prop_value(entry.props, 'Device')) || context.device,
      includes: as_list(prop_value(entry.props, 'Includes')).map(String),
    })
  }
  const characteristics = new Map()
  for (const entry of raw_chars) {
    const uuid = normalize_uuid(prop_value(entry.props, 'UUID'))
    if (uuid instanceof Error) return uuid
    const flags = as_list(prop_value(entry.props, 'Flags')).map(String)
    const mtu = as_uint(prop_value(entry.props, 'MTU'), context.default_mtu)
    const service = text_value(prop_value(entry.props, 'Service')) ||
      entry.path.slice(0, entry.path.lastIndexOf('/')) || root
    const raw = {
      uuid, service, value: bytes_value(prop_value(entry.props, 'Value')), flags,
      properties: prop_value(entry.props, 'Properties') ?? 0, mtu,
    }
    characteristics.set(entry.path, characteristic_model({
      path: entry.path, server: context.server, raw, handlers: entry.handlers, default_mtu: context.default_mtu,
    }))
  }
  const descriptors = new Map()
  for (const entry of raw_descs) {
    const uuid = normalize_uuid(prop_value(entry.props, 'UUID'))
    if (uuid instanceof Error) return uuid
    const characteristic = text_value(prop_value(entry.props, 'Characteristic')) ||
      entry.path.slice(0, entry.path.lastIndexOf('/')) || root
    descriptors.set(entry.path, descriptor_model({
      path: entry.path,
      server: context.server,
      raw: { uuid, characteristic, value: bytes_value(prop_value(entry.props, 'Value')) },
      handlers: entry.handlers,
    }))
  }
  return validate_links(services, characteristics, descriptors)
}

const validate_links = (services, characteristics, descriptors) => {
  for (const characteristic of characteristics.values()) {
    if (!services.has(characteristic.service)) {
      return bluez_error('InvalidArguments', `characteristic ${characteristic.path} has no service`)
    }
  }
  for (const descriptor of descriptors.values()) {
    if (!characteristics.has(descriptor.characteristic)) {
      return bluez_error('InvalidArguments', `descriptor ${descriptor.path} has no characteristic`)
    }
  }
  return { services: [...services.values()], characteristics: [...characteristics.values()], descriptors: [...descriptors.values()] }
}

const descriptor_service_entries = (root, descriptor, context) => {
  if (!Array.isArray(descriptor?.services)) return bluez_error('InvalidArguments', 'application has no services')
  const services = []
  const characteristics = []
  const descriptors = []
  for (const [service_index, service] of descriptor.services.entries()) {
    const service_path = service.path ?? path_join(root, `service${service_index}`)
    if (!under_root(root, service_path)) {
      return bluez_error('InvalidArguments', `service path ${service_path} is outside ${root}`)
    }
    const service_uuid = normalize_uuid(service.uuid)
    if (service_uuid instanceof Error) return service_uuid
    services.push({
      path: service_path,
      uuid: service_uuid,
      primary: service.primary !== false,
      device: service.device ?? context.device,
      includes: Array.isArray(service.includes) ? service.includes.map(String) : [],
    })
    for (const [char_index, char] of (service.characteristics ?? []).entries()) {
      const char_path = char.path ?? path_join(service_path, `char${char_index}`)
      if (!under_root(root, char_path)) return bluez_error('InvalidArguments', `characteristic path ${char_path} is outside ${root}`)
      const char_uuid = normalize_uuid(char.uuid)
      if (char_uuid instanceof Error) return char_uuid
      const flags = Array.isArray(char.flags) ? char.flags.map(String) : flags_from_properties(Number(char.properties ?? 0))
      const raw = {
        uuid: char_uuid,
        service: service_path,
        value: bytes_value(char.value),
        flags,
        properties: Number(char.properties ?? GATT_PROPERTIES.READ),
        mtu: as_uint(char.mtu, context.default_mtu),
      }
      characteristics.push(characteristic_model({
        path: char_path, server: context.server, raw, handlers: char, default_mtu: context.default_mtu,
      }))
      for (const [desc_index, desc] of (char.descriptors ?? []).entries()) {
        const desc_path = desc.path ?? path_join(char_path, `desc${desc_index}`)
        if (!under_root(root, desc_path)) return bluez_error('InvalidArguments', `descriptor path ${desc_path} is outside ${root}`)
        const desc_uuid = normalize_uuid(desc.uuid)
        if (desc_uuid instanceof Error) return desc_uuid
        descriptors.push(descriptor_model({
          path: desc_path,
          server: context.server,
          raw: { uuid: desc_uuid, characteristic: char_path, value: bytes_value(desc.value) },
          handlers: desc,
        }))
      }
    }
  }
  return { services, characteristics, descriptors }
}

export const build_gatt_application = ({
  root,
  source = null,
  descriptor = null,
  server = null,
  default_mtu = 23,
  device = '/org/bluez/hci0',
}) => {
  const context = { server, default_mtu, device }
  if (descriptor !== null) return descriptor_service_entries(root, descriptor, context)
  const objects = source?.objects ?? source
  return parse_managed(root, objects, context)
}

export const add_gatt_application = (server, app) => {
  for (const service of app.services) server.add_interface(service.path, GATT_SERVICE_IFACE, gatt_service_interface(service))
  for (const characteristic of app.characteristics) {
    server.add_interface(characteristic.path, GATT_CHARACTERISTIC_IFACE, gatt_characteristic_interface(characteristic))
  }
  for (const descriptor of app.descriptors) {
    server.add_interface(descriptor.path, GATT_DESCRIPTOR_IFACE, gatt_descriptor_interface(descriptor))
  }
  return app
}

export const remove_gatt_application = (server, app) => {
  for (const descriptor of app.descriptors) server.remove_interface(descriptor.path, GATT_DESCRIPTOR_IFACE)
  for (const characteristic of app.characteristics) {
    server.remove_interface(characteristic.path, GATT_CHARACTERISTIC_IFACE)
  }
  for (const service of app.services) server.remove_interface(service.path, GATT_SERVICE_IFACE)
  return null
}
