const method = (input, output, handler) => ({ in: input, out: output, handler })

export const le_advertising_manager_interface = ({
  manager,
  register_advertisement,
  unregister_advertisement,
}) => ({
  managed: true,
  properties: {
    ActiveInstances: { signature: 'y', get: () => manager.active_instances() },
    SupportedInstances: { signature: 'y', get: () => manager.supported_instances },
    SupportedIncludes: { signature: 'as', get: () => manager.supported_includes },
    SupportedSecondaryChannels: { signature: 'as', get: () => manager.supported_secondary_channels },
    SupportedCapabilities: { signature: 'a{sv}', get: () => manager.supported_capabilities },
  },
  methods: {
    RegisterAdvertisement: method('oa{sv}', '', (message) => {
      const [path, options] = message.body ?? []
      return register_advertisement(String(path ?? ''), options, message.sender ?? '')
    }),
    UnregisterAdvertisement: method('o', '', (message) => {
      const [path] = message.body ?? []
      return unregister_advertisement(String(path ?? ''), message.sender ?? '')
    }),
  },
  signals: {},
})

export const advertisement_interface = (model) => ({
  managed: true,
  properties: {
    Type: { signature: 's', get: () => model.type },
    ServiceUUIDs: { signature: 'as', get: () => model.service_uuids },
    ManufacturerData: { signature: 'a{qv}', get: () => model.manufacturer_data },
    SolicitUUIDs: { signature: 'as', get: () => model.solicit_uuids },
    ServiceData: { signature: 'a{sv}', get: () => model.service_data },
    Includes: { signature: 'as', get: () => model.includes },
  },
  methods: {
    Release: method('', '', () => {
      if (typeof model.release === 'function') model.release()
      return null
    }),
  },
  signals: {},
})
