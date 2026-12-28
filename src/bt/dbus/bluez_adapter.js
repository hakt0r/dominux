import { bluez_error } from './names.js'
const get = (model, name) => () => model.snapshot()[name]
const method = (input, output, handler) => ({ in: input, out: output, handler })
const prop = (signature, getter, setter) => (setter === undefined ? { signature, get: getter } : { signature, get: getter, set: setter })
export const adapter_interface = ({ model, discovery, on_remove_device }) => { const p = (name, signature, setter) => prop(signature, get(model, name), setter)
  const when_powered = (action) => (message) => model.powered ? action(message) : bluez_error('NotReady', 'Adapter is not powered')
  return { managed: true, properties: { Address: p('Address', 's'), AddressType: p('AddressType', 's'), Name: p('Name', 's'), Alias: p('Alias', 's', (value) => model.set_alias(value)), Class: p('Class', 'u'),
      Connectable: p('Connectable', 'b', (value) => model.set_connectable(value)), Powered: p('Powered', 'b', (value) => model.set_powered(value)),
      PowerState: p('PowerState', 's'), Discoverable: p('Discoverable', 'b', (value) => model.set_discoverable(value)),
      DiscoverableTimeout: p('DiscoverableTimeout', 'u', (value) => model.set_discoverable_timeout(value)),
      Pairable: p('Pairable', 'b', (value) => model.set_pairable(value)),
      PairableTimeout: p('PairableTimeout', 'u', (value) => model.set_pairable_timeout(value)), Discovering: p('Discovering', 'b'),
      UUIDs: p('UUIDs', 'as'), Modalias: p('Modalias', 's'), Roles: p('Roles', 'as'), Manufacturer: p('Manufacturer', 'q'),
      Version: p('Version', 'y'), }, methods: { StartDiscovery: method('', '', when_powered((message) => discovery.start(message.sender))),
      StopDiscovery: method('', '', when_powered((message) => discovery.stop(message.sender))),
      SetDiscoveryFilter: method('a{sv}', '', when_powered((message) => discovery.set_filter(message.sender, message.body?.[0]))),
      GetDiscoveryFilters: method('', 'as', () => ({ signature: 'as', body: [discovery.filters()] })),
      RemoveDevice: method('o', '', (message) => on_remove_device(String(message.body?.[0] ?? ''), message.sender)), }, signals: {}, } }
