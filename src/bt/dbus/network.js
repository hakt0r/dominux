const method = (input, output, handler) => ({ in: input, out: output, handler })

export const network_interface = (model) => ({
  managed: true,
  properties: {
    Connected: { signature: 'b', get: () => model.connected() },
    Interface: { signature: 's', get: () => model.interface_name() },
    UUID: { signature: 's', get: () => model.uuid() },
  },
  methods: {
    Connect: method('s', 'o', (message) => model.connect(String(message.body?.[0] ?? ''))),
    Disconnect: method('', '', () => model.disconnect()),
  },
  signals: {},
})

export const network_server_interface = ({ register, unregister }) => ({
  managed: true,
  properties: {},
  methods: {
    Register: method('ss', '', (message) => {
      const [uuid, bridge] = message.body ?? []
      return register(String(uuid ?? ''), String(bridge ?? ''))
    }),
    Unregister: method('s', '', (message) => unregister(String(message.body?.[0] ?? ''))),
  },
  signals: {},
})
