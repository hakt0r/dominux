import { adapter_path } from './dbus/objects.js'
import {
  MEDIA_ENDPOINT_IFACE, MEDIA_IFACE, MEDIA_PLAYER_IFACE, MEDIA_TRANSPORT_IFACE, bluez_error,
} from './dbus/names.js'
import {
  media1_interface, media_control_interface, media_endpoint_interface, media_player_interface,
  media_transport_interface,
} from './dbus/media.js'
import { clamp_volume, milli_to_volume, volume_to_milli } from './profiles/a2dp/sound.js'
import { endpoint_handlers_for, role_for_endpoint_uuid } from './profiles/a2dp/audio_bridge.js'

export { clamp_volume, milli_to_volume, volume_to_milli }

const the_error = (error) => error
const noop = () => {}
const CONTROL_METHODS = Object.freeze(['play', 'pause', 'stop', 'next', 'previous', 'volume_up', 'volume_down'])

const uuid_valid = (value) => typeof value === 'string' && value.length >= 4 && value.includes('-')

export const create_media_manager = ({
  index = 0,
  path = adapter_path(index),
  server,
  sound = null,
  now = Date.now,
} = {}) => {
  const endpoints = new Map()
  const applications = new Map()
  const transports = new Map()
  const by_device = new Map()
  const by_address = new Map()
  const controllers = new Map()
  const players = new Map()
  const fd_counts = new Map()
  let stopped = false

  const register_endpoint = (endpoint, properties = null) => {
    if (endpoints.has(endpoint.path)) {
      return bluez_error('AlreadyExists', `endpoint ${endpoint.path} is already registered`)
    }
    if (!uuid_valid(endpoint.uuid)) return bluez_error('InvalidArguments', 'invalid endpoint UUID')
    const role = role_for_endpoint_uuid(endpoint.uuid)
    const handlers = endpoint_handlers_for(sound, role) ?? {}
    endpoints.set(endpoint.path, { ...endpoint, properties, role, handlers, registered_at: now() })
    if (server !== undefined && server !== null && typeof server.add_interface === 'function') {
      server.add_interface(endpoint.path, MEDIA_ENDPOINT_IFACE, media_endpoint_interface(handlers))
    }
    return null
  }

  const unregister_endpoint = (endpoint_path) => {
    if (!endpoints.has(endpoint_path)) {
      return bluez_error('DoesNotExist', `unknown endpoint ${endpoint_path}`)
    }
    endpoints.delete(endpoint_path)
    if (server !== undefined && server !== null && typeof server.remove_interface === 'function') {
      server.remove_interface(endpoint_path, MEDIA_ENDPOINT_IFACE)
    }
    return null
  }

  const register_application = (application_path, properties = null) => {
    if (applications.has(application_path)) {
      return bluez_error('AlreadyExists', `application ${application_path} is already registered`)
    }
    applications.set(application_path, { path: application_path, properties, registered_at: now() })
    return null
  }

  const unregister_application = (application_path) => {
    if (!applications.has(application_path)) {
      return bluez_error('DoesNotExist', `unknown application ${application_path}`)
    }
    applications.delete(application_path)
    return null
  }

  if (server !== undefined && server !== null && typeof server.add_interface === 'function') {
    server.add_interface(path, MEDIA_IFACE, media1_interface({
      register_endpoint,
      unregister_endpoint,
      register_application,
      unregister_application,
    }))
  }

  const controller_of = (address, get_record = null) => {
    const normalized = String(address ?? '').trim().toUpperCase()
    const existing = controllers.get(normalized)
    if (existing !== undefined) {
      if (get_record !== null) existing.get_record = get_record
      return existing.hooks
    }
    const entity = {
      address: normalized,
      avrcp: null,
      transport: null,
      get_record,
    }
    const call_avrcp = async (name) => {
      const avrcp = entity.avrcp
      if (avrcp === null || typeof avrcp[name] !== 'function') {
        return bluez_error('NotSupported', `MediaControl1.${name} is unavailable`)
      }
      const result = await Promise.resolve().then(() => avrcp[name]()).catch(the_error)
      return result instanceof Error ? result : null
    }
    const hooks = Object.fromEntries(CONTROL_METHODS.map((name) => [name, () => call_avrcp(name)]))
    entity.hooks = hooks
    controllers.set(normalized, entity)
    return hooks
  }

  const attach_avrcp = (address, controller) => {
    const normalized = String(address ?? '').trim().toUpperCase()
    controller_of(normalized)
    controllers.get(normalized).avrcp = controller
    return null
  }

  const detach_avrcp = (address) => {
    const normalized = String(address ?? '').trim().toUpperCase()
    const entry = controllers.get(normalized)
    if (entry !== undefined) entry.avrcp = null
    return null
  }

  const create_transport = ({
    device = null,
    device_path: device_path_value = null,
    address = null,
    endpoint = null,
    endpoint_path: endpoint_path_value = null,
    uuid = '',
    codec = 0,
    configuration = new Map(),
    state = 'idle',
    volume = 0,
    delay = 0,
    acquire = null,
    try_acquire = null,
    release = null,
    on_volume = null,
    on_state = null,
    fd = null,
  } = {}) => {
    if (typeof device_path_value !== 'string' || !device_path_value.startsWith('/')) {
      return bluez_error('InvalidArguments', 'transport requires a device path')
    }
    const count = fd_counts.get(device_path_value) ?? 0
    fd_counts.set(device_path_value, count + 1)
    const transport_path = `${device_path_value}/fd${count}`
    const normalized = typeof address === 'string' ? address.trim().toUpperCase() : null
    const config_map = configuration instanceof Map ? configuration : new Map(Object.entries(configuration ?? {}))
    const transport = {
      path: transport_path,
      device: device_path_value,
      endpoint: endpoint_path_value ?? (typeof endpoint === 'string' ? endpoint : ''),
      endpoint_ref: endpoint,
      uuid,
      codec: codec & 0xff,
      configuration: config_map,
      state,
      volume: clamp_volume(volume),
      delay: Math.max(0, Number(delay) || 0),
      address: normalized,
      fd: Number.isInteger(fd) ? fd : null,
      acquire: typeof acquire === 'function' ? acquire : null,
      try_acquire: typeof try_acquire === 'function' ? try_acquire : null,
      release: typeof release === 'function' ? release : null,
      on_volume,
      on_state,
      set_state: (next) => {
        const value = String(next ?? 'idle')
        if (transport.state === value) return null
        transport.state = value
        if (typeof transport.on_state === 'function') Promise.resolve().then(() => transport.on_state(value)).catch(noop)
        if (server !== undefined && server !== null) server.notify(transport_path, MEDIA_TRANSPORT_IFACE, 'State')
        return null
      },
      set_volume: (next) => {
        const clamped = clamp_volume(next)
        if (!Number.isFinite(Number(next)) || Number(next) < 0 || Number(next) > 127) {
          return bluez_error('InvalidArguments', 'volume must be 0..127')
        }
        transport.volume = clamped
        transport.milli = volume_to_milli(clamped)
        if (typeof transport.on_volume === 'function') {
          Promise.resolve().then(() => transport.on_volume(clamped)).catch(noop)
        }
        if (server !== undefined && server !== null) server.notify(transport_path, MEDIA_TRANSPORT_IFACE, 'Volume')
        return null
      },
    }
    if (server !== undefined && server !== null && typeof server.add_interface === 'function') {
      server.add_interface(transport_path, MEDIA_TRANSPORT_IFACE, media_transport_interface(() => transport))
    }
    transports.set(transport_path, transport)
    const device_list = by_device.get(device_path_value) ?? new Set()
    device_list.add(transport_path)
    by_device.set(device_path_value, device_list)
    if (normalized !== null) {
      const address_list = by_address.get(normalized) ?? new Set()
      address_list.add(transport_path)
      by_address.set(normalized, address_list)
    }
    return transport
  }

  const remove_transport = (target) => {
    const key = String(target ?? '')
    const paths = new Set()
    if (transports.has(key)) paths.add(key)
    for (const entry of by_address.get(key.toUpperCase()) ?? []) paths.add(entry)
    for (const entry of by_device.get(key) ?? []) paths.add(entry)
    for (const transport_path of paths) {
      const transport = transports.get(transport_path)
      if (transport === undefined) continue
      transports.delete(transport_path)
      const device_set = by_device.get(transport.device)
      if (device_set !== undefined) device_set.delete(transport_path)
      if (transport.address !== null) {
        const address_set = by_address.get(transport.address)
        if (address_set !== undefined) address_set.delete(transport_path)
      }
      if (server !== undefined && server !== null) server.remove_object(transport_path)
    }
    return paths.size
  }

  const set_transport_state = (address, state) => {
    const normalized = String(address ?? '').trim().toUpperCase()
    for (const transport_path of by_address.get(normalized) ?? []) {
      transports.get(transport_path)?.set_state(state)
    }
    return null
  }

  const transports_for = (address) =>
    [...(by_address.get(String(address ?? '').trim().toUpperCase()) ?? [])]
      .map((transport_path) => transports.get(transport_path))
      .filter((entry) => entry !== undefined)

  const create_player = (address, device_path_value, initial = {}) => {
    const normalized = String(address ?? '').trim().toUpperCase()
    const player_path = device_path_value ?? ''
    const state = {
      status: initial.status ?? 'stopped',
      position: initial.position ?? 0,
      track: initial.track ?? new Map(),
      device: player_path,
      equalizer: initial.equalizer ?? 'off',
      repeat: initial.repeat ?? 'off',
      shuffle: initial.shuffle ?? 'off',
      scan: initial.scan ?? 'off',
    }
    const player = {
      address: normalized,
      device: player_path,
      state,
      update: (changes = {}) => {
        const changed = []
        for (const [key, value] of Object.entries(changes)) {
          if (!(key in state) || state[key] === value) continue
          state[key] = value
          changed.push(key[0].toUpperCase() + key.slice(1))
        }
        if (changed.length > 0 && server !== undefined && server !== null) {
          server.notify(player_path, MEDIA_PLAYER_IFACE, changed)
        }
        return changed
      },
      remove: () => {
        players.delete(normalized)
        if (server !== undefined && server !== null) server.remove_interface(player_path, MEDIA_PLAYER_IFACE)
        return null
      },
    }
    if (server !== undefined && server !== null && typeof server.add_interface === 'function') {
      server.add_interface(player_path, MEDIA_PLAYER_IFACE, media_player_interface(() => player.state))
    }
    players.set(normalized, player)
    return player
  }

  const player_for = (address) => players.get(String(address ?? '').trim().toUpperCase()) ?? null

  const remove_device = (address) => {
    const normalized = String(address ?? '').trim().toUpperCase()
    remove_transport(normalized)
    const player = players.get(normalized)
    if (player !== undefined) player.remove()
    controllers.delete(normalized)
    return null
  }

  const control_interface = (address, get_record) => media_control_interface(get_record, controller_of(address, get_record))

  const stop = () => {
    if (stopped) return false
    stopped = true
    for (const transport_path of [...transports.keys()]) remove_transport(transport_path)
    for (const player of [...players.values()]) player.remove()
    if (server !== undefined && server !== null) {
      for (const endpoint_path of [...endpoints.keys()]) server.remove_interface(endpoint_path, MEDIA_ENDPOINT_IFACE)
      server.remove_interface(path, MEDIA_IFACE)
    }
    return true
  }

  return {
    path,
    sound,
    endpoints: () => new Map(endpoints),
    applications: () => new Map(applications),
    transports: () => new Map(transports),
    player_for,
    register_endpoint,
    unregister_endpoint,
    register_application,
    unregister_application,
    controller_of,
    control_interface,
    attach_avrcp,
    detach_avrcp,
    create_transport,
    remove_transport,
    set_transport_state,
    transports_for,
    create_player,
    remove_device,
    stop,
  }
}
