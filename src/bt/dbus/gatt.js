import { bluez_error } from './names.js'
import { as_bytes, option_map } from './variants.js'
const EMPTY = new Uint8Array(0)
const the_error = (error) => error
const method = (input, output, handler) => ({ in: input, out: output, handler })
const prop = (signature, get) => ({ signature, get })
const call = (fn, fallback, args = []) => { if (typeof fn !== 'function') return bluez_error('NotSupported', `${fallback} is not implemented`)
  return Promise.resolve().then(() => fn(...args)).catch(the_error) }
const bytes_result = (value) => { if (value instanceof Error) return value
  return { signature: 'ay', body: [as_bytes(value) ?? EMPTY] } }
const read_value = (model, message) =>
  Promise.resolve().then(() => call(model.read, 'ReadValue', [option_map(message.body?.[0])])).then(bytes_result).catch(the_error)
const write_value = (model, message) => call(model.write, 'WriteValue', [as_bytes(message.body?.[0]) ?? EMPTY, option_map(message.body?.[1])])
export const gatt_manager_interface = ({ register_application, unregister_application }) => ({ managed: true, properties: {}, methods: { RegisterApplication: method('oa{sv}', '', (message) => { const [path, options] = message.body ?? []
      return call(register_application, 'RegisterApplication', [String(path ?? ''), option_map(options), message]) }),
    UnregisterApplication: method('o', '', (message) => { const [path] = message.body ?? []
      return call(unregister_application, 'UnregisterApplication', [String(path ?? ''), message]) }), }, signals: {}, })
export const gatt_service_interface = (model) => ({ managed: true, properties: { UUID: prop('s', () => model.uuid), Primary: prop('b', () => model.primary === true), Device: prop('o', () => model.device), Includes: prop('ao', () => model.includes), },
  methods: {}, signals: {}, })
export const gatt_characteristic_interface = (model) => ({ managed: true, properties: { UUID: prop('s', () => model.uuid), Service: prop('o', () => model.service), Value: prop('ay', () => model.value()),
    WriteAcquired: prop('b', () => model.write_acquired === true), NotifyAcquired: prop('b', () => model.notify_acquired === true),
    Notifying: prop('b', () => model.notifying === true), Flags: prop('as', () => model.flags), MTU: prop('q', () => model.mtu), }, methods: {
    ReadValue: method('a{sv}', 'ay', (message) => read_value(model, message)),
    WriteValue: method('aya{sv}', '', (message) => write_value(model, message)),
    StartNotify: method('', '', () => call(model.start_notify, 'StartNotify')),
    StopNotify: method('', '', () => call(model.stop_notify, 'StopNotify')), }, signals: {}, })
export const gatt_descriptor_interface = (model) => ({ managed: true, properties: { UUID: prop('s', () => model.uuid), Characteristic: prop('o', () => model.characteristic), Value: prop('ay', () => model.value()), }, methods: {
    ReadValue: method('a{sv}', 'ay', (message) => read_value(model, message)),
    WriteValue: method('aya{sv}', '', (message) => write_value(model, message)), }, signals: {}, })
