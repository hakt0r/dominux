const the_error = (error) => error
const EMPTY_MAP = new Map()
const method = (input, output, handler) => ({ in: input, out: output, handler })
const prop = (signature, get) => ({ signature, get })
const call = (fn, fallback, args = []) => { if (typeof fn !== 'function') return new Error(`obex: ${fallback} is not implemented`)
  return Promise.resolve().then(() => fn(...args)).catch(the_error) }
export const obex_agent_manager_interface = ({ register_agent, unregister_agent }) => ({ managed: true, properties: {}, methods: { RegisterAgent: method('o', '', (message) =>
      call(register_agent, 'RegisterAgent', [String(message.body?.[0] ?? ''), message.sender ?? ''])), UnregisterAgent: method('o', '', (message) =>
      call(unregister_agent, 'UnregisterAgent', [String(message.body?.[0] ?? ''), message.sender ?? ''])), }, signals: {}, })
export const obex_client_interface = ({ create_session, remove_session }) => ({ managed: true, properties: {}, methods: { CreateSession: method('sa{sv}', 'o', (message) => { const [destination, args] = message.body ?? []
      return call(create_session, 'CreateSession', [String(destination ?? ''), args, message.sender ?? '']) }),
    RemoveSession: method('o', '', (message) => call(remove_session, 'RemoveSession', [String(message.body?.[0] ?? ''), message.sender ?? ''])), },
  signals: {}, })
export const obex_session_interface = (session) => { const file_method = (name, method_name, second = false) => method(second ? 'ssa{sv}' : 'sa{sv}', 'o', (message) => { const [first, other, options] = message.body ?? []
    return call(session[name], method_name, [String(first ?? ''), String(other ?? ''), options]) })
  return { managed: true, properties: { Source: prop('s', () => session.source), Destination: prop('s', () => session.destination), Target: prop('ay', () => session.target), Root: prop('s', () => session.root), }, methods: {
      Connect: method('', '', () => call(session.connect, 'Connect')), Disconnect: method('', '', () => call(session.disconnect, 'Disconnect')),
      GetCapabilities: method('', 'a{qv}', () => ({ signature: 'a{qv}', body: [EMPTY_MAP] })),
      SetFolder: method('s', '', (message) => call(session.set_folder, 'SetFolder', [String(message.body?.[0] ?? '')])),
      CreateFolder: method('s', '', (message) => call(session.create_folder, 'CreateFolder', [String(message.body?.[0] ?? '')])),
      Delete: method('sa{sv}', '', (message) => call(session.delete, 'Delete', [String(message.body?.[0] ?? ''), message.body?.[1]])),
      PutFile: file_method('put_file', 'PutFile', true), GetFile: file_method('get_file', 'GetFile', true),
      CopyFile: file_method('copy_file', 'CopyFile', true), }, signals: {}, } }
export const obex_transfer_interface = (transfer) => ({ managed: true, properties: { Status: prop('s', () => transfer.status), Session: prop('o', () => transfer.session), Name: prop('s', () => transfer.name), Filename: prop('s', () => transfer.filename),
    Size: prop('t', () => transfer.size), Transferred: prop('t', () => transfer.transferred), }, methods: {}, signals: {}, })
