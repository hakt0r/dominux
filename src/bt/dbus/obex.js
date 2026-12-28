const the_error = (error) => error
const EMPTY_MAP = new Map()

const method = (input, output, handler) => ({ in: input, out: output, handler })

const call = (fn, fallback, args = []) => {
  if (typeof fn !== 'function') return new Error(`obex: ${fallback} is not implemented`)
  return Promise.resolve().then(() => fn(...args)).catch(the_error)
}

export const obex_agent_manager_interface = ({ register_agent, unregister_agent }) => ({
  managed: true,
  properties: {},
  methods: {
    RegisterAgent: method('o', '', (message) =>
      call(register_agent, 'RegisterAgent', [String(message.body?.[0] ?? ''), message.sender ?? ''])),
    UnregisterAgent: method('o', '', (message) =>
      call(unregister_agent, 'UnregisterAgent', [String(message.body?.[0] ?? ''), message.sender ?? ''])),
  },
  signals: {},
})

export const obex_client_interface = ({ create_session, remove_session }) => ({
  managed: true,
  properties: {},
  methods: {
    CreateSession: method('sa{sv}', 'o', (message) => {
      const [destination, args] = message.body ?? []
      return call(create_session, 'CreateSession', [String(destination ?? ''), args, message.sender ?? ''])
    }),
    RemoveSession: method('o', '', (message) =>
      call(remove_session, 'RemoveSession', [String(message.body?.[0] ?? ''), message.sender ?? ''])),
  },
  signals: {},
})

export const obex_session_interface = (session) => ({
  managed: true,
  properties: {
    Source: { signature: 's', get: () => session.source },
    Destination: { signature: 's', get: () => session.destination },
    Target: { signature: 'ay', get: () => session.target },
    Root: { signature: 's', get: () => session.root },
  },
  methods: {
    Connect: method('', '', () => call(session.connect, 'Connect')),
    Disconnect: method('', '', () => call(session.disconnect, 'Disconnect')),
    GetCapabilities: method('', 'a{qv}', () => ({ signature: 'a{qv}', body: [EMPTY_MAP] })),
    SetFolder: method('s', '', (message) =>
      call(session.set_folder, 'SetFolder', [String(message.body?.[0] ?? '')])),
    CreateFolder: method('s', '', (message) =>
      call(session.create_folder, 'CreateFolder', [String(message.body?.[0] ?? '')])),
    Delete: method('sa{sv}', '', (message) =>
      call(session.delete, 'Delete', [String(message.body?.[0] ?? ''), message.body?.[1]])),
    PutFile: method('ssa{sv}', 'o', (message) => {
      const [name, source, options] = message.body ?? []
      return call(session.put_file, 'PutFile', [String(name ?? ''), String(source ?? ''), options])
    }),
    GetFile: method('ssa{sv}', 'o', (message) => {
      const [name, target, options] = message.body ?? []
      return call(session.get_file, 'GetFile', [String(name ?? ''), String(target ?? ''), options])
    }),
    CopyFile: method('ssa{sv}', 'o', (message) => {
      const [source, target, options] = message.body ?? []
      return call(session.copy_file, 'CopyFile', [String(source ?? ''), String(target ?? ''), options])
    }),
  },
  signals: {},
})

export const obex_transfer_interface = (transfer) => ({
  managed: true,
  properties: {
    Status: { signature: 's', get: () => transfer.status },
    Session: { signature: 'o', get: () => transfer.session },
    Name: { signature: 's', get: () => transfer.name },
    Filename: { signature: 's', get: () => transfer.filename },
    Size: { signature: 't', get: () => transfer.size },
    Transferred: { signature: 't', get: () => transfer.transferred },
  },
  methods: {},
  signals: {},
})
