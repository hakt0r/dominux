import { assert, test } from 'test:runner'
import { build_message, parse_message } from '../src/dbus/message.js'
import { create_framer } from '../src/dbusd/framing.js'
import { run_loop } from '../src/dbusd/loop.js'
import { create_loopback_transport } from '../src/dbusd/loopback.js'
import { create_server } from '../src/dbusd/server.js'
import { DRIVER_INTERFACE, DRIVER_NAME, DRIVER_PATH, ERROR_NAMES } from '../src/dbusd/errors.js'

const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()
const GUID = '0123456789abcdef0123456789abcdef'
const UID_HEX = '31303030'
const SERVICE = 'org.example.Deferred'

const take_messages = (client, framer) => {
  const bytes = client.take()
  if (bytes.length === 0) return []
  const result = framer.push(bytes)
  assert.equal(result.error, null, result.error?.message)
  return result.frames.map((frame) => parse_message(frame))
}

const connect_hello = async (server, client) => {
  client.send(ENCODER.encode(`\0AUTH EXTERNAL ${UID_HEX}\r\nBEGIN\r\n`))
  await server.tick()
  assert.equal(DECODER.decode(client.take()), `OK ${GUID}\r\n`)
  client.send(build_message({
    type: 'method_call',
    serial: 1,
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: DRIVER_INTERFACE,
    member: 'Hello',
  }))
  await server.tick()
  const framer = create_framer()
  const messages = take_messages(client, framer)
  assert.equal(messages[0].type, 'method_return')
  return { framer, serial: 1 }
}

await test('an async activation failure wakes a parked loop and flushes the error reply', async () => {
  const transport = create_loopback_transport()
  const activation = Promise.withResolvers()
  const activator = {
    names: () => [SERVICE],
    has: (name) => name === SERVICE,
    start: () => activation.promise,
  }
  const server = create_server({ transport, guid: GUID, activator })
  assert.ok(!(server instanceof Error), server?.message)
  const client = transport.connect({ peer: { pid: 42, uid: 1000, gid: 1000 } })
  const { framer, serial } = await connect_hello(server, client)

  client.send(build_message({
    type: 'method_call',
    serial: serial + 1,
    destination: SERVICE,
    path: '/',
    interface: 'org.freedesktop.DBus.Peer',
    member: 'Ping',
  }))
  const parked = Promise.withResolvers()
  const resumed = Promise.withResolvers()
  const original = transport.wait_activity
  let waits = 0
  transport.wait_activity = (timeout, signal) => {
    waits += 1
    if (waits === 1) parked.resolve()
    if (waits === 2) resumed.resolve()
    return original(timeout, signal)
  }
  const stop = new AbortController()
  const running = run_loop(server, { signal: stop.signal })
  await parked.promise
  activation.resolve(Object.assign(new Error('service exited before acquiring its name'), {
    dbusName: ERROR_NAMES.SpawnChildExited,
  }))
  const woke = await Promise.race([
    resumed.promise.then(() => true),
    new Promise((resolve) => setTimeout(() => resolve(false), 250)),
  ])
  stop.abort()
  await running
  assert.equal(woke, true, 'the loop stayed parked instead of waking for the queued reply')
  const reply = take_messages(client, framer).find((message) => message.fields.replySerial === serial + 1)
  assert.ok(reply !== undefined, 'no error reply was flushed')
  assert.equal(reply.type, 'error')
  assert.equal(reply.fields.errorName, ERROR_NAMES.SpawnChildExited)
})
