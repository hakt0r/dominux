import { battery_properties, device_properties, DEVICE_SIGNATURES } from '../devices.js'
import { bluez_error } from './names.js'
import { method } from './definition.js'
const WRITABLE = Object.freeze({
  Alias: 'set_alias',
  Trusted: 'set_trusted',
  Blocked: 'set_blocked',
  WakeAllowed: 'set_wake_allowed',
})

const invoke = (handler, fallback, args) =>
  typeof handler === 'function' ? handler(...args) : bluez_error('NotSupported', `${fallback} is not implemented`)
export const device_interface = ({ get_record, handlers }) => {
  const properties = {}
  for (const name of Object.keys(DEVICE_SIGNATURES)) {
    const setter_name = WRITABLE[name]
    const definition = { signature: DEVICE_SIGNATURES[name], get: () => device_properties(get_record())[name] }
    if (setter_name !== undefined) definition.set = (value) => invoke(handlers[setter_name], `Set ${name}`, [value])
    properties[name] = definition
  }
  const call = (name, build) => (message) => invoke(handlers[name], name, build(message))
  return {
    managed: true,
    properties,
    methods: {
      Pair: method('', '', call('pair', (message) => [message.sender])),
      CancelPairing: method('', '', call('cancel_pairing', () => [])),
      Connect: method('', '', call('connect', () => [])),
      Disconnect: method('', '', call('disconnect', () => [])),
      ConnectProfile: method('s', '', call('connect_profile', (message) => [message.body?.[0]])),
      DisconnectProfile: method('s', '', call('disconnect_profile', (message) => [message.body?.[0]])),
      RemoveDevice: method('', '', call('remove_device', () => [])),
    },
    signals: { Disconnected: { signature: 'ss' } },
  }
}
const battery_prop = (get_record, name, signature) => ({
  signature,
  get: () => battery_properties(get_record())?.[name],
})
export const battery_interface = (get_record) => ({
  managed: true,
  properties: {
    Percentage: battery_prop(get_record, 'Percentage', 'y'),
    Charging: battery_prop(get_record, 'Charging', 'b'),
    Source: battery_prop(get_record, 'Source', 's'),
  },
  methods: {},
  signals: {},
})
