import { create_server } from './dbus/server.js'
import { AGENT_MANAGER_IFACE, BLUEZ_NAME, BLUEZ_PATH, ERROR, named_error } from './dbus/names.js'
import { create_agent_bridge } from './agent_bridge.js'
import { create_profile_manager } from './profile_manager.js'
import { create_obex_service } from './obex/service.js'
import { agent_manager_interface } from './dbus/bluez_agent.js'
import { create_adapter_host } from './host.js'
import { create_mgmt_client } from './mgmt/client.js'
import { decode_read_commands, decode_read_index_list, decode_read_info, decode_read_version } from './mgmt/info.js'
import { read_commands, read_index_list, read_info, read_version } from './mgmt/ops.js'
import { create_rfkill } from './rfkill.js'
import { MGMT_EV } from './mgmt/events.js'
import { default_settings, empty_keys } from './store.js'
import { attempt, noop, the_error } from '../async.js'
import { EMPTY } from './bytes.js'
const TRUE_VALUES = new Set(['1', 'true', 'yes', 'on'])
const enabled = (value) => value === true || TRUE_VALUES.has(String(value ?? '').trim().toLowerCase())
const PROMPT_EVENTS = new Set([
  MGMT_EV.PIN_CODE_REQUEST,
  MGMT_EV.USER_CONFIRM_REQUEST,
  MGMT_EV.USER_PASSKEY_REQUEST,
  MGMT_EV.PASSKEY_NOTIFY,
])
const call = (fn) => (typeof fn === 'function' ? attempt(fn) : Promise.resolve(null))
const to_request = (mgmt) => (frame) =>
  mgmt !== null && typeof mgmt.request === 'function'
    ? attempt(() => mgmt.request(frame))
    : Promise.resolve(new Error('bt: no mgmt client'))
