import { GATT_MANAGER_IFACE, OBJECT_MANAGER, bluez_error } from './dbus/names.js'
import { gatt_manager_interface } from './dbus/gatt.js'
import { option_get, option_map } from './dbus/variants.js'
import { validate_object_path } from '../dbus/validate.js'
import {
  add_gatt_application, build_gatt_application, remove_gatt_application,
} from './gatt_application.js'

const the_error = (error) => error

const invalid_path = (path) =>
  validate_object_path(path) instanceof Error ? bluez_error('InvalidArguments', `invalid path ${path}`) : null

const failed = (error, fallback) =>
  bluez_error('Failed', error instanceof Error ? error.message : fallback)

export const create_gatt_manager = ({
  path,
  server,
  bus = null,
  now = Date.now,
  get_application_objects = null,
  default_mtu = 23,
} = {}) => {
  const applications = new Map()
  let started = false
  let off_disconnect = null

  const fetch_objects = async (app_path, message) => {
    if (typeof get_application_objects === 'function') {
      return Promise.resolve().then(() => get_application_objects(app_path, message)).catch(the_error)
    }
    if (typeof bus?.call !== 'function') {
      return bluez_error('NotSupported', 'application objects are unavailable')
    }
    const reply = await Promise.resolve().then(() => bus.call({
      destination: message?.sender ?? '',
      path: app_path,
      interface: OBJECT_MANAGER,
      member: 'GetManagedObjects',
      signature: '',
      body: [],
    })).catch(the_error)
    if (reply instanceof Error) return reply
    return Array.isArray(reply) ? (reply[0] ?? new Map()) : reply
  }

  const register = (app_path, app, options, owner, source) => {
    const record = { path: app_path, owner, options, app, source, registered_at: now() }
    add_gatt_application(server, app)
    applications.set(app_path, record)
    return record
  }

  const add_application = (app_path, descriptor, options = {}) => {
    const invalid = invalid_path(app_path)
    if (invalid !== null) return invalid
    if (applications.has(app_path)) return bluez_error('AlreadyExists', `application ${app_path} is already registered`)
    const opts = option_map(options)
    const device = typeof option_get(opts, 'Device') === 'string' ? option_get(opts, 'Device') : path
    const app = build_gatt_application({
      root: app_path, descriptor, server, default_mtu, device,
    })
    if (app instanceof Error) return app
    return register(app_path, app, opts, options.sender ?? '', descriptor)
  }

  const register_application = async (app_path, options, message) => {
    const invalid = invalid_path(app_path)
    if (invalid !== null) return invalid
    if (applications.has(app_path)) return bluez_error('AlreadyExists', `application ${app_path} is already registered`)
    const source = await fetch_objects(app_path, message)
    if (source instanceof Error) return failed(source, 'application lookup failed')
    if (source === null || source === undefined) return bluez_error('Failed', 'application returned no objects')
    const opts = option_map(options)
    const device = typeof option_get(opts, 'Device') === 'string' ? option_get(opts, 'Device') : path
    const app = build_gatt_application({
      root: app_path, source, server, default_mtu, device,
    })
    if (app instanceof Error) return app
    register(app_path, app, opts, message?.sender ?? '', source)
    return null
  }

  const remove_application = (app_path) => {
    const record = applications.get(app_path)
    if (record === undefined) return bluez_error('DoesNotExist', `unknown application ${app_path}`)
    remove_gatt_application(server, record.app)
    applications.delete(app_path)
    return null
  }

  const unregister_application = (app_path, message) =>
    remove_application(app_path, message?.sender)

  const notify_value = (characteristic_path, bytes) => {
    for (const record of applications.values()) {
      const characteristic = record.app.characteristics.find((entry) => entry.path === characteristic_path)
      if (characteristic !== undefined) return characteristic.notify(bytes)
    }
    return bluez_error('DoesNotExist', `unknown characteristic ${characteristic_path}`)
  }

  const disconnect = (sender) => {
    for (const [app_path, record] of [...applications]) {
      if (record.owner === sender) remove_application(app_path)
    }
    return null
  }

  const start = () => {
    if (started) return true
    started = true
    server.add_interface(path, GATT_MANAGER_IFACE, gatt_manager_interface({
      register_application,
      unregister_application,
    }))
    off_disconnect = typeof server.on_disconnect === 'function' ? server.on_disconnect(disconnect) : null
    return true
  }

  const stop = () => {
    if (!started) return false
    started = false
    for (const app_path of [...applications.keys()]) remove_application(app_path)
    server.remove_interface(path, GATT_MANAGER_IFACE)
    if (typeof off_disconnect === 'function') off_disconnect()
    off_disconnect = null
    return true
  }

  start()

  return {
    path,
    add_application,
    register_application,
    remove_application,
    unregister_application,
    notify_value,
    application: (app_path) => applications.get(app_path) ?? null,
    applications: () => new Map(applications),
    stop,
  }
}
