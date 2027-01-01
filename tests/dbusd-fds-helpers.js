import { assert, test } from 'test:runner'
import { mkdir, remove } from 'rt:io'
import { build_message, parse_message } from '../src/dbus/message.js'
import { authenticate } from '../src/dbus/auth.js'
import { open_socket } from '../src/dbus/socket.js'
import { create_framer } from '../src/dbusd/framing.js'
import { run_dbus } from '../src/subsystems/dbus/index.js'
import { load_shim } from '../src/backend/shim.js'
import { create_loopback_transport } from '../src/dbusd/loopback.js'
import { create_server } from '../src/dbusd/server.js'
import { DRIVER_INTERFACE, DRIVER_NAME, DRIVER_PATH } from '../src/dbusd/errors.js'

export const ENCODER = new TextEncoder()
export const DECODER = new TextDecoder()
export const GUID = '0123456789abcdef0123456789abcdef'
export const UID = 1000
export const UID_HEX = '31303030'

export const bytes_of = (text) => ENCODER.encode(text)

export const concat = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

export const make_bus = (options = {}) => {
  const transport = create_loopback_transport()
  const server = create_server({ transport, guid: GUID, ...options })
  assert.ok(!(server instanceof Error), server?.message)
  return { transport, server }
}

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

export const fd_message = (destination, serial, options = {}) =>
  build_message({
    type: 'method_call',
    serial,
    destination,
    path: '/fds',
    interface: 'org.example.Fds',
    member: 'Pass',
    signature: options.signature ?? 'h',
    body: options.body ?? [0],
    unixFds: options.unixFds ?? 1,
  })

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export const connect_raw = async (path) => {
  const link = await open_socket(`unix:path=${path}`, { fds: true })
  assert.ok(!(link instanceof Error), link?.message)
  const authenticated = await authenticate(link, { unix_fd: true, timeout: 2000 })
  assert.ok(!(authenticated instanceof Error), authenticated?.message)
  assert.equal(authenticated.unix_fd, true)
  return { link, framer: create_framer(), messages: [], unique: null }
}

export const read_raw = async (state, predicate, timeout = 2000) => {
  const deadline = Date.now() + timeout
  for (;;) {
    const index = state.messages.findIndex(predicate)
    if (index >= 0) return state.messages.splice(index, 1)[0]
    const bytes = state.link.take()
    if (bytes.length > 0) {
      const pushed = state.framer.push(bytes)
      assert.equal(pushed.error, null, pushed.error?.message)
      for (const frame of pushed.frames) {
        const message = parse_message(frame)
        assert.ok(!(message instanceof Error), message?.message)
        state.messages.push(message)
      }
      continue
    }
    const left = deadline - Date.now()
    if (left <= 0) return null
    await state.link.wait_readable(Math.max(1, Math.ceil(left)))
  }
}

export const raw_hello = async (state) => {
  const sent = await state.link.send(build_message({
    type: 'method_call',
    serial: 1,
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: DRIVER_INTERFACE,
    member: 'Hello',
  }))
  assert.ok(!(sent instanceof Error), sent?.message)
  const reply = await read_raw(state, (message) => message.type === 'method_return' && message.fields.replySerial === 1)
  assert.ok(reply !== null)
  state.unique = reply.body[0]
}