const read_store_context = async (store) => {
  const settings = store && typeof store.load_settings === 'function'
    ? await call(() => store.load_settings())
    : default_settings()
  const keys = store && typeof store.load_keys === 'function' ? await call(() => store.load_keys()) : empty_keys()
  let stored_devices = []
  if (store && typeof store.list_devices === 'function') {
    const addresses = await call(() => store.list_devices())
    if (!(addresses instanceof Error) && Array.isArray(addresses)) {
      const loaded = await Promise.all(addresses.map((address) => call(() => store.load_device(address))))
      stored_devices = loaded.filter((entry) => entry !== null && !(entry instanceof Error))
    }
  }
  return {
    settings: settings instanceof Error ? default_settings() : settings,
    keys: keys instanceof Error ? empty_keys() : keys,
    stored_devices,
  }
}
export const create_service = (
  {
    bus,
    transport = null,
    store = null,
    config = {},
    now = Date.now,
    rfkill = null,
    connect_device = null,
    connection_options = {},
    native = null,
    sound = null,
    client = null,
    wait = null,
    on_error = noop,
  } = {},
) => {
  const server = create_server({ bus, now })
  const hosts = new Map()
  const jobs = new Set()
  let context = { settings: default_settings(), keys: empty_keys(), stored_devices: [] }
  let stored_devices_used = false
  let started = false
  const report = (error) => {
    if (error != null && typeof on_error === 'function') on_error(error)
  }
  const track = (promise) => {
    const settled = Promise.resolve(promise).then(noop, noop)
    jobs.add(settled)
    settled.then(() => jobs.delete(settled))
    return promise
  }
  const bridge = create_agent_bridge({
    bus,
    now,
    on_remove: (agent) => {
      for (const host of hosts.values()) host.pairing.agent_gone(agent.owner, agent.path)
    },
  })
  server.add_interface(BLUEZ_PATH, AGENT_MANAGER_IFACE, agent_manager_interface(bridge))
  const profile_manager = create_profile_manager({ path: BLUEZ_PATH, server, bus, now })
  const obex_options = config !== null && typeof config?.obex === 'object' && config.obex !== null ? config.obex : {}
  const obex = enabled(config?.enable_obex) ? create_obex_service({ bus, server, ...obex_options }) : null
  server.on_disconnect((sender) => {
    bridge.disconnect(sender)
    for (const host of hosts.values()) {
      const discovered = host.discovery.disconnect(sender)
      if (typeof discovered?.then === 'function') track(attempt(() => discovered))
      host.pairing.disconnect(sender)
    }
  })
  const rfkill_controller = rfkill ?? create_rfkill({ now })
  const mgmt = client ??
    (transport === null ? null : create_mgmt_client({
      transport,
      now,
      on_event: (event) => dispatch(event),
      on_error: (error) => report(error),
    }))
  const request = to_request(mgmt)
  const dispatch = (event) => {
    if (event == null || typeof event !== 'object') return null
    if (event.event === MGMT_EV.INDEX_ADDED) {
      track(ensure_adapter(event.index))
      return null
    }
    if (event.event === MGMT_EV.INDEX_REMOVED) {
      remove_adapter(event.index)
      return null
    }
    const host = hosts.get(event.index)
    if (host === undefined) return null
    const result = host.handle_event(event)
    if (typeof result?.then === 'function') {
      if (PROMPT_EVENTS.has(event.event)) result.catch(noop)
      else track(result)
    }
    return result
  }
  const ensure_adapter = async (index) => {
    if (hosts.has(index)) return hosts.get(index)
    if (mgmt === null) return new Error('bt: no mgmt client')
    const reply = await request(read_info(index))
    if (reply instanceof Error) return reply
    const info = decode_read_info(reply.data ?? EMPTY)
    if (info instanceof Error) return info
    const stored_devices = stored_devices_used ? [] : context.stored_devices
    stored_devices_used = true
    const host = create_adapter_host({
      index,
      info,
      settings: context.settings,
      keys: context.keys,
      client: mgmt,
      store,
      agent_bridge: bridge,
      server,
      bus,
      config,
      now,
      rfkill: rfkill_controller,
      stored_devices,
      connect_device,
      connection_options,
      native,
      sound,
    })
    hosts.set(index, host)
    const failure = await host.adapter.startup(context.keys)
    if (failure instanceof Error) report(failure)
    return host
  }
  const remove_adapter = (index) => {
    const host = hosts.get(index)
    if (host === undefined) return false
    host.stop()
    hosts.delete(index)
    const prefix = `${host.path}/`
    for (const path of [...server.tree.paths()]) {
      if (path === host.path || path.startsWith(prefix)) server.remove_object(path)
    }
    return true
  }
  const query_mgmt = async () => {
    if (mgmt === null) return
    const reply = await request(read_version())
    if (reply instanceof Error) report(reply)
    else decode_read_version(reply.data ?? EMPTY)
    const commands = await request(read_commands())
    if (commands instanceof Error) report(commands)
    else decode_read_commands(commands.data ?? EMPTY)
    const indexes_reply = await request(read_index_list())
    if (indexes_reply instanceof Error) return report(indexes_reply)
    const indexes = decode_read_index_list(indexes_reply.data ?? EMPTY)
    if (indexes instanceof Error) return report(indexes)
    for (const index of indexes) {
      const host = await ensure_adapter(index)
      if (host instanceof Error) report(host)
    }
  }
  const pump_wait = async (signal) => {
    if (typeof wait === 'function') return wait()
    if (typeof transport?.wait === 'function') return attempt(() => transport.wait(null, signal)).catch(noop)
    await Promise.resolve()
  }
  const pumped_query = async () => {
    if (mgmt === null) return null
    if (transport === null || typeof transport.pump !== 'function') return query_mgmt()
    let done = false
    const abort = new AbortController()
    const running = query_mgmt().catch(the_error).finally(() => {
      done = true
      abort.abort()
    })
    while (!done) {
      const pumped = await call(() => transport.pump())
      if (pumped instanceof Error) report(pumped)
      if (!done) await pump_wait(abort.signal)
    }
    const failure = await running
    if (failure instanceof Error) report(failure)
    return null
  }
  const start = async () => {
    if (started) return true
    server.start()
    if (typeof bus.request_name === 'function') {
      const owned = await call(() => bus.request_name(BLUEZ_NAME, 0))
      if (owned instanceof Error) {
        server.stop()
        return owned
      }
      if (typeof owned?.code === 'number' && owned.code !== 1 && owned.code !== 4) {
        server.stop()
        return named_error(ERROR.NameExists, `org.bluez is already owned (code ${owned.code})`)
      }
    }
    if (mgmt !== null) {
      const client_started = mgmt.start()
      if (client_started instanceof Error) {
        server.stop()
        return client_started
      }
    }
    if (typeof rfkill_controller.refresh === 'function') await call(() => rfkill_controller.refresh())
    context = await read_store_context(store)
    if (obex !== null) {
      const obex_started = await call(() => obex.start())
      if (obex_started instanceof Error) report(obex_started)
    }
    await pumped_query()
    started = true
    return true
  }
  const tick = async (at = now()) => {
    if (mgmt !== null) mgmt.tick(at)
    if (transport !== null && typeof transport.pump === 'function') {
      const pumped = await call(() => transport.pump())
      if (pumped instanceof Error) report(pumped)
    }
    await call(() => rfkill_controller.poll(at))
    for (const host of hosts.values()) host.adapter.sync_power_state()
    for (const host of [...hosts.values()]) await host.tick(at)
    if (jobs.size > 0) await Promise.all([...jobs])
    return server.flush()
  }
  const stop = async () => {
    if (obex !== null) await call(() => obex.stop())
    for (const host of hosts.values()) host.stop()
    for (const agent of bridge.list()) bridge.disconnect(agent.owner)
    for (const host of hosts.values()) await host.settle()
    if (mgmt !== null) mgmt.close()
    if (typeof bus.release_name === 'function') await call(() => bus.release_name(BLUEZ_NAME))
    server.stop()
    if (transport !== null && typeof transport.close === 'function') await call(() => transport.close())
    hosts.clear()
    started = false
    return true
  }
  return {
    server,
    bridge,
    profile_manager,
    obex,
    mgmt,
    rfkill: rfkill_controller,
    transport,
    native,
    sound,
    store,
    config,
    start,
    stop,
    tick,
    handle_event: dispatch,
    adapters: () => hosts,
    host: (index) => hosts.get(index) ?? null,
    adapter: (index) => hosts.get(index)?.adapter ?? null,
    devices: (index) => hosts.get(index)?.devices ?? null,
    ready: () => started,
  }
}
