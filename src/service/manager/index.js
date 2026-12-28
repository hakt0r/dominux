import { connect } from '../../dbus/bus.js'
import {
  BUS_NAME,
  error_name_of,
  ERRORS,
  INTERFACE,
  METHODS,
  OBJECT_PATH,
  SIGNALS,
  unit_properties,
} from './interface.js'
export * from './interface.js'
export { connect_manager, create_manager_client, map_dbus_error } from './client.js'
import { noop, the_error } from '../../async.js'
const denied = (message = 'permission denied') =>
  Object.assign(new Error(message), { dbusName: ERRORS.PermissionDenied, code: 'permission-denied' })
const has_sender = (collection, sender) => {
  if (collection === null || collection === undefined) return true
  if (typeof collection.has === 'function') return collection.has(sender)
  if (Array.isArray(collection)) return collection.includes(sender)
  return collection[sender] === true
}
const authorize_call = async (options, info, member, args) => {
  if (typeof options.authorize === 'function') {
    const result = await Promise.resolve().then(() =>
      options.authorize({ info, member, args, sender: info?.sender ?? null })
    ).catch(the_error)
    if (result instanceof Error) return result
    if (result === false || (typeof result === 'object' && result !== null && result.ok === false)) {
      return denied(result?.message)
    }
    return null
  }
  if (!has_sender(options.allowed_senders, info?.sender ?? null)) return denied()
  if (typeof options.authorize_sender === 'function') {
    const result = await Promise.resolve().then(() => options.authorize_sender(info?.sender ?? null, member)).catch(
      the_error,
    )
    if (result instanceof Error) return result
    if (result !== true) return denied()
  }
  return null
}
const send_message = async (bus, info, fields) => {
  if (typeof info?.sender !== 'string' || info.sender === '') return null
  return Promise.resolve().then(() => bus.send({ destination: info.sender, replySerial: info.serial, ...fields }))
    .catch(the_error)
}
const reply_message = (bus, info, signature, body) =>
  send_message(bus, info, { type: 'method_return', signature: signature ?? '', body: body ?? [] })
const error_message = (bus, info, errorName, message) =>
  send_message(bus, info, { type: 'error', errorName, signature: 's', body: [String(message ?? errorName)] })
const reply_failure = (
  bus,
  info,
  error,
) => (error instanceof Error
  ? error_message(bus, info, error.dbusName ?? error_name_of(error.code), error.message)
  : error_message(bus, info, ERRORS.Failed, String(error)))
