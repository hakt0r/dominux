import { build_message, parse_message } from '../dbus/message.js'
import { create_framer } from './framing.js'
import { DRIVER_INTERFACE, DRIVER_NAME, DRIVER_PATH } from './errors.js'
import { create_link } from './loopback.js'
import { tick } from './loop.js'
import { concat_bytes } from './util.js'
const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()
const MAX_STEPS = 4
const DRIVER_FIELDS = Object.freeze({ destination: DRIVER_NAME, path: DRIVER_PATH, interface: DRIVER_INTERFACE })
const frames_of = (bytes) => {
  const result = create_framer().push(bytes)
  if (result.error instanceof Error) return result.error
  const messages = result.frames.map((frame) => parse_message(frame))
  return messages.find((message) => message instanceof Error) ?? messages
}
const call_message = (serial, member) => build_message({ type: 'method_call', serial, ...DRIVER_FIELDS, member })
const reply_for = (messages, serial) =>
  messages.find((message) => message.type === 'method_return' && message.fields.replySerial === serial) ?? null
const probe_auth = async (server, link) => {
  const line = `OK ${server.guid}\r\n`
  link.client.send(ENCODER.encode('\0AUTH EXTERNAL 30\r\nBEGIN\r\n'))
  for (let step = 0; step < MAX_STEPS; step += 1) {
    await tick(server)
    const text = DECODER.decode(link.client.take())
    if (text === line) return null
    if (text !== '') return new Error(`dbusd: auth probe answered ${JSON.stringify(text)}`)
  }
  return new Error('dbusd: auth probe timed out')
}
const probe_hello = async (server, link) => {
  link.client.send(call_message(1, 'Hello'))
  await tick(server)
  const messages = frames_of(link.client.take())
  if (messages instanceof Error) return messages
  const reply = reply_for(messages, 1)
  return reply === null || typeof reply.body[0] !== 'string' ? new Error('dbusd: Hello probe did not answer') : null
}
const probe_queries = async (server, link) => {
  link.client.send(concat_bytes([call_message(2, 'GetId'), call_message(3, 'ListNames')]))
  await tick(server)
  const messages = frames_of(link.client.take())
  if (messages instanceof Error) return messages
  const id_reply = reply_for(messages, 2)
  if (id_reply === null || id_reply.body[0] !== server.guid) return new Error('dbusd: GetId probe did not answer')
  const names = reply_for(messages, 3)?.body[0]
  return !Array.isArray(names) || !names.includes(DRIVER_NAME)
    ? new Error('dbusd: ListNames probe did not answer')
    : null
}
export const probe_driver = async (server) => {
  const link = create_link({ peer: { pid: 0, uid: 0, gid: 0 } })
  const conn = await server.admit_connection(link.server)
  if (conn instanceof Error) return conn
  const auth = await probe_auth(server, link)
  const hello = auth instanceof Error ? auth : await probe_hello(server, link)
  const final = hello instanceof Error ? hello : await probe_queries(server, link)
  server.disconnect(conn, 'probe_done')
  await tick(server)
  return final
}
