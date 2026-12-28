import { invoke_method as call, method, prop } from './definition.js'
const EMPTY_MAP = new Map()
const missing = (fallback) => new Error(`obex: ${fallback} is not implemented`)
export const obex_agent_manager_interface = ({ register_agent, unregister_agent }) => ({
  managed: true,
  properties: {},
  methods: {
    RegisterAgent: method(
      'o',
      '',
      (message) =>
        call(register_agent, () => missing('RegisterAgent'), [String(message.body?.[0] ?? ''), message.sender ?? '']),
    ),
    UnregisterAgent: method(
      'o',
      '',
      (message) =>
        call(unregister_agent, () => missing('UnregisterAgent'), [
          String(message.body?.[0] ?? ''),
          message.sender ?? '',
        ]),
    ),
  },
  signals: {},
})
export const obex_client_interface = ({ create_session, remove_session }) => ({
  managed: true,
  properties: {},
  methods: {
    CreateSession: method('sa{sv}', 'o', (message) => {
      const [destination, args] = message.body ?? []
      return call(create_session, () => missing('CreateSession'), [
        String(destination ?? ''),
        args,
        message.sender ?? '',
      ])
    }),
    RemoveSession: method(
      'o',
      '',
      (message) =>
        call(remove_session, () => missing('RemoveSession'), [
          String(message.body?.[0] ?? ''),
          message.sender ?? '',
        ]),
    ),
  },
  signals: {},
})
export const obex_session_interface = (session) => {
  const file_method = (name, method_name, second = false) =>
    method(second ? 'ssa{sv}' : 'sa{sv}', 'o', (message) => {
      const [first, other, options] = message.body ?? []
      return call(session[name], () => missing(method_name), [String(first ?? ''), String(other ?? ''), options])
    })
  return {
    managed: true,
    properties: {
      Source: prop('s', () => session.source),
      Destination: prop('s', () => session.destination),
      Target: prop('ay', () => session.target),
      Root: prop('s', () => session.root),
    },
    methods: {
      Connect: method('', '', () => call(session.connect, () => missing('Connect'))),
      Disconnect: method('', '', () => call(session.disconnect, () => missing('Disconnect'))),
      GetCapabilities: method('', 'a{qv}', () => ({ signature: 'a{qv}', body: [EMPTY_MAP] })),
      SetFolder: method(
        's',
        '',
        (message) => call(session.set_folder, () => missing('SetFolder'), [String(message.body?.[0] ?? '')]),
      ),
      CreateFolder: method(
        's',
        '',
        (message) => call(session.create_folder, () => missing('CreateFolder'), [String(message.body?.[0] ?? '')]),
      ),
      Delete: method(
        'sa{sv}',
        '',
        (message) =>
          call(session.delete, () => missing('Delete'), [String(message.body?.[0] ?? ''), message.body?.[1]]),
      ),
      PutFile: file_method('put_file', 'PutFile', true),
      GetFile: file_method('get_file', 'GetFile', true),
      CopyFile: file_method('copy_file', 'CopyFile', true),
    },
    signals: {},
  }
}
export const obex_transfer_interface = (transfer) => ({
  managed: true,
  properties: {
    Status: prop('s', () => transfer.status),
    Session: prop('o', () => transfer.session),
    Name: prop('s', () => transfer.name),
    Filename: prop('s', () => transfer.filename),
    Size: prop('t', () => transfer.size),
    Transferred: prop('t', () => transfer.transferred),
  },
  methods: {},
  signals: {},
})
