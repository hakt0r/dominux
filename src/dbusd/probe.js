import { build_message, parse_message } from '../dbus/message.js'
import { create_framer } from './framing.js'
import { DRIVER_INTERFACE, DRIVER_NAME, DRIVER_PATH } from './errors.js'
import { create_link } from './loopback.js'
import { tick } from './loop.js'

const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()
const PROBE_UID = 0
const MAX_STEPS = 4

const hex_of = (text) => {
  let out = ''
  for (const byte of ENCODER.encode(text)) out += byte.toString(16).padStart(2, '0')
  return out
}

const concat_bytes = (parts) => {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

const frames_of = (bytes) => {
  const framer = create_framer()
  const result = framer.push(bytes)
  if (result.error instanceof Error) return result.error
  const messages = result.frames.map((frame) => parse_message(frame))
  const failed = messages.find((message) => message instanceof Error)
  return failed instanceof Error ? failed : messages
}

const call_message = (serial, member) =>
  build_message({
    type: 'method_call',
    serial,
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: DRIVER_INTERFACE,
    member,
  })

const reply_for = (messages, serial) =>
  messages.find((message) => message.type === 'method_return' && message.fields.replySerial === serial) ?? null

const probe_hello = async (server, link) => {
  link.client.send(call_message(1, 'Hello'))
  await tick(server)
  const messages = frames_of(link.client.take())
  if (messages instanceof Error) return messages
  const reply = reply_for(messages, 1)
  if (reply === null || typeof reply.body[0] !== 'string') return new Error('dbusd: Hello probe did not answer')
  return null
}

const probe_queries = async (server, link) => {
  link.client.send(concat_bytes([call_message(2, 'GetId'), call_message(3, 'ListNames')]))
  await tick(server)
  const messages = frames_of(link.client.take())
  if (messages instanceof Error) return messages
  const id_reply = reply_for(messages, 2)
  const list_reply = reply_for(messages, 3)
  if (id_reply === null || id_reply.body[0] !== server.guid) return new Error('dbusd: GetId probe did not answer')
  const names = list_reply?.body[0]
  if (!Array.isArray(names) || !names.includes(DRIVER_NAME)) return new Error('dbusd: ListNames probe did not answer')
  return null
}

const probe_auth = async (server, link) => {
  const line = `OK ${server.guid}\r\n`
  const auth = `\0AUTH EXTERNAL ${hex_of(String(PROBE_UID))}\r\nBEGIN\r\n`
  link.client.send(ENCODER.encode(auth))
  for (let step = 0; step < MAX_STEPS; step += 1) {
    await tick(server)
    const text = DECODER.decode(link.client.take())
    if (text === line) return null
    if (text !== '') return new Error(`dbusd: auth probe answered ${JSON.stringify(text)}`)
  }
  return new Error('dbusd: auth probe timed out')
}

export const probe_driver = async (server) => {
  const link = create_link({ peer: { pid: 0, uid: PROBE_UID, gid: 0 } })
  const conn = await server.admit_connection(link.server)
  if (conn instanceof Error) return conn
  const failure = await probe_auth(server, link)
  const result = failure instanceof Error ? failure : await probe_hello(server, link)
  const final = result instanceof Error ? result : await probe_queries(server, link)
  server.disconnect(conn, 'probe_done')
  await tick(server)
  return final
}
