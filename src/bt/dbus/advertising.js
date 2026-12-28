const method = (input, output, handler) => ({ in: input, out: output, handler })
const prop = (signature, get) => ({ signature, get })
export const le_advertising_manager_interface = ({ manager, register_advertisement, unregister_advertisement }) => ({ managed: true, properties: { ActiveInstances: prop('y', () => manager.active_instances()),
    SupportedInstances: prop('y', () => manager.supported_instances), SupportedIncludes: prop('as', () => manager.supported_includes),
    SupportedSecondaryChannels: prop('as', () => manager.supported_secondary_channels),
    SupportedCapabilities: prop('a{sv}', () => manager.supported_capabilities), }, methods: {
    RegisterAdvertisement: method('oa{sv}', '', (message) => { const [path, options] = message.body ?? []
      return register_advertisement(String(path ?? ''), options, message.sender ?? '') }), UnregisterAdvertisement: method('o', '', (message) => {
      const [path] = message.body ?? []
      return unregister_advertisement(String(path ?? ''), message.sender ?? '') }), }, signals: {}, })
export const advertisement_interface = (model) => ({ managed: true, properties: { Type: prop('s', () => model.type), ServiceUUIDs: prop('as', () => model.service_uuids), ManufacturerData: prop('a{qv}', () => model.manufacturer_data),
    SolicitUUIDs: prop('as', () => model.solicit_uuids), ServiceData: prop('a{sv}', () => model.service_data),
    Includes: prop('as', () => model.includes), }, methods: { Release: method('', '', () => { if (typeof model.release === 'function') model.release()
      return null }), }, signals: {}, })
