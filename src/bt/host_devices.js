import { battery_properties, is_audio_device } from './devices.js'
import { storable_device } from './device_record.js'
import { block_device, remove_device as mgmt_remove_device, unblock_device, unpair_device } from './mgmt/ops.js'
import { BATTERY_IFACE, bluez_error, DEVICE_IFACE, MEDIA_CONTROL_IFACE, NETWORK_IFACE } from './dbus/names.js'
import { battery_interface, device_interface } from './dbus/bluez_device.js'
import { is_pan_device } from './pan/index.js'
import { attempt } from '../async.js'
const missing_device = (address) => bluez_error('DoesNotExist', `unknown device ${address}`)
export const create_device_surface = (
  {
    index,
    path,
    devices,
    media,
    server,
    store,
    pairing,
    connection,
    pan,
    track,
    cleanup_profile,
    disconnect_profile,
    queue_key_job,
    remove_keys_for,
    request,
  },
) => {
  const holders = new Map()
  const save_device = (record) =>
    store === null || typeof store.save_device !== 'function'
      ? Promise.resolve(true)
      : track(attempt(() => store.save_device(storable_device(record))))
  const remove_persisted = async (address) => {
    if (store === null) return
    if (typeof store.remove_device === 'function') await attempt(() => store.remove_device(address))
    await queue_key_job(() => remove_keys_for(address))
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
  const add_audio_interfaces = (device_path_value, holder, record) => {
    server.add_interface(
      device_path_value,
      MEDIA_CONTROL_IFACE,
      media.control_interface(record.address, () => holder.record),
    )
    if (media.player_for(record.address) === null) media.create_player(record.address, device_path_value)
  }
  const sync_battery = (device_path_value, holder, previous, record) => {
    const before = previous === null ? null : battery_properties(previous)
    const after = battery_properties(record)
    if (before === null && after !== null) {
      server.add_interface(
        device_path_value,
        BATTERY_IFACE,
        battery_interface(() => holder.record),
      )
    } else if (before !== null && after === null) server.remove_interface(device_path_value, BATTERY_IFACE)
    else if (before !== null && after !== null) {
      const names = Object.keys(after).filter((name) => before[name] !== after[name])
      if (names.length > 0) server.notify(device_path_value, BATTERY_IFACE, names)
    }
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
      server.add_interface(
        device_path_value,
        DEVICE_IFACE,
        device_interface({ get_record: () => holder.record, handlers: device_handlers(record.address) }),
      )
      if (is_audio_device(record)) add_audio_interfaces(device_path_value, holder, record)
      if (record.battery !== null) {
        server.add_interface(
          device_path_value,
          BATTERY_IFACE,
          battery_interface(() => holder.record),
        )
      }
      sync_network_interface(device_path_value, holder, record, null)
      return result
    }
    existing.record = record
    if (changed.length > 0) server.notify(device_path_value, DEVICE_IFACE, changed)
    sync_battery(device_path_value, existing, previous, record)
    const was_audio = previous !== null && is_audio_device(previous)
    const now_audio = is_audio_device(record)
    if (!was_audio && now_audio) add_audio_interfaces(device_path_value, existing, record)
    else if (was_audio && !now_audio) {
      server.remove_interface(device_path_value, MEDIA_CONTROL_IFACE)
      media.player_for(record.address)?.remove()
    }
    sync_network_interface(device_path_value, existing, record, previous)
    return result
  }
  const mutate_device = (address, action) => {
    const result = action()
    if (result instanceof Error) return result
    sync_device(result)
    save_device(result.record)
    return null
  }
  const device_handlers = (address) => ({
    set_alias: (value) => mutate_device(address, () => devices.set_alias(address, value)),
    set_trusted: (value) => mutate_device(address, () => devices.set_trusted(address, value)),
    set_wake_allowed: (value) => mutate_device(address, () => devices.set_wake_allowed(address, value)),
    set_blocked: async (value) => {
      const record = devices.get(address)
      if (record === null) return missing_device(address)
      const frame = value
        ? block_device(index, address, record.address_type)
        : unblock_device(index, address, record.address_type)
      const reply = await request(frame)
      return reply instanceof Error ? reply : mutate_device(address, () => devices.set_blocked(address, value))
    },
    pair: (sender) => {
      const record = devices.get(address)
      if (record === null) return missing_device(address)
      if (record.paired === true) return bluez_error('AlreadyExists', 'device is already paired')
      return pairing.pair(sender, record)
    },
    cancel_pairing: () => pairing.cancel(address),
    connect: () => {
      const record = devices.get(address)
      return record === null ? missing_device(address) : connection.connect(record)
    },
    disconnect: async () => {
      const record = devices.get(address)
      if (record === null) return missing_device(address)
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
    if (record === null) return missing_device(address)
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
  const set_battery = (address, percentage, options = {}) => {
    const result = devices.set_battery(address, percentage, options)
    return result instanceof Error ? result : sync_device(result)
  }
  return {
    sync_device,
    mutate_device,
    save_device,
    remove_local_device,
    remove_persisted,
    remove_device,
    remove_device_by_path,
    set_battery,
  }
}
