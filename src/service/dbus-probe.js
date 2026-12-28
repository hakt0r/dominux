import { env } from 'rt:io'
import { connect } from '../dbus/bus.js'

const DEFAULT_TIMEOUT_MS = 1000
const SYSTEM_BUS_ADDRESS = 'unix:path=/run/dbus/system_bus_socket'
const SYSTEM_BUS_FALLBACK = 'unix:path=/var/run/dbus/system_bus_socket'
const BUS_DESTINATION = 'org.freedesktop.DBus'
const BUS_PATH = '/org/freedesktop/DBus'
const BUS_INTERFACE = 'org.freedesktop.DBus'
const the_error = (error) => error
const the_noop = () => {}
const present = (value) => typeof value === 'string' && value !== ''

const env_value = (options, key) => {
  if (options.env === undefined) {
    const value = env(key)
    return present(value) ? value : null
  }
  const value = typeof options.env === 'function' ? options.env(key) : options.env?.[key]
  return present(value) ? value : null
}

const runtime_address = (options) => {
  const runtime = options.runtime ?? options.roots?.runtime ?? null
  return present(runtime) ? `unix:path=${runtime}/bus` : null
}

const unique = (values) => [...new Set(values.filter(present))]

const addresses_of = (options, bus) =>
  bus === 'system'
    ? unique([options.system_address, env_value(options, 'DBUS_SYSTEM_BUS_ADDRESS'), SYSTEM_BUS_ADDRESS, SYSTEM_BUS_FALLBACK])
    : unique([options.session_address, env_value(options, 'DBUS_SESSION_BUS_ADDRESS'), runtime_address(options)])

const bus_kind = (bus) => (bus === 'system' ? 'system' : 'session')

const close_bus = (bus) => Promise.resolve().then(() => bus?.close?.()).catch(the_noop)

const owner_call = (name, timeout) => ({
  destination: BUS_DESTINATION,
  path: BUS_PATH,
  interface: BUS_INTERFACE,
  member: 'NameHasOwner',
  signature: 's',
  body: [name],
  timeout,
})

export const create_dbus_probe = (options = {}) => {
  const connect_bus = options.connect ?? connect
  const timeout = options.timeout ?? DEFAULT_TIMEOUT_MS
  const links = new Map()
  const opening = new Map()
  let closed = false

  const connect_to = async (address) =>
    Promise.resolve()
      .then(() => connect_bus({ address, timeout, auth_timeout: timeout, reconnect: false }))
      .catch(the_error)

  const open_link = async (kind) => {
    let failure = new Error(`dbus: no ${kind} bus address`)
    for (const address of addresses_of(options, kind)) {
      const bus = await connect_to(address)
      if (!(bus instanceof Error) && bus !== null && bus !== undefined) return { address, bus }
      if (bus instanceof Error) failure = bus
    }
    return failure
  }

  const bus_for = async (kind) => {
    if (closed) return new Error('dbus probe closed')
    const cached = links.get(kind)
    if (cached !== undefined && cached.bus?.connected !== false) return cached.bus
    if (cached !== undefined) {
      links.delete(kind)
      close_bus(cached.bus)
    }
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

  const drop_link = async (kind) => {
    const cached = links.get(kind)
    if (cached === undefined) return
    links.delete(kind)
    await close_bus(cached.bus)
  }

  const dbus_name = async (name, bus = 'session') => {
    if (!present(name)) return false
    const kind = bus_kind(bus)
    const connection = await bus_for(kind)
    if (connection instanceof Error) return false
    const reply = await Promise.resolve()
      .then(() => connection.call(owner_call(name, timeout)))
      .catch(the_error)
    if (reply instanceof Error) {
      await drop_link(kind)
      return false
    }
    return Array.isArray(reply) && reply[0] === true
  }

  const close = async () => {
    closed = true
    const cached = [...links.values()]
    links.clear()
    const in_flight = [...opening.values()]
    opening.clear()
    await Promise.all(cached.map((link) => close_bus(link.bus)))
    const opened = await Promise.all(in_flight.map((waiting) => Promise.resolve(waiting).catch(the_error)))
    for (const bus of opened) {
      if (!(bus instanceof Error)) await close_bus(bus)
    }
  }

  return { dbus_name, close }
}
