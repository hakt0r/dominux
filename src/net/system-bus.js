import { env } from 'rt:io'
import { connect } from '../dbus/bus.js'
import { the_error } from '../async.js'
export const SYSTEM_BUS_SOCKETS = Object.freeze([
  '/run/dbus/system_bus_socket',
  '/var/run/dbus/system_bus_socket',
])
export const system_addresses = (read_env = env) =>
  [read_env('DBUS_SYSTEM_BUS_ADDRESS'), ...SYSTEM_BUS_SOCKETS.map((path) => `unix:path=${path}`)]
    .filter((address) => typeof address === 'string' && address !== '')
export const open_system_bus = async (options = {}) => {
  const connect_bus = options.connect_bus ?? connect
  const list = options.addresses ?? system_addresses(options.read_env ?? env)
  let failure = new Error('no system bus address')
  for (const address of list) {
    const bus = await Promise.resolve().then(() => connect_bus({ address })).catch(the_error)
    if (!(bus instanceof Error)) return bus
    failure = bus
  }
  return failure
}
