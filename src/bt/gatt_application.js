import { bluez_error, GATT_CHARACTERISTIC_IFACE, GATT_DESCRIPTOR_IFACE, GATT_SERVICE_IFACE } from './dbus/names.js'
import { gatt_characteristic_interface, gatt_descriptor_interface, gatt_service_interface } from './dbus/gatt.js'
import { as_bytes, as_list, as_uint, option_get, option_map } from './dbus/variants.js'
import { GATT_PROPERTIES } from './profiles/gatt/constants.js'
import { flags_from_properties } from './profiles/gatt/flags.js'
import { uuid_text } from './profiles/gatt/uuid.js'
import { ATT_MTU_DEFAULT } from './profiles/att/constants.js'
import { attempt } from '../async.js'
import { EMPTY } from './bytes.js'
const text_value = (value) => (typeof value === 'string' ? value : '')
const bytes_value = (value) => as_bytes(value) ?? EMPTY
const props_of = (props) => option_map(props)
const prop_value = (props, name) => option_get(props, name)
const path_join = (root, tail) => `${root === '/' ? '' : root.replace(/\/+$/, '')}/${tail}`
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
const make_value_model = ({ path, server, iface, initial, handlers, read_value = slice_value }) => {
  let current = bytes_value(initial)
  const value = () => current
  const notify = () => {
    if (server != null) server.notify(path, iface, 'Value')
  }
  return {
    get value() {
      return value
    },
    set value(next) {
      current = bytes_value(next)
    },
    read: async (options) =>
      typeof handlers.read === 'function' ? handlers.read(options) : read_value(current, options),
    write: async (bytes, options) => {
      if (typeof handlers.write === 'function') {
        const result = await attempt(() => handlers.write(bytes, options))
        if (result instanceof Error) return result
        current = result instanceof Uint8Array ? result : splice_value(current, bytes, options)
      } else {
        const next = splice_value(current, bytes, options)
        if (next instanceof Error) return next
        current = next
      }
      notify()
      return null
    },
  }
}
const characteristic_model = ({ path, server, raw, handlers, default_mtu }) => {
  const flags = raw.flags.length > 0 ? raw.flags : flags_from_properties(raw.properties ?? 0)
  const model = make_value_model({ path, server, iface: GATT_CHARACTERISTIC_IFACE, initial: raw.value, handlers })
  const state = { notifying: false, write_acquired: false, notify_acquired: false }
  const set_notify = async (name, value) => {
    if (typeof handlers[name] === 'function') {
      const result = await attempt(() => handlers[name]())
      if (result instanceof Error) return result
    }
    state.notifying = value
    if (server != null) server.notify(path, GATT_CHARACTERISTIC_IFACE, 'Notifying')
    return null
  }
  return {
    path,
    uuid: raw.uuid,
    service: raw.service,
    flags,
    mtu: raw.mtu ?? default_mtu,
    get value() {
      return model.value
    },
    set value(next) {
      model.value = next
    },
    get notifying() {
      return state.notifying
    },
    get write_acquired() {
      return state.write_acquired
    },
    get notify_acquired() {
      return state.notify_acquired
    },
    read: (options) => model.read(options),
    write: (bytes, options) => model.write(bytes, options),
    start_notify: () => set_notify('start_notify', true),
    stop_notify: () => set_notify('stop_notify', false),
    notify: (bytes) => {
      model.value = bytes
      if (server != null) server.notify(path, GATT_CHARACTERISTIC_IFACE, 'Value')
      return null
    },
  }
}
const descriptor_model = ({ path, server, raw, handlers }) => {
  const model = make_value_model({ path, server, iface: GATT_DESCRIPTOR_IFACE, initial: raw.value, handlers })
  return {
    path,
    uuid: raw.uuid,
    characteristic: raw.characteristic,
    get value() {
      return model.value
    },
    set value(next) {
      model.value = next
    },
    read: (options) => model.read(options),
    write: (bytes, options) => model.write(bytes, options),
  }
}
const normalize_uuid = (value) => {
  const normalized = uuid_text(value)
  return normalized === null ? bluez_error('InvalidArguments', `invalid UUID ${value}`) : normalized
}
const entries_of = (source) => option_map(source)
const interface_entry = (iface_value) => {
  if (iface_value instanceof Map) return { props: iface_value, handlers: {} }
  if (iface_value !== null && typeof iface_value === 'object' && iface_value.properties !== undefined) {
    return { props: props_of(iface_value.properties), handlers: iface_value.handlers ?? iface_value.callbacks ?? {} }
  }
  return { props: props_of(iface_value), handlers: {} }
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
  return {
    services: [...services.values()],
    characteristics: [...characteristics.values()],
    descriptors: [...descriptors.values()],
  }
}
const parse_managed = (root, source, context) => {
  const raw = { services: [], chars: [], descs: [] }
  const add = (kind, path, value) => {
    if (value === undefined) return
    const entry = interface_entry(value)
    raw[kind].push({ path, ...entry })
  }
  for (const [path, iface_map] of entries_of(source)) {
    if (typeof path !== 'string' || !under_root(root, path)) continue
    const interfaces = entries_of(iface_map)
    add('services', path, interfaces.get(GATT_SERVICE_IFACE))
    add('chars', path, interfaces.get(GATT_CHARACTERISTIC_IFACE))
    add('descs', path, interfaces.get(GATT_DESCRIPTOR_IFACE))
  }
  const services = new Map()
  for (const entry of raw.services) {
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
  for (const entry of raw.chars) {
    const uuid = normalize_uuid(prop_value(entry.props, 'UUID'))
    if (uuid instanceof Error) return uuid
    const service = text_value(prop_value(entry.props, 'Service')) ||
      entry.path.slice(0, entry.path.lastIndexOf('/')) || root
    const raw_chars = {
      uuid,
      service,
      value: bytes_value(prop_value(entry.props, 'Value')),
      flags: as_list(prop_value(entry.props, 'Flags')).map(String),
      properties: prop_value(entry.props, 'Properties') ?? 0,
      mtu: as_uint(prop_value(entry.props, 'MTU'), context.default_mtu),
    }
    characteristics.set(
      entry.path,
      characteristic_model({
        path: entry.path,
        server: context.server,
        raw: raw_chars,
        handlers: entry.handlers,
        default_mtu: context.default_mtu,
      }),
    )
  }
  const descriptors = new Map()
  for (const entry of raw.descs) {
    const uuid = normalize_uuid(prop_value(entry.props, 'UUID'))
    if (uuid instanceof Error) return uuid
    const characteristic = text_value(prop_value(entry.props, 'Characteristic')) ||
      entry.path.slice(0, entry.path.lastIndexOf('/')) || root
    descriptors.set(
      entry.path,
      descriptor_model({
        path: entry.path,
        server: context.server,
        handlers: entry.handlers,
        raw: { uuid, characteristic, value: bytes_value(prop_value(entry.props, 'Value')) },
      }),
    )
  }
  return validate_links(services, characteristics, descriptors)
}
const descriptor_service_entries = (root, descriptor, context) => {
  if (!Array.isArray(descriptor?.services)) return bluez_error('InvalidArguments', 'application has no services')
  const result = { services: [], characteristics: [], descriptors: [] }
  const child_path = (parent, base, fallback) => base ?? path_join(parent, fallback)
  const check_path = (path, what) =>
    under_root(root, path) ? null : bluez_error('InvalidArguments', `${what} path ${path} is outside ${root}`)
  for (const [service_index, service] of descriptor.services.entries()) {
    const service_path = child_path(root, service.path, `service${service_index}`)
    const path_error = check_path(service_path, 'service')
    if (path_error) return path_error
    const service_uuid = normalize_uuid(service.uuid)
    if (service_uuid instanceof Error) return service_uuid
    result.services.push({
      path: service_path,
      uuid: service_uuid,
      primary: service.primary !== false,
      device: service.device ?? context.device,
      includes: Array.isArray(service.includes) ? service.includes.map(String) : [],
    })
    for (const [char_index, char] of (service.characteristics ?? []).entries()) {
      const char_path = child_path(service_path, char.path, `char${char_index}`)
      const char_error = check_path(char_path, 'characteristic')
      if (char_error) return char_error
      const char_uuid = normalize_uuid(char.uuid)
      if (char_uuid instanceof Error) return char_uuid
      const raw = {
        uuid: char_uuid,
        service: service_path,
        value: bytes_value(char.value),
        flags: Array.isArray(char.flags) ? char.flags.map(String) : flags_from_properties(Number(char.properties ?? 0)),
        properties: Number(char.properties ?? GATT_PROPERTIES.READ),
        mtu: as_uint(char.mtu, context.default_mtu),
      }
      result.characteristics.push(
        characteristic_model({
          path: char_path,
          server: context.server,
          raw,
          handlers: char,
          default_mtu: context.default_mtu,
        }),
      )
      for (const [desc_index, desc] of (char.descriptors ?? []).entries()) {
        const desc_path = child_path(char_path, desc.path, `desc${desc_index}`)
        const desc_error = check_path(desc_path, 'descriptor')
        if (desc_error) return desc_error
        const desc_uuid = normalize_uuid(desc.uuid)
        if (desc_uuid instanceof Error) return desc_uuid
        result.descriptors.push(
          descriptor_model({
            path: desc_path,
            server: context.server,
            handlers: desc,
            raw: { uuid: desc_uuid, characteristic: char_path, value: bytes_value(desc.value) },
          }),
        )
      }
    }
  }
  return result
}
export const build_gatt_application = (
  { root, source = null, descriptor = null, server = null, default_mtu = ATT_MTU_DEFAULT, device = '/org/bluez/hci0' },
) => {
  const context = { server, default_mtu, device }
  if (descriptor !== null) return descriptor_service_entries(root, descriptor, context)
  return parse_managed(root, source?.objects ?? source, context)
}
export const add_gatt_application = (server, app) => {
  for (const service of app.services) {
    server.add_interface(service.path, GATT_SERVICE_IFACE, gatt_service_interface(service))
  }
  for (const c of app.characteristics) {
    server.add_interface(c.path, GATT_CHARACTERISTIC_IFACE, gatt_characteristic_interface(c))
  }
  for (const d of app.descriptors) server.add_interface(d.path, GATT_DESCRIPTOR_IFACE, gatt_descriptor_interface(d))
  return app
}
export const remove_gatt_application = (server, app) => {
  for (const d of app.descriptors) server.remove_interface(d.path, GATT_DESCRIPTOR_IFACE)
  for (const c of app.characteristics) server.remove_interface(c.path, GATT_CHARACTERISTIC_IFACE)
  for (const s of app.services) server.remove_interface(s.path, GATT_SERVICE_IFACE)
  return null
}
