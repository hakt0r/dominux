import { bluez_error } from './names.js'
import { as_bytes, option_map } from './variants.js'

const EMPTY = new Uint8Array(0)
const the_error = (error) => error

const method = (input, output, handler) => ({ in: input, out: output, handler })

const call = (fn, fallback, args = []) => {
  if (typeof fn !== 'function') return bluez_error('NotSupported', `${fallback} is not implemented`)
  return Promise.resolve().then(() => fn(...args)).catch(the_error)
}

const bytes_of = (value) => {
  if (value instanceof Error) return value
  const bytes = as_bytes(value)
  return bytes === null ? EMPTY : bytes
}

const bytes_result = (value) => {
  const bytes = bytes_of(value)
  return bytes instanceof Error ? bytes : { signature: 'ay', body: [bytes] }
}

const options_of = (value) => option_map(value)

const read_options = (message) => options_of(message.body?.[0])

const write_parts = (message) => [
  as_bytes(message.body?.[0]) ?? EMPTY,
  options_of(message.body?.[1]),
]

export const gatt_manager_interface = ({ register_application, unregister_application }) => ({
  managed: true,
  properties: {},
  methods: {
    RegisterApplication: method('oa{sv}', '', (message) => {
      const [path, options] = message.body ?? []
      return call(register_application, 'RegisterApplication', [String(path ?? ''), options_of(options), message])
    }),
    UnregisterApplication: method('o', '', (message) => {
      const [path] = message.body ?? []
      return call(unregister_application, 'UnregisterApplication', [String(path ?? ''), message])
    }),
  },
  signals: {},
})

export const gatt_service_interface = (model) => ({
  managed: true,
  properties: {
    UUID: { signature: 's', get: () => model.uuid },
    Primary: { signature: 'b', get: () => model.primary === true },
    Device: { signature: 'o', get: () => model.device },
    Includes: { signature: 'ao', get: () => model.includes },
  },
  methods: {},
  signals: {},
})

export const gatt_characteristic_interface = (model) => ({
  managed: true,
  properties: {
    UUID: { signature: 's', get: () => model.uuid },
    Service: { signature: 'o', get: () => model.service },
    Value: { signature: 'ay', get: () => model.value() },
    WriteAcquired: { signature: 'b', get: () => model.write_acquired === true },
    NotifyAcquired: { signature: 'b', get: () => model.notify_acquired === true },
    Notifying: { signature: 'b', get: () => model.notifying === true },
    Flags: { signature: 'as', get: () => model.flags },
    MTU: { signature: 'q', get: () => model.mtu },
  },
  methods: {
    ReadValue: method('a{sv}', 'ay', (message) =>
      Promise.resolve().then(() => call(model.read, 'ReadValue', [read_options(message)]))
        .then(bytes_result).catch(the_error)),
    WriteValue: method('aya{sv}', '', (message) => {
      const [value, options] = write_parts(message)
      return call(model.write, 'WriteValue', [value, options])
    }),
    StartNotify: method('', '', () => call(model.start_notify, 'StartNotify')),
    StopNotify: method('', '', () => call(model.stop_notify, 'StopNotify')),
  },
  signals: {},
})

export const gatt_descriptor_interface = (model) => ({
  managed: true,
  properties: {
    UUID: { signature: 's', get: () => model.uuid },
    Characteristic: { signature: 'o', get: () => model.characteristic },
    Value: { signature: 'ay', get: () => model.value() },
  },
  methods: {
    ReadValue: method('a{sv}', 'ay', (message) =>
      Promise.resolve().then(() => call(model.read, 'ReadValue', [read_options(message)]))
        .then(bytes_result).catch(the_error)),
    WriteValue: method('aya{sv}', '', (message) => {
      const [value, options] = write_parts(message)
      return call(model.write, 'WriteValue', [value, options])
    }),
  },
  signals: {},
})
