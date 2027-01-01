// net-readiness — a nonblocking recv that finds nothing must leave the raw
// descriptor readable for rt:os.waitAny, on Unix streams and datagrams alike.

import { assert, test } from 'test:runner'
import { unix } from 'rt:net'
import { FD, waitAny } from 'rt:os'
import { remove } from 'rt:io'

const temp_path = (label) =>
  `/tmp/dominux-${label}-${Date.now()}-${Math.floor(Math.random() * 1000)}.sock`
const next_byte = (event) => (event.data instanceof Uint8Array ? event.data : new Uint8Array(event.data))
const keep = (event) => (typeof event.data?.retain === 'function' ? event.data.retain() : next_byte(event))

await test('an empty stream recvmsg leaves later data visible to waitAny', async () => {
  const path = temp_path('stream-ready')
  const listener = await unix.listen({ path }, { backlog: 4 })
  const client = await unix.connect({ path })
  const server = await listener.accept({ timeout: 1000 })
  try {
    assert.equal(await server.recvmsg({ timeout: 0 }), null)
    await client.sendmsg(new TextEncoder().encode('hello'), [], { timeout: 1000 })
    const ready = await waitAny([{ fd: server.fd, events: FD.READABLE }], { timeout: 100 })
    assert.ok(Array.isArray(ready) && ready.length > 0, 'waitAny saw the stream data')
    const message = await server.recvmsg({ timeout: 0 })
    assert.ok(message !== null && message !== undefined, 'recvmsg returned the data')
    assert.equal(new TextDecoder().decode(keep(message)), 'hello')
  } finally {
    await server.close().catch(() => null)
    await client.close().catch(() => null)
    await listener.close().catch(() => null)
    await remove(path).catch(() => null)
  }
})

await test('an empty datagram recv leaves later datagrams visible to waitAny', async () => {
  const path = temp_path('dgram-ready')
  const receiver = await unix.dgram.bind({ path }, { mode: 0o600 })
  const sender = await unix.dgram.bind({ abstract: `${path}-sender` }, { mode: 0o600 })
  try {
    assert.equal(await receiver.recv({ timeout: 0 }), null)
    await sender.send(new TextEncoder().encode('notify'), { path }, { timeout: 1000 })
    const ready = await waitAny([{ fd: receiver.fd, events: FD.READABLE }], { timeout: 100 })
    assert.ok(Array.isArray(ready) && ready.length > 0, 'waitAny saw the datagram')
    const message = await receiver.recv({ timeout: 0 })
    assert.ok(message !== null && message !== undefined, 'recv returned the datagram')
    assert.equal(new TextDecoder().decode(keep(message)), 'notify')
  } finally {
    await receiver.close().catch(() => null)
    await sender.close().catch(() => null)
    await remove(path).catch(() => null)
  }
})
