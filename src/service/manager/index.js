// manager — the D-Bus front end over the control object. attach connects to a
// bus when one is available and returns an Error value when it is not, so the
// supervisor can simply ignore a missing session bus.

import { connect } from '../../dbus/bus.js'
import { create_service_manager } from './server.js'
import { BUS_NAME } from './interface.js'

export * from './interface.js'
export { create_service_manager } from './server.js'
export { connect_manager, create_manager_client, map_dbus_error } from './client.js'

const the_error = (error) => error

export const attach_service_manager = async (options = {}) => {
  const supplied = options.bus ?? null
  let bus = supplied
  let owns_bus = false
  if (bus === null) {
    if (typeof options.address !== 'string' || options.address === '') {
      return Object.assign(new Error('dominux service manager: no session bus address'), { code: 'not-running' })
    }
    const opener = typeof options.connect === 'function'
      ? options.connect
      : (address) => connect({ address, timeout: options.timeout ?? 5000 })
    bus = await Promise.resolve().then(() => opener(options.address)).catch(the_error)
    if (bus instanceof Error) return bus
    owns_bus = true
  }
  const manager = create_service_manager({ ...options, bus, owns_bus })
  if (manager instanceof Error) {
    if (owns_bus) await Promise.resolve().then(() => bus.close()).catch(the_error)
    return manager
  }
  const started = await Promise.resolve().then(() => manager.start()).catch(the_error)
  if (started instanceof Error) {
    await manager.close()
    return started
  }
  if (started?.ok !== true) {
    await manager.close()
    return started?.error instanceof Error
      ? started.error
      : Object.assign(new Error(`cannot own ${BUS_NAME}`), { code: 'name-taken' })
  }
  return manager
}
