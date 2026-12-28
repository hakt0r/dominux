import {
  LE_ADVERTISEMENT_IFACE, LE_ADVERTISING_MANAGER_IFACE, bluez_error,
} from './dbus/names.js'
import { advertisement_interface, le_advertising_manager_interface } from './dbus/advertising.js'
import { as_list, option_get, option_map } from './dbus/variants.js'
import { validate_object_path } from '../dbus/validate.js'

const the_error = (error) => error
const noop = () => {}
const EMPTY_MAP = new Map()

const invalid_path = (path) =>
  validate_object_path(path) instanceof Error ? bluez_error('InvalidArguments', `invalid advertisement path ${path}`) : null

const manufacturer_map = (value) => {
  const source = value instanceof Map ? value : new Map(Object.entries(value ?? {}))
  const out = new Map()
  for (const [key, entry] of source) {
    const number = Number(key)
    if (!Number.isInteger(number) || number < 0 || number > 0xffff) continue
    const raw = entry !== null && typeof entry === 'object' && 'value' in entry ? entry.value : entry
    out.set(number, raw instanceof Uint8Array ? raw.slice() : Uint8Array.from(raw ?? []))
  }
  return out
}

const service_data_map = (value) => {
  const source = value instanceof Map ? value : new Map(Object.entries(value ?? {}))
  const out = new Map()
  for (const [key, entry] of source) out.set(String(key), entry)
  return out
}

const parse_advertisement = (properties) => ({
  type: String(option_get(properties, 'Type') ?? 'peripheral'),
  service_uuids: as_list(option_get(properties, 'ServiceUUIDs')).map(String),
  manufacturer_data: manufacturer_map(option_get(properties, 'ManufacturerData')),
  solicit_uuids: as_list(option_get(properties, 'SolicitUUIDs')).map(String),
  service_data: service_data_map(option_get(properties, 'ServiceData')),
  includes: as_list(option_get(properties, 'Includes')).map(String),
})

export const create_advertising_manager = ({
  path,
  server,
  bus = null,
  now = Date.now,
  supported_instances = 5,
  supported_includes = Object.freeze(['tx-power', 'appearance', 'local-name']),
  supported_secondary_channels = Object.freeze(['1M']),
  supported_capabilities = EMPTY_MAP,
} = {}) => {
  const advertisements = new Map()
  const local_objects = new Map()
  let started = false
  let off_disconnect = null

  const manager = {
    active_instances: () => advertisements.size,
    supported_instances,
    supported_includes: [...supported_includes],
    supported_secondary_channels: [...supported_secondary_channels],
    supported_capabilities,
  }

  const release_remote = async (record) => {
    if (typeof record.local?.release === 'function') {
      await Promise.resolve().then(() => record.local.release()).catch(the_error)
      return null
    }
    if (typeof bus?.call !== 'function') return null
    const reply = await Promise.resolve().then(() => bus.call({
      destination: record.owner ?? '',
      path: record.path,
      interface: LE_ADVERTISEMENT_IFACE,
      member: 'Release',
      signature: '',
      body: [],
    })).catch(the_error)
    return reply instanceof Error ? reply : null
  }

  const remove = async (adv_path) => {
    const record = advertisements.get(adv_path)
    if (record === undefined) return bluez_error('DoesNotExist', `unknown advertisement ${adv_path}`)
    advertisements.delete(adv_path)
    server.notify(path, LE_ADVERTISING_MANAGER_IFACE, 'ActiveInstances')
    await release_remote(record)
    return null
  }

  const register = (adv_path, properties, owner, local = null) => {
    const invalid = invalid_path(adv_path)
    if (invalid !== null) return invalid
    if (advertisements.has(adv_path)) return bluez_error('AlreadyExists', `advertisement ${adv_path} is already registered`)
    const record = {
      path: adv_path,
      owner,
      options: option_map(properties),
      ...parse_advertisement(properties),
      local,
      registered_at: now(),
    }
    advertisements.set(adv_path, record)
    server.notify(path, LE_ADVERTISING_MANAGER_IFACE, 'ActiveInstances')
    return null
  }

  const register_advertisement = (adv_path, options, owner = '') =>
    register(adv_path, options, owner)

  const unregister_advertisement = async (adv_path) => remove(adv_path)

  const create_advertisement = (adv_path, properties = {}, on_release = null) => {
    const invalid = invalid_path(adv_path)
    if (invalid !== null) return invalid
    const state = parse_advertisement(properties)
    const model = {
      path: adv_path,
      ...state,
      active: false,
      release: () => {
        model.active = false
        if (typeof on_release === 'function') Promise.resolve().then(() => on_release()).catch(the_error)
      },
    }
    server.add_interface(adv_path, LE_ADVERTISEMENT_IFACE, advertisement_interface(model))
    local_objects.set(adv_path, model)
    return model
  }

  const advertise = (adv_path, properties = {}) => {
    const model = local_objects.get(adv_path) ?? create_advertisement(adv_path, properties)
    if (model instanceof Error) return model
    const result = register(adv_path, properties, '', model)
    if (result instanceof Error) return result
    model.active = true
    return advertisements.get(adv_path)
  }

  const disconnect = (sender) => {
    for (const [adv_path, record] of [...advertisements]) {
      if (record.owner === sender) void remove(adv_path)
    }
    return null
  }

  const start = () => {
    if (started) return true
    started = true
    server.add_interface(path, LE_ADVERTISING_MANAGER_IFACE, le_advertising_manager_interface({
      manager, register_advertisement, unregister_advertisement,
    }))
    off_disconnect = typeof server.on_disconnect === 'function' ? server.on_disconnect(disconnect) : null
    return true
  }

  const stop = () => {
    if (!started) return false
    started = false
    for (const record of advertisements.values()) {
      if (typeof record.local?.release === 'function') record.local.release()
      else if (typeof bus?.call === 'function' && record.owner !== '') {
        Promise.resolve().then(() => bus.call({
          destination: record.owner, path: record.path, interface: LE_ADVERTISEMENT_IFACE,
          member: 'Release', signature: '', body: [],
        })).catch(noop)
      }
    }
    advertisements.clear()
    for (const adv_path of [...local_objects.keys()]) {
      server.remove_interface(adv_path, LE_ADVERTISEMENT_IFACE)
    }
    local_objects.clear()
    server.remove_interface(path, LE_ADVERTISING_MANAGER_IFACE)
    if (typeof off_disconnect === 'function') off_disconnect()
    off_disconnect = null
    return true
  }

  start()

  return {
    path,
    manager,
    register_advertisement,
    unregister_advertisement,
    create_advertisement,
    advertise,
    release: (adv_path) => remove(adv_path),
    advertisements: () => new Map(advertisements),
    advertisement: (adv_path) => advertisements.get(adv_path) ?? null,
    stop,
  }
}
