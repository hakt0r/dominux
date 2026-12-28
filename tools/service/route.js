// route — how the CLI reaches a live manager: D-Bus first for reads, control
// socket or D-Bus for mutations, with injected clients for tests.

import { env, stat } from 'rt:io'
import { connect_manager } from '../../src/service/manager/client.js'
import { decode_unit_properties } from '../../src/service/manager/interface.js'

const the_error = (error) => error
const the_null = () => null

const socket_exists = async (path) => !((await stat(path).catch(the_null)) instanceof Error)

export const dbus_address_of = (deps = {}) => {
  if (typeof deps.dbus_address === 'string' && deps.dbus_address !== '') return deps.dbus_address
  if (typeof deps.runtime === 'string' && deps.runtime !== '') return `unix:path=${deps.runtime}/bus`
  if (!Object.hasOwn(deps, 'runtime') && deps.use_dbus !== true && deps.dbus !== true) return null
  const from_env = env('DBUS_SESSION_BUS_ADDRESS')
  return typeof from_env === 'string' && from_env !== '' ? from_env : null
}

const path_of_address = (address) => {
  if (typeof address !== 'string' || !address.startsWith('unix:path=')) return null
  return address.slice('unix:path='.length).split(',')[0]
}

export const open_dbus_client = async (deps = {}) => {
  if (deps.dbus === false || deps.use_dbus === false) return { client: null, owned: false }
  if (deps.manager_client !== undefined && deps.manager_client !== null) {
    return { client: deps.manager_client, owned: false }
  }
  if (typeof deps.dbus === 'function' || (deps.dbus !== null && typeof deps.dbus === 'object')) {
    return { client: deps.dbus, owned: false }
  }
  const address = dbus_address_of(deps)
  if (address === null) return { client: null, owned: false }
  const path = path_of_address(address)
  if (path !== null && !await socket_exists(path)) return { client: null, owned: false }
  const client = await connect_manager({ address, timeout: deps.dbus_timeout_ms ?? 1000 }).catch(the_error)
  if (client instanceof Error) return { client: null, owned: false }
  return { client, owned: typeof client.close === 'function' }
}

export const as_unit_record = (value, name = null) => {
  if (value === null || value === undefined) return value
  if (value instanceof Map) return decode_unit_properties(value, name)
  if (typeof value !== 'object') return value
  if (value.name === undefined && (value.Name !== undefined || value.ActiveState !== undefined)) {
    return decode_unit_properties(value, name)
  }
  return value
}

export const dbus_list_units = async (client) => {
  if (client === null || client === undefined) return null
  const method = typeof client.list_units === 'function'
    ? client.list_units
    : typeof client.listUnits === 'function' ? client.listUnits : null
  if (method === null) return null
  const value = await Promise.resolve().then(() => method.call(client)).catch(the_error)
  if (value instanceof Error || !Array.isArray(value)) return null
  return value.map(String)
}

export const dbus_get_unit = async (client, name) => {
  if (client === null || client === undefined) return null
  if (typeof client === 'function') {
    const value = await Promise.resolve().then(() => client(name)).catch(the_error)
    return value instanceof Error ? value : as_unit_record(value, name)
  }
  const method = typeof client.get_unit === 'function'
    ? client.get_unit
    : typeof client.getUnit === 'function' ? client.getUnit : null
  if (method === null) return null
  const value = await Promise.resolve().then(() => method.call(client, name)).catch(the_error)
  return value instanceof Error ? value : as_unit_record(value, name)
}

const mutation_method = (client, verb) => {
  const snake = { start: 'start_unit', stop: 'stop_unit', restart: 'restart_unit' }[verb]
  const camel = { start: 'startUnit', stop: 'stopUnit', restart: 'restartUnit' }[verb]
  if (typeof client[snake] === 'function') return client[snake].bind(client)
  if (typeof client[camel] === 'function') return client[camel].bind(client)
  return null
}

export const dbus_mutate = async (client, verb, name) => {
  if (client === null || client === undefined) return null
  if (typeof client === 'function') {
    const value = await Promise.resolve().then(() => client(verb, name)).catch(the_error)
    return value instanceof Error ? value : as_unit_record(value, name)
  }
  const method = mutation_method(client, verb)
  if (method === null) return null
  const value = await Promise.resolve().then(() => method(name)).catch(the_error)
  if (value instanceof Error) return value
  if (value === null || value === undefined || value === true) return dbus_get_unit(client, name)
  if (value === false) return Object.assign(new Error(`${verb} ${name} failed`), { code: 'failed' })
  return as_unit_record(value, name)
}
