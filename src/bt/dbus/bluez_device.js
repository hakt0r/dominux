import { DEVICE_SIGNATURES, battery_properties, device_properties } from '../devices.js'
import { bluez_error } from './names.js'

const WRITABLE = Object.freeze({
  Alias: 'set_alias',
  Trusted: 'set_trusted',
  Blocked: 'set_blocked',
  WakeAllowed: 'set_wake_allowed',
})

const method = (in_signature, out_signature, handler) => ({ in: in_signature, out: out_signature, handler })

const invoke = (handler, fallback, args) =>
  typeof handler === 'function' ? handler(...args) : bluez_error('NotSupported', `${fallback} is not implemented`)

const property = (get_record, name, handler) => {
  const definition = {
    signature: DEVICE_SIGNATURES[name],
    get: () => device_properties(get_record())[name],
  }
  if (handler !== undefined) definition.set = (value) => invoke(handler, `Set ${name}`, [value])
  return definition
}

export const device_interface = ({ get_record, handlers }) => {
  const properties = {}
  for (const name of Object.keys(DEVICE_SIGNATURES)) {
    const setter = WRITABLE[name] === undefined ? undefined : handlers[WRITABLE[name]]
    properties[name] = property(get_record, name, setter)
  }
  return {
    managed: true,
    properties,
    methods: {
      Pair: method('', '', (message) => invoke(handlers.pair, 'Pair', [message.sender])),
      CancelPairing: method('', '', () => invoke(handlers.cancel_pairing, 'CancelPairing', [])),
      Connect: method('', '', () => invoke(handlers.connect, 'Connect', [])),
      Disconnect: method('', '', () => invoke(handlers.disconnect, 'Disconnect', [])),
      ConnectProfile: method('s', '', (message) => invoke(handlers.connect_profile, 'ConnectProfile', [message.body?.[0]])),
      DisconnectProfile: method('s', '', (message) => invoke(handlers.disconnect_profile, 'DisconnectProfile', [message.body?.[0]])),
      RemoveDevice: method('', '', () => invoke(handlers.remove_device, 'RemoveDevice', [])),
    },
    signals: {
      Disconnected: { signature: 'ss' },
    },
  }
}

export const battery_interface = (get_record) => ({
  managed: true,
  properties: {
    Percentage: { signature: 'y', get: () => battery_properties(get_record())?.Percentage },
    Charging: { signature: 'b', get: () => battery_properties(get_record())?.Charging },
    Source: { signature: 's', get: () => battery_properties(get_record())?.Source },
  },
  methods: {},
  signals: {},
})
