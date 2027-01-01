import { env } from 'rt:io'
import { connect } from '../dbus/bus.js'
import { attempt, noop, the_error } from '../async.js'
const DEFAULT_TIMEOUT_MS = 1000,
  SYSTEM_BUS_ADDRESS = 'unix:path=/run/dbus/system_bus_socket',
  SYSTEM_BUS_FALLBACK = 'unix:path=/var/run/dbus/system_bus_socket'
const owner_call = (name, timeout) => ({
  destination: 'org.freedesktop.DBus',
  path: '/org/freedesktop/DBus',
  interface: 'org.freedesktop.DBus',
  member: 'NameHasOwner',
  signature: 's',
  body: [name],
  timeout,
})

const present = (value) => typeof value === 'string' && value !== ''
const env_value = (options, key) => {
  if (options.env === undefined) {
    const value = env(key)
    return present(value) ? value : null
  }
  const value = typeof options.env === 'function' ? options.env(key) : options.env?.[key]
  return present(value) ? value : null
}
const addresses_of = (options, kind) => {
  const values = kind === 'system'
    ? [options.system_address, env_value(options, 'DBUS_SYSTEM_BUS_ADDRESS'), SYSTEM_BUS_ADDRESS, SYSTEM_BUS_FALLBACK]
    : [
      options.session_address,
      env_value(options, 'DBUS_SESSION_BUS_ADDRESS'),
      present(options.runtime ?? options.roots?.runtime)
        ? `unix:path=${options.runtime ?? options.roots?.runtime}/bus`
        : null,
    ]
  return [...new Set(values.filter(present))]
}
const close_bus = (bus) => Promise.resolve().then(() => bus?.close?.()).catch(noop)
export const create_dbus_probe = (options = {}) => {
  const connect_bus = options.connect ?? connect,
    timeout = options.timeout ?? DEFAULT_TIMEOUT_MS,
    links = new Map(),
    opening = new Map()
  let closed = false
  const open_link = async (kind) => {
    let failure = new Error(`dbus: no ${kind} bus address`)
    for (const address of addresses_of(options, kind)) {
      const bus = await attempt(() => connect_bus({ address, timeout, auth_timeout: timeout, reconnect: false }))
      if (!(bus instanceof Error) && bus !== null && bus !== undefined) return { address, bus }
      if (bus instanceof Error) failure = bus
    }
    return failure
  }
  const drop_link = async (kind) => {
    const cached = links.get(kind)
    if (cached === undefined) return
    links.delete(kind)
    await close_bus(cached.bus)
  }
  const bus_for = async (kind) => {
    if (closed) return new Error('dbus probe closed')
    const cached = links.get(kind)
    if (cached !== undefined && cached.bus?.connected !== false) return cached.bus
    if (cached !== undefined) await drop_link(kind)
    const in_flight = opening.get(kind)
    if (in_flight !== undefined) return in_flight
    const pending = open_link(kind).then(async (link) => {
      opening.delete(kind)
      if (link instanceof Error) return link
      if (closed) {
        await close_bus(link.bus)
        return new Error('dbus probe closed')
      }
      links.set(kind, link)
      return link.bus
    })
    opening.set(kind, pending)
    return pending
  }
  const dbus_name = async (name, bus = 'session') => {
    if (!present(name)) return false
    const kind = bus === 'system' ? 'system' : 'session', connection = await bus_for(kind)
    if (connection instanceof Error) return false
    const reply = await attempt(() => connection.call(owner_call(name, timeout)))
    if (reply instanceof Error) {
      await drop_link(kind)
      return false
    }
    return Array.isArray(reply) && reply[0] === true
  }
  const watch_name = (name, bus = 'session', onChange) => {
    if (!present(name) || typeof onChange !== 'function') return null
    const kind = bus === 'system' ? 'system' : 'session'
    let off = null
    let cancelled = false
    const start = async () => {
      const connection = await bus_for(kind)
      if (connection instanceof Error || cancelled || typeof connection.on !== 'function') return
      off = connection.on(
        {
          type: 'signal',
          sender: 'org.freedesktop.DBus',
          path: '/org/freedesktop/DBus',
          interface: 'org.freedesktop.DBus',
          member: 'NameOwnerChanged',
        },
        (info) => {
          const body = Array.isArray(info?.body) ? info.body : []
          if (body[0] === name) onChange()
        },
      )
    }
    start().catch(noop)
    return () => {
      cancelled = true
      if (typeof off === 'function') off()
      off = null
    }
  }
  const close = async () => {
    closed = true
    const cached = [...links.values()]
    links.clear()
    const in_flight = [...opening.values()]
    opening.clear()
    await Promise.all(cached.map((link) => close_bus(link.bus)))
    const opened = await Promise.all(in_flight.map((waiting) => Promise.resolve(waiting).catch(the_error)))
    for (const bus of opened) if (!(bus instanceof Error)) await close_bus(bus)
  }
  return { dbus_name, watch_name, close }
}
