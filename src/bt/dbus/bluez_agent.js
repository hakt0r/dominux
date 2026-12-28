const handler = (action) => (message) => {
  const result = action(message.sender ?? '', ...(message.body ?? []))
  return result instanceof Error ? result : null
}
export const agent_manager_interface = (bridge) => ({
  managed: false,
  properties: {},
  methods: {
    RegisterAgent: {
      in: 'os',
      out: '',
      handler: handler((sender, path, capability) => bridge.register(sender, String(path), String(capability))),
    },
    UnregisterAgent: { in: 'o', out: '', handler: handler((sender, path) => bridge.unregister(sender, String(path))) },
    RequestDefaultAgent: {
      in: 'o',
      out: '',
      handler: handler((sender, path) => bridge.request_default(sender, String(path))),
    },
  },
  signals: {},
})
