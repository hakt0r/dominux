import { env, stat } from 'rt:io'
import { connect_manager } from '../../src/service/manager/client.js'
import { decode_unit_properties } from '../../src/service/manager/interface.js'
import { attempt, the_null } from '../../src/async.js'
const socket_exists = async (path) => !((await stat(path).catch(the_null)) instanceof Error)
const dbus_address_of = (deps = {}) => {
  if (typeof deps.dbus_address === 'string' && deps.dbus_address !== '') return deps.dbus_address
  if (typeof deps.runtime === 'string' && deps.runtime !== '') return `unix:path=${deps.runtime}/bus`
  if (!Object.hasOwn(deps, 'runtime') && deps.use_dbus !== true && deps.dbus !== true) return null
  const from_env = env('DBUS_SESSION_BUS_ADDRESS')
  return typeof from_env === 'string' && from_env !== '' ? from_env : null
}
const path_of_address = (address) =>
  typeof address === 'string' && address.startsWith('unix:path=')
    ? address.slice('unix:path='.length).split(',')[0]
    : null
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
  const client = await attempt(() => connect_manager({ address, timeout: deps.dbus_timeout_ms ?? 1000 }))
  if (client instanceof Error) return { client: null, owned: false }
  return { client, owned: typeof client.close === 'function' }
}
const as_unit_record = (value, name = null) => {
  if (value === null || value === undefined || typeof value !== 'object') return value
  if (value instanceof Map) return decode_unit_properties(value, name)
  if (value.name === undefined && (value.Name !== undefined || value.ActiveState !== undefined)) {
    return decode_unit_properties(value, name)
  }
  return value
}
const as_unit_record_or_error = (value, name) => (value instanceof Error ? value : as_unit_record(value, name))
const call_client = (client, method, args) => attempt(() => method.call(client, ...args))
export const dbus_list_units = async (client) => {
  if (client === null || client === undefined) return null
  const method = client.list_units ?? client.listUnits ?? null
  if (typeof method !== 'function') return null
  const value = await call_client(client, method, [])
  return value instanceof Error || !Array.isArray(value) ? null : value.map(String)
}
export const dbus_get_unit = async (client, name) => {
  if (client === null || client === undefined) return null
  if (typeof client === 'function') return as_unit_record_or_error(await call_client(null, client, [name]), name)
  const method = client.get_unit ?? client.getUnit ?? null
  if (typeof method !== 'function') return null
  return as_unit_record_or_error(await call_client(client, method, [name]), name)
}
const MUTATION_METHODS = Object.freeze({
  start: ['start_unit', 'startUnit'],
  stop: ['stop_unit', 'stopUnit'],
  restart: ['restart_unit', 'restartUnit'],
})
const mutation_method = (client, verb) => {
  const [snake, camel] = MUTATION_METHODS[verb] ?? []
  const method = client[snake] ?? client[camel] ?? null
  return typeof method === 'function' ? method.bind(client) : null
}
const fetch_mutation = (client, method, name) => attempt(() => method(name))
const mutate_function = async (client, verb, name) =>
  as_unit_record_or_error(await attempt(() => client(verb, name)), name)
const mutate_result = async (client, verb, name, value) => {
  if (value instanceof Error) return value
  if (value === null || value === undefined || value === true) return dbus_get_unit(client, name)
  if (value === false) return Object.assign(new Error(`${verb} ${name} failed`), { code: 'failed' })
  return as_unit_record(value, name)
}
export const dbus_mutate = async (client, verb, name) => {
  if (client === null || client === undefined) return null
  if (typeof client === 'function') return mutate_function(client, verb, name)
  const method = mutation_method(client, verb)
  if (method === null) return null
  const value = await fetch_mutation(client, method, name)
  return mutate_result(client, verb, name, value)
}
