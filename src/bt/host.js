import { create_adapter } from './adapter.js'
import { create_discovery } from './discovery.js'
import { create_pairing } from './pairing.js'
import { create_connection } from './connection.js'
import { battery_properties, create_device_registry, is_audio_device } from './devices.js'
import { create_hid_host, is_hid_device } from './profiles/hid/index.js'
import { create_hogp_host, is_hogp_device } from './profiles/hogp/index.js'
import { create_hfp_host, is_hfp_device } from './profiles/hfp/index.js'
import { create_gatt_manager } from './gatt_manager.js'
import { create_advertising_manager } from './advertising.js'
import { create_pan_manager, is_pan_device } from './pan/index.js'
import { failure_reason, reason_of, storable_device } from './device_record.js'
import { parse_eir } from './eir.js'
import { MGMT_EV } from './mgmt/events.js'
import {
  block_device, remove_device as mgmt_remove_device, unblock_device, unpair_device,
} from './mgmt/ops.js'
import {
  ADAPTER_IFACE, BATTERY_IFACE, DEVICE_IFACE, ERROR, MEDIA_CONTROL_IFACE, NETWORK_IFACE,
  bluez_error,
} from './dbus/names.js'
import { adapter_path } from './dbus/objects.js'
import { adapter_interface } from './dbus/bluez_adapter.js'
import { battery_interface, device_interface } from './dbus/bluez_device.js'
import { create_media_manager } from './media.js'
import { create_a2dp_host } from './profiles/a2dp/index.js'
import { create_avrcp_host } from './profiles/avrcp/index.js'

const the_error = (error) => error
const noop = () => {}
const TRUE_VALUES = new Set(['1', 'true', 'yes', 'on'])
const enabled = (value) => value === true || TRUE_VALUES.has(String(value ?? '').trim().toLowerCase())

const eir_of = (event) => {
  if (!(event?.eir instanceof Uint8Array)) return null
  const parsed = parse_eir(event.eir)
  return parsed instanceof Error ? null : parsed
}

