// client — call org.dominux.ServiceManager over the src/dbus client transport
// and translate D-Bus errors back into the control error codes.

import { connect } from '../../dbus/bus.js'
import {
  BUS_NAME,
  OBJECT_PATH,
  INTERFACE,
  METHODS,
  decode_unit_properties,
  error_code_of,
} from './interface.js'

const the_error = (error) => error

export const map_dbus_error = (error) => {
  if (!(error instanceof Error)) return error
  const name = error.dbusName ?? error.name ?? ''
  const mapped = new Error(error.message)
  mapped.code = error_code_of(name)
  mapped.dbusName = name
  mapped.body = error.body
  mapped.cause = error
  return mapped
}

const call_method = async (bus, member, signature = '', body = [], timeout = 5000) => {
  const reply = await Promise.resolve()
    .then(() => bus.call({
      destination: BUS_NAME,
      path: OBJECT_PATH,
      interface: INTERFACE,
      member,
      signature,
      body,
      timeout,
    }))
    .catch(the_error)
  if (reply instanceof Error) return map_dbus_error(reply)
  return Array.isArray(reply) ? reply : [reply]
}

export const create_manager_client = (bus, options = {}) => {
  const timeout = options.timeout ?? 5000
  let closed = false

  const call = (member, signature, body) => {
    if (closed) return Promise.resolve(Object.assign(new Error('dominux service manager client is closed'), { code: 'failed' }))
    return call_method(bus, member, signature, body, options.timeout ?? timeout)
  }

  const list_units = async () => {
    const reply = await call('ListUnits', METHODS.ListUnits.signature, [])
    if (reply instanceof Error) return reply
    return Array.isArray(reply[0]) ? reply[0].map(String) : []
  }

  const get_unit = async (name) => {
    const reply = await call('GetUnit', METHODS.GetUnit.signature, [String(name)])
    if (reply instanceof Error) return reply
    return decode_unit_properties(reply[0], String(name))
  }

  const action = async (member, name) => {
    const reply = await call(member, METHODS[member].signature, [String(name)])
    if (reply instanceof Error) return reply
    return get_unit(name)
  }

  const reload = async () => {
    const reply = await call('Reload', METHODS.Reload.signature, [])
    return reply instanceof Error ? reply : {}
  }

  const close = async () => {
    if (closed) return null
    closed = true
    if (options.owns_bus === true && typeof bus.close === 'function') {
      await Promise.resolve().then(() => bus.close()).catch(the_error)
    }
    return null
  }

  return {
    bus,
    list_units,
    get_unit,
    start_unit: (name) => action('StartUnit', name),
    stop_unit: (name) => action('StopUnit', name),
    restart_unit: (name) => action('RestartUnit', name),
    reload,
    close,
    call_method: (member, signature, body) => call(member, signature, body),
  }
}

export const connect_manager = async (options = {}) => {
  if (options.bus !== undefined && options.bus !== null) return create_manager_client(options.bus, options)
  const address = options.address ?? null
  if (typeof address !== 'string' || address === '') {
    return Object.assign(new Error('dominux service manager: no bus address'), { code: 'not-running' })
  }
  const opener = typeof options.connect === 'function'
    ? options.connect
    : (target) => connect({ address: target, timeout: options.timeout ?? 5000 })
  const bus = await Promise.resolve().then(() => opener(address)).catch(the_error)
  if (bus instanceof Error) return bus
  return create_manager_client(bus, { ...options, owns_bus: options.owns_bus ?? true })
}
