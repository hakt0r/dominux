const method = (input, output, handler) => ({ in: input, out: output, handler })
const prop = (signature, get) => ({ signature, get })
export const network_interface = (model) => ({ managed: true, properties: { Connected: prop('b', () => model.connected()), Interface: prop('s', () => model.interface_name()), UUID: prop('s', () => model.uuid()), }, methods: {
    Connect: method('s', 'o', (message) => model.connect(String(message.body?.[0] ?? ''))), Disconnect: method('', '', () => model.disconnect()), },
  signals: {}, })
export const network_server_interface = ({ register, unregister }) => ({ managed: true, properties: {}, methods: { Register: method('ss', '', (message) => { const [uuid, bridge] = message.body ?? []
      return register(String(uuid ?? ''), String(bridge ?? '')) }),
    Unregister: method('s', '', (message) => unregister(String(message.body?.[0] ?? ''))), }, signals: {}, })