export const create_adapter_host = ({
  index,
  info,
  settings,
  keys,
  client,
  store,
  agent_bridge,
  server,
  bus = null,
  config = {},
  now = Date.now,
  rfkill = null,
  stored_devices = [],
  connect_device = null,
  connection_options = {},
  native = null,
  sound = null,
}) => {
  const path = adapter_path(index)
  const devices = create_device_registry({ adapter_path: path, now })
  const media = create_media_manager({ index, path, server, sound, now })
  const a2dp_options = connection_options.a2dp ?? {}
  const a2dp = create_a2dp_host({ native, sound, media, now, ...a2dp_options })
  const avrcp_options = connection_options.avrcp ?? {}
  const avrcp = create_avrcp_host({ native, media, now, ...avrcp_options })
  const gatt = create_gatt_manager({
    path, server, bus, now,
    default_mtu: config.gatt_mtu ?? 23,
    get_application_objects: config.get_application_objects ?? null,
  })
  const advertising = create_advertising_manager({ path, server, bus, now })
  const pan_options = connection_options.pan ?? {}
  const pan = create_pan_manager({
    ...pan_options,
    path,
    server,
    native,
    now,
    enabled: enabled(pan_options.enabled ?? config.enable_pan),
  })
  const holders = new Map()
  const pending = new Set()
  let key_chain = Promise.resolve()

  const track = (promise) => {
    const settled = Promise.resolve(promise).then(noop, noop)
    pending.add(settled)
    settled.then(() => pending.delete(settled))
    return promise
  }

  const request = (frame) => {
    if (client === null || typeof client.request !== 'function') return Promise.resolve(new Error('bt: no mgmt client'))
    return Promise.resolve().then(() => client.request(frame)).catch(the_error)
  }

  const adapter = create_adapter({
    index, info, settings, client, store, now, rfkill,
    notify: (names) => server.notify(path, ADAPTER_IFACE, names),
  })
  const discovery = create_discovery({ index, request, now })
  const pairing = create_pairing({
    index, request, agents: agent_bridge, adapter_path: path, now,
  })
  const hid_options = connection_options.hid ?? {}
  const hid = native === null || native === undefined ? null : create_hid_host({ native, now, ...hid_options })
  const hogp_options = connection_options.hogp ?? {}
  const hogp = native === null || native === undefined
    ? null
    : create_hogp_host({
      native,
      now,
      on_battery: (address, level) => {
        const result = devices.set_battery(address, level)
        return result instanceof Error ? result : sync_device(result)
      },
      ...hogp_options,
    })
  const hfp_options = connection_options.hfp ?? {}
  const hfp = native === null || native === undefined || !enabled(config.enable_hfp)
    ? null
    : create_hfp_host({ native, sound, now, ...hfp_options })
  const injected_connect = typeof connect_device === 'function' ? connect_device : null
  const profile_connect = hid === null && hogp === null && hfp === null
    ? null
    : async (options) => {
        const record = options?.record
        if (hogp !== null && is_hogp_device(record)) {
          const connected = await hogp.connect(options)
          if (connected instanceof Error) return connected
          const resolved = devices.set_services_resolved(connected.address ?? options.address, true)
          if (!(resolved instanceof Error)) sync_device(resolved)
          return null
        }
        if (hid !== null && is_hid_device(record)) {
          const connected = await hid.connect(options)
          return connected instanceof Error ? connected : null
        }
        if (hfp !== null && is_hfp_device(record)) {
          const connected = await hfp.connect(options)
          return connected instanceof Error ? connected : null
        }
        return null
      }
  const connection = create_connection({
    index, request, now, connect_device: injected_connect ?? profile_connect, ...connection_options,
  })

  const disconnect_profile = async (address) => {
    const results = await Promise.all([
      hid === null ? null : Promise.resolve().then(() => hid.disconnect(address)).catch(the_error),
      hogp === null ? null : Promise.resolve().then(() => hogp.disconnect(address)).catch(the_error),
      Promise.resolve().then(() => a2dp.disconnect(address)).catch(the_error),
      Promise.resolve().then(() => avrcp.disconnect(address)).catch(the_error),
      hfp === null ? null : Promise.resolve().then(() => hfp.disconnect(address)).catch(the_error),
      pan === null || !pan.connections().has(String(address).toUpperCase())
        ? null
        : Promise.resolve().then(() => pan.disconnect(address)).catch(the_error),
    ])
    return results.find((result) => result instanceof Error) ?? null
  }

  const cleanup_profile = (address) => track(disconnect_profile(address))

  const queue_key_job = (task) => {
    const job = key_chain.then(task).catch(the_error)
    key_chain = job.then(noop, noop)
    return track(job)
  }

  const remove_keys_for = async (address) => {
    if (store === null || typeof store.load_keys !== 'function' || typeof store.save_keys !== 'function') return null
    const keys = await store.load_keys()
    if (keys instanceof Error) return keys
    const normalized = String(address ?? '').toUpperCase()
    let changed = false
    for (const kind of ['link_keys', 'long_term_keys', 'irks', 'csrks']) {
      const list = keys[kind] ?? []
      const kept = list.filter((entry) => entry.address !== normalized)
      if (kept.length !== list.length) changed = true
      keys[kind] = kept
    }
    if (!changed) return { removed: false, keys }
    const saved = await store.save_keys(keys)
    return saved instanceof Error ? saved : { removed: true, keys }
  }

  const save_device = (record) => {
    if (store === null || typeof store.save_device !== 'function') return Promise.resolve(true)
    return track(Promise.resolve().then(() => store.save_device(storable_device(record))).catch(the_error))
  }

  const remove_persisted = async (address) => {
    if (store === null) return
    if (typeof store.remove_device === 'function') await Promise.resolve().then(() => store.remove_device(address)).catch(the_error)
    await queue_key_job(() => remove_keys_for(address))
  }

  const sync_device = (result) => {
    if (result instanceof Error) return result
    const { record, previous, created, changed } = result
    const device_path_value = devices.path_for(record.address)
    const existing = holders.get(device_path_value)
    if (created || existing === undefined) {
      const holder = existing ?? { record }
      holder.record = record
      holders.set(device_path_value, holder)
      const handlers = device_handlers(record.address)
      server.add_interface(device_path_value, DEVICE_IFACE, device_interface({
        get_record: () => holder.record,
        handlers,
      }))
      if (is_audio_device(record)) {
        server.add_interface(device_path_value, MEDIA_CONTROL_IFACE, media.control_interface(record.address, () => holder.record))
        if (media.player_for(record.address) === null) media.create_player(record.address, device_path_value)
      }
      if (record.battery !== null) {
        server.add_interface(device_path_value, BATTERY_IFACE, battery_interface(() => holder.record))
      }
      sync_network_interface(device_path_value, holder, record, null)
      return result
    }
    existing.record = record
    if (changed.length > 0) server.notify(device_path_value, DEVICE_IFACE, changed)
    const before_battery = previous === null ? null : battery_properties(previous)
    const after_battery = battery_properties(record)
    if (before_battery === null && after_battery !== null) {
      server.add_interface(device_path_value, BATTERY_IFACE, battery_interface(() => existing.record))
    } else if (before_battery !== null && after_battery === null) {
      server.remove_interface(device_path_value, BATTERY_IFACE)
    } else if (before_battery !== null && after_battery !== null) {
      const names = Object.keys(after_battery).filter((name) => before_battery[name] !== after_battery[name])
      if (names.length > 0) server.notify(device_path_value, BATTERY_IFACE, names)
    }
    const was_audio = previous !== null && is_audio_device(previous)
    const now_audio = is_audio_device(record)
    if (!was_audio && now_audio) {
      server.add_interface(device_path_value, MEDIA_CONTROL_IFACE, media.control_interface(record.address, () => existing.record))
      if (media.player_for(record.address) === null) media.create_player(record.address, device_path_value)
    } else if (was_audio && !now_audio) {
      server.remove_interface(device_path_value, MEDIA_CONTROL_IFACE)
      const player = media.player_for(record.address)
      if (player !== null) player.remove()
    }
    sync_network_interface(device_path_value, existing, record, previous)
    return result
  }

  const sync_network_interface = (device_path_value, holder, record, previous) => {
    if (pan === null) return null
    const should = pan.enabled && is_pan_device(record)
    const had = holder.pan === true || (previous !== null && pan.enabled && is_pan_device(previous))
    if (should && !had) {
      holder.pan = true
      server.add_interface(device_path_value, NETWORK_IFACE, pan.interface_for(record.address, device_path_value))
    } else if (!should && had) {
      holder.pan = false
      server.remove_interface(device_path_value, NETWORK_IFACE)
    }
    return null
  }

  const device_handlers = (address) => ({
    set_alias: (value) => {
      const result = devices.set_alias(address, value)
      if (result instanceof Error) return result
      sync_device(result)
      save_device(result.record)
      return null
    },
    set_trusted: (value) => {
      const result = devices.set_trusted(address, value)
      if (result instanceof Error) return result
      sync_device(result)
      save_device(result.record)
      return null
    },
    set_blocked: async (value) => {
      const record = devices.get(address)
      if (record === null) return bluez_error('DoesNotExist', `unknown device ${address}`)
      const frame = value ? block_device(index, address, record.address_type) : unblock_device(index, address, record.address_type)
      const reply = await request(frame)
      if (reply instanceof Error) return reply
      const result = devices.set_blocked(address, value)
      if (result instanceof Error) return result
      sync_device(result)
      save_device(result.record)
      return null
    },
    set_wake_allowed: (value) => {
      const result = devices.set_wake_allowed(address, value)
      if (result instanceof Error) return result
      sync_device(result)
      save_device(result.record)
      return null
    },
    pair: (sender) => {
      const record = devices.get(address)
      if (record === null) return bluez_error('DoesNotExist', `unknown device ${address}`)
      if (record.paired === true) return bluez_error('AlreadyExists', 'device is already paired')
      return pairing.pair(sender, record)
    },
    cancel_pairing: () => pairing.cancel(address),
    connect: () => {
      const record = devices.get(address)
      return record === null ? bluez_error('DoesNotExist', `unknown device ${address}`) : connection.connect(record)
    },
    disconnect: async () => {
      const record = devices.get(address)
      if (record === null) return bluez_error('DoesNotExist', `unknown device ${address}`)
      const reply = await connection.disconnect(record)
      await disconnect_profile(address)
      return reply instanceof Error ? reply : null
    },
    remove_device: () => remove_device(address),
  })

  const remove_local_device = (address) => {
    const record = devices.get(address)
    if (record === null) return null
    const device_path_value = devices.path_for(address)
    pairing.forget(address, 'device removed')
    connection.cancel(address)
    cleanup_profile(address)
    media.remove_device(address)
    holders.delete(device_path_value)
    devices.remove(address)
    server.remove_object(device_path_value)
    return record
  }

  const remove_device = async (address) => {
    const record = devices.get(address)
    if (record === null) return bluez_error('DoesNotExist', `unknown device ${address}`)
    pairing.forget(address, 'device removed')
    connection.cancel(address)
    await request(unpair_device(index, address, record.address_type, true))
    const reply = await request(mgmt_remove_device(index, address, record.address_type))
    remove_local_device(address)
    await remove_persisted(address)
    return reply instanceof Error ? reply : null
  }

  const remove_device_by_path = (device_path_value) => {
    const record = devices.get_by_path(device_path_value)
    if (record === null) return bluez_error('DoesNotExist', `unknown device ${device_path_value}`)
    if (!String(device_path_value).startsWith(`${path}/`)) {
      return bluez_error('InvalidArguments', 'device does not belong to this adapter')
    }
    return remove_device(record.address)
  }

  server.add_interface(path, ADAPTER_IFACE, adapter_interface({
    model: adapter,
    discovery,
    on_remove_device: (device_path_value) => remove_device_by_path(device_path_value),
  }))

  const handle_key_event = (event) => {
    const address = event.key?.address ?? event.irk?.address ?? event.address
    if (event.event === MGMT_EV.NEW_LINK_KEY || event.event === MGMT_EV.NEW_LONG_TERM_KEY) {
      if (typeof address === 'string') {
        const result = devices.set_paired(address, { paired: true, bonded: true })
        if (!(result instanceof Error)) {
          sync_device(result)
          save_device(result.record)
        }
      }
      pairing.handle_event(event)
    }
    if (store === null || typeof store.apply_key_event !== 'function') return null
    return queue_key_job(() => store.apply_key_event(event))
  }

  const handle_event = (event) => {
    if (event === null || typeof event !== 'object') return null
    switch (event.event) {
      case MGMT_EV.DEVICE_FOUND: {
        const parsed = eir_of(event)
        if (!discovery.accepts(event, parsed)) return null
        return sync_device(devices.apply_found(event, parsed))
      }
      case MGMT_EV.DEVICE_CONNECTED: {
        const result = devices.apply_connected(event, eir_of(event))
        if (result instanceof Error) return result
        sync_device(result)
        connection.note_connected(result.record)
        return result
      }
      case MGMT_EV.DEVICE_DISCONNECTED: {
        const result = devices.apply_disconnected(event)
        if (result instanceof Error) return result
        sync_device(result)
        connection.note_disconnected(event, result.record)
        cleanup_profile(result.record.address)
        server.signal(devices.path_for(result.record.address), DEVICE_IFACE, 'Disconnected', 'ss', [
          reason_of(event.reason), String(event.reason ?? ''),
        ])
        return result
      }
      case MGMT_EV.CONNECT_FAILED: {
        const result = devices.apply_connect_failed(event)
        if (result instanceof Error) return result
        sync_device(result)
        connection.note_connect_failed(event, result.record)
        cleanup_profile(result.record.address)
        server.signal(devices.path_for(result.record.address), DEVICE_IFACE, 'Disconnected', 'ss', [
          failure_reason(event.status), String(event.error ?? ''),
        ])
        return result
      }
      case MGMT_EV.DEVICE_BLOCKED:
      case MGMT_EV.DEVICE_UNBLOCKED: {
        const blocked = event.event === MGMT_EV.DEVICE_BLOCKED
        const result = devices.set_blocked(event.address, blocked)
        if (result instanceof Error) return result
        sync_device(result)
        save_device(result.record)
        return result
      }
      case MGMT_EV.DEVICE_UNPAIRED: {
        cleanup_profile(event.address)
        if (devices.get(event.address) === null) return queue_key_job(() => remove_keys_for(event.address))
        const result = devices.set_paired(event.address, { paired: false, bonded: false, legacy_pairing: false })
        if (result instanceof Error) return result
        sync_device(result)
        save_device(result.record)
        return queue_key_job(() => remove_keys_for(event.address))
      }
      case MGMT_EV.DEVICE_REMOVED: {
        const record = remove_local_device(event.address)
        if (record === null) return null
        return track(remove_persisted(event.address))
      }
      case MGMT_EV.DEVICE_ADDED: {
        const result = devices.update(event.address, (record) => ({ address_type: event.address_type ?? record.address_type }))
        if (result instanceof Error) return result
        return sync_device(result)
      }
      case MGMT_EV.NEW_SETTINGS: {
        const was_powered = adapter.powered
        const names = adapter.apply_settings(event.settings ?? 0)
        if (was_powered && !adapter.powered) {
          for (const record of devices.all()) {
            if (!record.connected) continue
            sync_device(devices.apply_disconnected({ address: record.address }))
            cleanup_profile(record.address)
          }
        }
        return names
      }
      case MGMT_EV.DISCOVERING:
        return adapter.set_discovering(event.discovering === true)
      case MGMT_EV.NEW_LINK_KEY:
      case MGMT_EV.NEW_LONG_TERM_KEY:
      case MGMT_EV.NEW_IRK:
      case MGMT_EV.NEW_CSRK:
        return handle_key_event(event)
      case MGMT_EV.PIN_CODE_REQUEST:
      case MGMT_EV.USER_CONFIRM_REQUEST:
      case MGMT_EV.USER_PASSKEY_REQUEST:
      case MGMT_EV.PASSKEY_NOTIFY:
      case MGMT_EV.AUTH_FAILED:
        return pairing.handle_event(event)
      default:
        return null
    }
  }

  const set_battery = (address, percentage, options = {}) => {
    const result = devices.set_battery(address, percentage, options)
    if (result instanceof Error) return result
    return sync_device(result)
  }

  for (const stored of stored_devices) {
    const record = devices.load_record(stored)
    if (record instanceof Error) continue
    sync_device({ record, previous: null, created: true, changed: [] })
  }

  const settle = async () => {
    await adapter.settle()
    await Promise.all([...pending])
  }

  const tick = async (at = now()) => {
    await adapter.tick(at)
    await pairing.tick(at)
    await connection.tick(at)
    if (hogp !== null && typeof hogp.poll === 'function') {
      await Promise.resolve().then(() => hogp.poll()).catch(the_error)
    }
    await Promise.resolve().then(() => a2dp.poll()).catch(the_error)
    if (hfp !== null) await Promise.resolve().then(() => hfp.tick()).catch(the_error)
    await Promise.resolve().then(() => pan.tick()).catch(the_error)
    await settle()
    return null
  }

  const stop = () => {
    pairing.close()
    connection.close()
    if (hid !== null) track(Promise.resolve().then(() => hid.disconnect_all()).catch(the_error))
    if (hogp !== null) track(Promise.resolve().then(() => hogp.disconnect_all()).catch(the_error))
    track(Promise.resolve().then(() => a2dp.disconnect_all()).catch(the_error))
    track(Promise.resolve().then(() => avrcp.disconnect_all()).catch(the_error))
    if (hfp !== null) track(Promise.resolve().then(() => hfp.disconnect_all()).catch(the_error))
    track(Promise.resolve().then(() => pan.stop()).catch(the_error))
    gatt.stop()
    advertising.stop()
    media.stop()
  }

  return {
    index,
    path,
    adapter,
    discovery,
    pairing,
    connection,
    hid,
    hogp,
    a2dp,
    avrcp,
    hfp,
    pan,
    gatt,
    advertising,
    media,
    devices,
    handle_event,
    sync_device,
    set_battery,
    remove_device,
    remove_device_by_path,
    settle,
    tick,
    stop,
    keys,
  }
}
