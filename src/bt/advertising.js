import { bluez_error, LE_ADVERTISEMENT_IFACE, LE_ADVERTISING_MANAGER_IFACE } from './dbus/names.js'
import { advertisement_interface, le_advertising_manager_interface } from './dbus/advertising.js'
import { as_list, option_get, option_map } from './dbus/variants.js'
import { validate_object_path } from '../dbus/validate.js'
import { attempt, noop } from '../async.js'
const EMPTY_MAP = new Map()
const invalid_path = (path) =>
  validate_object_path(path) instanceof Error
    ? bluez_error('InvalidArguments', `invalid advertisement path ${path}`)
    : null
const map_of = (value) => value instanceof Map ? value : new Map(Object.entries(value ?? {}))
const manufacturer_map = (value) => {
  const out = new Map()
  for (const [key, entry] of map_of(value)) {
    const number = Number(key)
    if (!Number.isInteger(number) || number < 0 || number > 0xffff) continue
    const raw = entry !== null && typeof entry === 'object' && 'value' in entry ? entry.value : entry
    out.set(number, raw instanceof Uint8Array ? raw.slice() : Uint8Array.from(raw ?? []))
  }
  return out
}
const parse_advertisement = (properties) => ({
  type: String(option_get(properties, 'Type') ?? 'peripheral'),
  service_uuids: as_list(option_get(properties, 'ServiceUUIDs')).map(String),
  manufacturer_data: manufacturer_map(option_get(properties, 'ManufacturerData')),
  solicit_uuids: as_list(option_get(properties, 'SolicitUUIDs')).map(String),
  service_data: new Map([...map_of(option_get(properties, 'ServiceData'))].map(([key, entry]) => [String(key), entry])),
  includes: as_list(option_get(properties, 'Includes')).map(String),
})
const release_call = (owner, path) => ({
  destination: owner ?? '',
  path,
  interface: LE_ADVERTISEMENT_IFACE,
  member: 'Release',
  signature: '',
  body: [],
})
export const create_advertising_manager = (
  {
    path,
    server,
    bus = null,
    now = Date.now,
    supported_instances = 5,
    supported_includes = Object.freeze(['tx-power', 'appearance', 'local-name']),
    supported_secondary_channels = Object.freeze(['1M']),
    supported_capabilities = EMPTY_MAP,
  } = {},
) => {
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
      await attempt(() => record.local.release())
      return null
    }
    if (typeof bus?.call !== 'function') return null
    const reply = await attempt(() => bus.call(release_call(record.owner, record.path)))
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
    if (advertisements.has(adv_path)) {
      return bluez_error('AlreadyExists', `advertisement ${adv_path} is already registered`)
    }
    advertisements.set(adv_path, {
      path: adv_path,
      owner,
      options: option_map(properties),
      ...parse_advertisement(properties),
      local,
      registered_at: now(),
    })
    server.notify(path, LE_ADVERTISING_MANAGER_IFACE, 'ActiveInstances')
    return null
  }
  const create_advertisement = (adv_path, properties = {}, on_release = null) => {
    const invalid = invalid_path(adv_path)
    if (invalid !== null) return invalid
    const model = {
      path: adv_path,
      ...parse_advertisement(properties),
      active: false,
      release: () => {
        model.active = false
        if (typeof on_release === 'function') attempt(() => on_release())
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
    for (const [adv_path, record] of [...advertisements]) if (record.owner === sender) void remove(adv_path)
    return null
  }
  const start = () => {
    if (started) return true
    started = true
    server.add_interface(
      path,
      LE_ADVERTISING_MANAGER_IFACE,
      le_advertising_manager_interface({
        manager,
        register_advertisement: (adv_path, options, owner = '') => register(adv_path, options, owner),
        unregister_advertisement: remove,
      }),
    )
    off_disconnect = typeof server.on_disconnect === 'function' ? server.on_disconnect(disconnect) : null
    return true
  }
  const stop = () => {
    if (!started) return false
    started = false
    for (const record of advertisements.values()) {
      if (typeof record.local?.release === 'function') record.local.release()
      else if (typeof bus?.call === 'function' && record.owner !== '') {
        attempt(() => bus.call(release_call(record.owner, record.path))).catch(noop)
      }
    }
    advertisements.clear()
    for (const adv_path of [...local_objects.keys()]) server.remove_interface(adv_path, LE_ADVERTISEMENT_IFACE)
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
    register_advertisement: (adv_path, options, owner = '') => register(adv_path, options, owner),
    unregister_advertisement: remove,
    create_advertisement,
    advertise,
    release: remove,
    advertisements: () => new Map(advertisements),
    advertisement: (adv_path) => advertisements.get(adv_path) ?? null,
    stop,
  }
}
