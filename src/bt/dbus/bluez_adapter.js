import { bluez_error } from './names.js'

const get = (model, name) => () => model.snapshot()[name]

export const adapter_interface = ({ model, discovery, on_remove_device }) => ({
  managed: true,
  properties: {
    Address: { signature: 's', get: get(model, 'Address') },
    AddressType: { signature: 's', get: get(model, 'AddressType') },
    Name: { signature: 's', get: get(model, 'Name') },
    Alias: { signature: 's', get: get(model, 'Alias'), set: (value) => model.set_alias(value) },
    Class: { signature: 'u', get: get(model, 'Class') },
    Connectable: { signature: 'b', get: get(model, 'Connectable'), set: (value) => model.set_connectable(value) },
    Powered: { signature: 'b', get: get(model, 'Powered'), set: (value) => model.set_powered(value) },
    PowerState: { signature: 's', get: get(model, 'PowerState') },
    Discoverable: { signature: 'b', get: get(model, 'Discoverable'), set: (value) => model.set_discoverable(value) },
    DiscoverableTimeout: {
      signature: 'u', get: get(model, 'DiscoverableTimeout'), set: (value) => model.set_discoverable_timeout(value),
    },
    Pairable: { signature: 'b', get: get(model, 'Pairable'), set: (value) => model.set_pairable(value) },
    PairableTimeout: {
      signature: 'u', get: get(model, 'PairableTimeout'), set: (value) => model.set_pairable_timeout(value),
    },
    Discovering: { signature: 'b', get: get(model, 'Discovering') },
    UUIDs: { signature: 'as', get: get(model, 'UUIDs') },
    Modalias: { signature: 's', get: get(model, 'Modalias') },
    Roles: { signature: 'as', get: get(model, 'Roles') },
    Manufacturer: { signature: 'q', get: get(model, 'Manufacturer') },
    Version: { signature: 'y', get: get(model, 'Version') },
  },
  methods: {
    StartDiscovery: {
      in: '',
      out: '',
      handler: (message) => {
        if (!model.powered) return bluez_error('NotReady', 'Adapter is not powered')
        return discovery.start(message.sender)
      },
    },
    StopDiscovery: {
      in: '',
      out: '',
      handler: (message) => {
        if (!model.powered) return bluez_error('NotReady', 'Adapter is not powered')
        return discovery.stop(message.sender)
      },
    },
    SetDiscoveryFilter: {
      in: 'a{sv}',
      out: '',
      handler: (message) => {
        if (!model.powered) return bluez_error('NotReady', 'Adapter is not powered')
        return discovery.set_filter(message.sender, message.body?.[0])
      },
    },
    GetDiscoveryFilters: {
      in: '',
      out: 'as',
      handler: () => ({ signature: 'as', body: [discovery.filters()] }),
    },
    RemoveDevice: {
      in: 'o',
      out: '',
      handler: (message) => on_remove_device(String(message.body?.[0] ?? ''), message.sender),
    },
  },
  signals: {},
})
