import { assert, test } from 'test:runner'
import { build_message, parse_message } from '../src/dbus/message.js'
import { create_activator } from '../src/dbusd/activator.js'
import { create_framer } from '../src/dbusd/framing.js'
import { create_loopback_transport } from '../src/dbusd/loopback.js'
import { create_server } from '../src/dbusd/server.js'
import {
  create_service_registry,
  default_service_dirs,
  load_service_files,
  parse_service_file,
  tokenize_exec,
} from '../src/dbusd/services.js'
import { DRIVER_INTERFACE, DRIVER_NAME, DRIVER_PATH, ERROR_NAMES } from '../src/dbusd/errors.js'

export const ENCODER = new TextEncoder()
export const DECODER = new TextDecoder()
export const GUID = '0123456789abcdef0123456789abcdef'
export const UID = 1000
export const UID_HEX = '31303030'
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export const bytes_of = (text) => ENCODER.encode(text)

export const SERVICE = (name, exec, extra = '') => `[D-BUS Service]\nName=${name}\nExec=${exec}\n${extra}`

export const deferred = () => {
  const { promise, resolve, reject } = Promise.withResolvers()
  return { promise, resolve, reject }
}

export const entry_for = (overrides = {}) => ({
  name: 'org.example.Auto',
  argv: ['/bin/auto', '--serve'],
  exec: '/bin/auto --serve',
  user: null,
  systemdService: null,
  assumedAppArmorLabel: null,
  dominuxService: null,
  path: '/services/auto.service',
  ...overrides,
})

export const registry_of = (entries) => {
  const services = new Map(entries.map((entry) => [entry.name, entry]))
  return {
    names: () => [...services.keys()].sort(),
    get: (name) => services.get(name) ?? null,
    has: (name) => services.has(name),
    reload: async () => null,
  }
}

export const fake_child = () => ({
  pid: 123,
  status: new Promise(() => {}),
  kill: () => {},
})

export const make_client = (transport) => {
  const raw = transport.connect({ peer: { pid: 42, uid: UID, gid: 1000 } })
  return { raw, framer: create_framer(), serial: 0 }
}

export const next_serial = (client) => {
  client.serial += 1
  return client.serial
}

export const take_messages = (client) => {
  const bytes = client.raw.take()
  if (bytes.length === 0) return []
  const result = client.framer.push(bytes)
  assert.equal(result.error, null, result.error?.message)
  return result.frames.map((frame) => parse_message(frame))
}

export const send_call = async (server, client, fields) => {
  const serial = fields.serial ?? next_serial(client)
  client.raw.send(build_message({ type: 'method_call', serial, ...fields }))
  await server.tick()
  const messages = take_messages(client)
  return {
    serial,
    messages,
    reply: messages.find((item) => item.type === 'method_return' && item.fields.replySerial === serial) ?? null,
    error: messages.find((item) => item.type === 'error' && item.fields.replySerial === serial) ?? null,
  }
}

export const driver_call = (server, client, member, signature = '', body = []) =>
  send_call(server, client, {
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: DRIVER_INTERFACE,
    member,
    signature,
    body,
  })

export const connect_hello = async (server, transport) => {
  const client = make_client(transport)
  client.raw.send(bytes_of(`\0AUTH EXTERNAL ${UID_HEX}\r\nBEGIN\r\n`))
  await server.tick()
  assert.equal(DECODER.decode(client.raw.take()), `OK ${GUID}\r\n`)
  const hello = await driver_call(server, client, 'Hello')
  assert.ok(hello.reply !== null, hello.error?.body?.[0])
  client.serial = 1
  return { client, unique: hello.reply.body[0] }
}

export const fake_activator = (name, start_impl) => {
  const names = new Set([name])
  const starts = []
  return {
    starts,
    api: {
      names: () => [...names].sort(),
      has: (target) => names.has(target),
      get: (target) => (names.has(target) ? entry_for({ name: target }) : null),
      start: (target) => {
        starts.push(target)
        return start_impl(target)
      },
      reload: async () => null,
    },
  }
}
