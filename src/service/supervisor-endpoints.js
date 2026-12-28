import { the_error } from '../async.js'
import { create_control_server } from './control.js'
import { attach_service_manager } from './manager/index.js'
export const create_control_runtime = ({ control_api, roots, options }) => {
  let control_server = null
  let control_error = null
  let control_attempted = false
  const ensure = async () => {
    if (options.control === false || control_attempted) return control_server
    control_attempted = true
    const path = options.control_path ?? `${roots.runtime}/service.sock`
    const server = await create_control_server({
      ...(options.control_options ?? {}),
      path,
      scope: options.scope ?? roots.scope ?? 'session',
      allowed_uid: options.allowed_uid,
      control: control_api,
    })
    if (server instanceof Error) {
      control_error = server
      return null
    }
    const started = await server.start()
    if (started instanceof Error) {
      control_error = started
      return null
    }
    control_server = server
    return control_server
  }
  const stop = async () => {
    if (control_server === null) return null
    const server = control_server
    control_server = null
    await server.stop().catch(the_error)
    return null
  }
  return {
    ensure,
    stop,
    server: () => control_server,
    error: () => control_error,
  }
}
export const create_manager_runtime = ({ manager_options, control_api, events, is_stopping, on_attached }) => {
  let service_manager = null
  let manager_error = null
  const ensure = async () => {
    if (manager_options === null || service_manager !== null || manager_error !== null || is_stopping()) {
      return service_manager
    }
    const attached = await attach_service_manager({
      ...manager_options,
      control: control_api,
      events,
      close_bus: manager_options.close_bus ?? true,
    })
    if (attached instanceof Error) {
      manager_error = attached
      return null
    }
    service_manager = attached
    on_attached()
    return service_manager
  }
  const stop = async () => {
    if (service_manager === null) return null
    const manager = service_manager
    service_manager = null
    await Promise.resolve().then(() => manager.close()).catch(the_error)
    return null
  }
  return {
    ensure,
    stop,
    current: () => service_manager,
    error: () => manager_error,
  }
}
