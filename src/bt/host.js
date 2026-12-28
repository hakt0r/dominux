import { create_adapter } from './adapter.js'
import { create_discovery } from './discovery.js'
import { create_pairing } from './pairing.js'
import { create_connection } from './connection.js'
import { create_device_registry } from './devices.js'
import { create_hid_host, is_hid_device } from './profiles/hid/index.js'
import { create_hogp_host, is_hogp_device } from './profiles/hogp/index.js'
import { create_hfp_host, is_hfp_device } from './profiles/hfp/index.js'
import { create_gatt_manager } from './gatt_manager.js'
import { create_advertising_manager } from './advertising.js'
import { create_pan_manager } from './pan/index.js'
import { create_device_surface } from './host_devices.js'
import { failure_reason, reason_of } from './device_record.js'
import { parse_eir } from './eir.js'
import { MGMT_EV } from './mgmt/events.js'
import { ADAPTER_IFACE, DEVICE_IFACE } from './dbus/names.js'
import { adapter_path } from './dbus/objects.js'
import { adapter_interface } from './dbus/bluez_adapter.js'
import { create_media_manager } from './media.js'
import { create_a2dp_host } from './profiles/a2dp/index.js'
import { create_avrcp_host } from './profiles/avrcp/index.js'
import { attempt, noop, the_error } from '../async.js'
const TRUE_VALUES = new Set(['1', 'true', 'yes', 'on'])
const enabled = (value) => value === true || TRUE_VALUES.has(String(value ?? '').trim().toLowerCase())
const eir_of = (event) => {
  if (!(event?.eir instanceof Uint8Array)) return null
  const parsed = parse_eir(event.eir)
  return parsed instanceof Error ? null : parsed
}
export const create_adapter_host = (
  {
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
  },
) => {
  const path = adapter_path(index)
  const devices = create_device_registry({ adapter_path: path, now })
  const media = create_media_manager({ index, path, server, sound, now })
  const a2dp = create_a2dp_host({ native, sound, media, now, ...(connection_options.a2dp ?? {}) })
  const avrcp = create_avrcp_host({ native, media, now, ...(connection_options.avrcp ?? {}) })
  const gatt = create_gatt_manager({
    path,
    server,
    bus,
    now,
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
  const pending = new Set()
  let key_chain = Promise.resolve()
  const track = (promise) => {
    const settled = Promise.resolve(promise).then(noop, noop)
    pending.add(settled)
    settled.then(() => pending.delete(settled))
    return promise
  }
  const request = (frame) =>
    client !== null && typeof client.request === 'function'
      ? attempt(() => client.request(frame))
      : Promise.resolve(new Error('bt: no mgmt client'))
  const adapter = create_adapter({
    index,
    info,
    settings,
    client,
    store,
    now,
    rfkill,
    notify: (names) => server.notify(path, ADAPTER_IFACE, names),
  })
  const discovery = create_discovery({ index, request, now })
  const pairing = create_pairing({ index, request, agents: agent_bridge, adapter_path: path, now })
  const has_native = native != null
  const hid = has_native ? create_hid_host({ native, now, ...(connection_options.hid ?? {}) }) : null
  const hogp = has_native
    ? create_hogp_host({
      native,
      now,
      on_battery: (address, level) => {
        const result = devices.set_battery(address, level)
        return result instanceof Error ? result : surface.sync_device(result)
      },
      ...(connection_options.hogp ?? {}),
    })
    : null
  const hfp = has_native && enabled(config.enable_hfp)
    ? create_hfp_host({ native, sound, now, ...(connection_options.hfp ?? {}) })
    : null
  const profile_connect = hid === null && hogp === null && hfp === null ? null : async (options) => {
    const record = options?.record
    if (hogp !== null && is_hogp_device(record)) {
      const connected = await hogp.connect(options)
      if (connected instanceof Error) return connected
      const resolved = devices.set_services_resolved(connected.address ?? options.address, true)
      if (!(resolved instanceof Error)) surface.sync_device(resolved)
      return null
    }
    const host = (hid !== null && is_hid_device(record) && hid) || (hfp !== null && is_hfp_device(record) && hfp)
    if (host) {
      const connected = await host.connect(options)
      return connected instanceof Error ? connected : null
    }
    return null
  }
  const injected_connect = typeof connect_device === 'function' ? connect_device : null
  const connection = create_connection({
    index,
    request,
    now,
    connect_device: injected_connect ?? profile_connect,
    ...connection_options,
  })
  const disconnect_profile = async (address) => {
    const results = await Promise.all([
      hid === null ? null : attempt(() => hid.disconnect(address)),
      hogp === null ? null : attempt(() => hogp.disconnect(address)),
      attempt(() => a2dp.disconnect(address)),
      attempt(() => avrcp.disconnect(address)),
      hfp === null ? null : attempt(() => hfp.disconnect(address)),
      pan === null || !pan.connections().has(String(address).toUpperCase())
        ? null
        : attempt(() => pan.disconnect(address)),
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
  const surface = create_device_surface({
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
  })
  const {
    sync_device,
    mutate_device,
    save_device,
    remove_local_device,
    remove_persisted,
    remove_device,
    remove_device_by_path,
    set_battery,
  } = surface
  server.add_interface(
    path,
    ADAPTER_IFACE,
    adapter_interface({
      model: adapter,
      discovery,
      on_remove_device: (device_path_value) => remove_device_by_path(device_path_value),
    }),
  )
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
  const device_event = (result, after) => {
    if (result instanceof Error) return result
    sync_device(result)
    if (after) after(result)
    return result
  }
  const handle_event = (event) => {
    if (event === null || typeof event !== 'object') return null
    switch (event.event) {
      case MGMT_EV.DEVICE_FOUND: {
        const parsed = eir_of(event)
        if (!discovery.accepts(event, parsed)) return null
        return sync_device(devices.apply_found(event, parsed))
      }
      case MGMT_EV.DEVICE_CONNECTED:
        return device_event(
          devices.apply_connected(event, eir_of(event)),
          (result) => connection.note_connected(result.record),
        )
      case MGMT_EV.DEVICE_DISCONNECTED:
        return device_event(devices.apply_disconnected(event), (result) => {
          connection.note_disconnected(event, result.record)
          cleanup_profile(result.record.address)
          server.signal(devices.path_for(result.record.address), DEVICE_IFACE, 'Disconnected', 'ss', [
            reason_of(event.reason),
            String(event.reason ?? ''),
          ])
        })
      case MGMT_EV.CONNECT_FAILED:
        return device_event(devices.apply_connect_failed(event), (result) => {
          connection.note_connect_failed(event, result.record)
          cleanup_profile(result.record.address)
          server.signal(devices.path_for(result.record.address), DEVICE_IFACE, 'Disconnected', 'ss', [
            failure_reason(event.status),
            String(event.error ?? ''),
          ])
        })
      case MGMT_EV.DEVICE_BLOCKED:
      case MGMT_EV.DEVICE_UNBLOCKED:
        return mutate_device(
          event.address,
          () => devices.set_blocked(event.address, event.event === MGMT_EV.DEVICE_BLOCKED),
        )
      case MGMT_EV.DEVICE_UNPAIRED: {
        cleanup_profile(event.address)
        const removed = queue_key_job(() => remove_keys_for(event.address))
        if (devices.get(event.address) === null) return removed
        const result = devices.set_paired(event.address, { paired: false, bonded: false, legacy_pairing: false })
        if (result instanceof Error) return result
        sync_device(result)
        save_device(result.record)
        return removed
      }
      case MGMT_EV.DEVICE_REMOVED: {
        const record = remove_local_device(event.address)
        return record === null ? null : track(remove_persisted(event.address))
      }
      case MGMT_EV.DEVICE_ADDED: {
        const result = devices.update(
          event.address,
          (record) => ({ address_type: event.address_type ?? record.address_type }),
        )
        return result instanceof Error ? result : sync_device(result)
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
  for (const stored of stored_devices) {
    const record = devices.load_record(stored)
    if (!(record instanceof Error)) sync_device({ record, previous: null, created: true, changed: [] })
  }
  const settle = async () => {
    await adapter.settle()
    await Promise.all([...pending])
  }
  const tick = async (at = now()) => {
    await adapter.tick(at)
    await pairing.tick(at)
    await connection.tick(at)
    if (hogp !== null && typeof hogp.poll === 'function') await attempt(() => hogp.poll())
    await attempt(() => a2dp.poll())
    if (hfp !== null) await attempt(() => hfp.tick())
    await attempt(() => pan.tick())
    await settle()
    return null
  }
  const stop = () => {
    pairing.close()
    connection.close()
    if (hid !== null) track(attempt(() => hid.disconnect_all()))
    if (hogp !== null) track(attempt(() => hogp.disconnect_all()))
    track(attempt(() => a2dp.disconnect_all()))
    track(attempt(() => avrcp.disconnect_all()))
    if (hfp !== null) track(attempt(() => hfp.disconnect_all()))
    track(attempt(() => pan.stop()))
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