const call_control = async (control, method, ...args) => {
  if (typeof control?.[method] !== 'function') {
    return Object.assign(new Error(`control op ${method} is not available`), { code: 'not-managable' })
  }
  const value = await Promise.resolve().then(() => control[method](...args)).catch(the_error)
  return value
}
const unit_name_arg = (info) => {
  const name = Array.isArray(info?.body) ? info.body[0] : undefined
  return typeof name === 'string' && name !== '' ? name : null
}
const CONTROL_METHODS = Object.freeze({ StartUnit: 'start', StopUnit: 'stop', RestartUnit: 'restart' })
const handle_call = async (info, options) => {
  const bus = options.bus, control = options.control ?? {}
  if (info?.path !== undefined && info.path !== OBJECT_PATH) {
    return error_message(bus, info, ERRORS.UnknownObject, `unknown object ${info.path}`)
  }
  if (info?.interface !== undefined && info.interface !== INTERFACE) {
    return error_message(bus, info, ERRORS.UnknownInterface, `unknown interface ${info.interface}`)
  }
  const member = info?.member ?? '', method = METHODS[member]
  if (method === undefined) return error_message(bus, info, ERRORS.UnknownMethod, `unknown method ${member}`)
  if ((info?.signature ?? '') !== method.signature) {
    return error_message(bus, info, ERRORS.InvalidArgs, `${member} expects signature '${method.signature}'`)
  }
  const auth = await authorize_call(options, info, member, info?.body ?? [])
  if (auth !== null) return reply_failure(bus, info, auth)
  if (member === 'ListUnits') {
    const records = await call_control(control, 'list')
    if (records instanceof Error) return reply_failure(bus, info, records)
    const names = (Array.isArray(records) ? records : []).map((
      record,
    ) => (typeof record === 'string' ? record : record?.name))
      .filter((name) => typeof name === 'string' && name !== '')
    return reply_message(bus, info, METHODS.ListUnits.reply, [names])
  }
  if (member === 'Reload') {
    const value = await call_control(control, 'reload')
    if (value instanceof Error) return reply_failure(bus, info, value)
    return reply_message(bus, info, METHODS.Reload.reply, [])
  }
  const name = unit_name_arg(info)
  if (name === null) return error_message(bus, info, ERRORS.InvalidArgs, `${member} requires a service name`)
  const value = await call_control(control, member === 'GetUnit' ? 'status' : CONTROL_METHODS[member], name)
  if (value instanceof Error) return reply_failure(bus, info, value)
  if (member === 'GetUnit') {
    if (value === null || value === undefined) {
      return error_message(bus, info, ERRORS.UnknownUnit, `unknown service unit ${name}`)
    }
    return reply_message(bus, info, METHODS.GetUnit.reply, [unit_properties(value)])
  }
  return reply_message(bus, info, METHODS[member].reply, [])
}
const signal_of = (event) => {
  if (event?.type === 'state') {
    return {
      member: 'UnitStateChanged',
      signature: SIGNALS.UnitStateChanged,
      body: [String(event.name), String(event.old ?? ''), String(event.new ?? ''), String(event.reason ?? '')],
    }
  }
  if (event?.type === 'failed') {
    return {
      member: 'UnitFailed',
      signature: SIGNALS.UnitFailed,
      body: [
        String(event.name),
        String(event.reason ?? 'failed'),
        Number.isInteger(event.exitCode) ? event.exitCode : 0,
      ],
    }
  }
  return null
}
export const create_service_manager = (options = {}) => {
  const bus = options.bus
  if (bus === null || bus === undefined) return new Error('dominux service manager: bus is required')
  const events = options.events ?? null, on_error = typeof options.on_error === 'function' ? options.on_error : noop
  let closed = false
  let name_owned = false
  let off_methods = null
  let unsubscribe = null
  const emit = (fields) => {
    if (closed || typeof bus.emit !== 'function') return null
    Promise.resolve().then(() => bus.emit({ path: OBJECT_PATH, interface: INTERFACE, ...fields })).catch(on_error)
    return null
  }
  const on_event = (event) => {
    const signal = signal_of(event)
    if (signal !== null) emit(signal)
  }
  off_methods = typeof bus.on === 'function'
    ? bus.on({ type: 'method_call', path: OBJECT_PATH, interface: INTERFACE }, (info) => {
      if (closed) return null
      return handle_call(info, { ...options, bus, control: options.control ?? {} })
    })
    : noop
  if (events !== null && typeof events.subscribe === 'function') unsubscribe = events.subscribe(on_event)
  const start = async () => {
    if (closed) return { ok: false, error: new Error('dominux service manager is closed') }
    if (typeof bus.request_name !== 'function') {
      name_owned = true
      return { ok: true, code: 0 }
    }
    const reply = await Promise.resolve().then(() => bus.request_name(BUS_NAME)).catch(the_error)
    if (reply instanceof Error) {
      name_owned = false
      return { ok: false, error: reply }
    }
    const code = reply?.code ?? 0
    name_owned = code === 1 || code === 4
    if (!name_owned) {
      return {
        ok: false,
        code,
        error: Object.assign(new Error(`cannot own ${BUS_NAME} (reply code ${code})`), { code: 'name-taken' }),
      }
    }
    return { ok: true, code }
  }
  const pump = async () => {
    if (closed || typeof bus.pump !== 'function') return 0
    const count = await Promise.resolve().then(() => bus.pump({ timeout: options.pump_timeout_ms ?? 0 })).catch(
      the_error,
    )
    return count instanceof Error ? 0 : count
  }
  const close = async () => {
    if (closed) return null
    closed = true
    if (typeof off_methods === 'function') off_methods()
    if (typeof unsubscribe === 'function') unsubscribe()
    off_methods = null
    unsubscribe = null
    if (name_owned && typeof bus.release_name === 'function') {
      await Promise.resolve().then(() => bus.release_name(BUS_NAME)).catch(the_error)
    }
    name_owned = false
    if (options.owns_bus === true && typeof bus.close === 'function') {
      await Promise.resolve().then(() => bus.close()).catch(the_error)
    }
    return null
  }
  return {
    bus_name: BUS_NAME,
    path: OBJECT_PATH,
    interface: INTERFACE,
    start,
    pump,
    close,
    handle: (info) => handle_call(info, { ...options, bus, control: options.control ?? {} }),
    owned: () => name_owned,
    signals: SIGNALS,
    errors: ERRORS,
  }
}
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
