import { assert, test } from 'test:runner'
import { FD } from 'rt:os'
import { build_message } from '../src/dbus/message.js'
import { create_loopback_transport } from '../src/dbusd/loopback.js'
import { tick } from '../src/dbusd/loop.js'
import { create_server } from '../src/dbusd/server.js'
import { DRIVER_INTERFACE, DRIVER_NAME, DRIVER_PATH } from '../src/dbusd/errors.js'

const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()
const GUID = '0123456789abcdef0123456789abcdef'
const UID = 1000
const UID_HEX = '31303030'
const LISTENER_FD = 50

const make_transport = () => {
  const base = create_loopback_transport()
  let next_fd = 100
  const accept = base.accept.bind(base)
  base.fd = LISTENER_FD
  base.accept = () => {
    const endpoint = accept()
    if (endpoint !== null && endpoint !== undefined) endpoint.fd = next_fd++
    return endpoint
  }
  return base
}

const hello = () =>
  build_message({
    type: 'method_call',
    serial: 1,
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: DRIVER_INTERFACE,
    member: 'Hello',
  })

await test('a reply produced while draining a readable connection flushes on the same tick', async () => {
  const transport = make_transport()
  const server = create_server({ transport, guid: GUID })
  assert.ok(!(server instanceof Error), server?.message)
  const client = transport.connect({ peer: { pid: 42, uid: UID, gid: 1000 } })
  client.send(ENCODER.encode(`\0AUTH EXTERNAL ${UID_HEX}\r\nBEGIN\r\n`))
  await tick(server, new Map([[LISTENER_FD, FD.READABLE]]))
  const [conn] = server.poll_wait_entries().filter((entry) => entry.fd !== LISTENER_FD)
  assert.ok(conn !== undefined)
  await tick(server, new Map([[conn.fd, FD.READABLE]]))
  assert.equal(DECODER.decode(client.take()), `OK ${GUID}\r\n`)

  client.send(hello())
  await tick(server, new Map([[conn.fd, FD.READABLE]]))
  const reply = DECODER.decode(client.take())
  assert.ok(reply.length > 0, 'the Hello reply did not wait for a poll timeout')
  await server.close()
})
