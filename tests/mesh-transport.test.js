import { assert, test } from 'test:runner'
import { connect_to, create_listener, create_memory_pair } from '../src/mesh/transport.js'
import { encode_frame, HEADER_BYTES, MAGIC, MAX_METADATA_BYTES } from '../src/mesh/wire.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const once = (connection, kind, timeout_ms = 1000) =>
  new Promise((resolve, reject) => {
    let off = null
    const timer = setTimeout(() => {
      if (off !== null) off()
      reject(new Error(`timed out waiting for ${kind}`))
    }, timeout_ms)
    const handler = (value) => {
      clearTimeout(timer)
      if (off !== null) off()
      resolve(value)
    }
    off = kind === 'message'
      ? connection.on_message(handler)
      : kind === 'close'
      ? connection.on_close(handler)
      : connection.on_error(handler)
  })

const malformed_ops = (chunks) => {
  const calls = { closed: 0, sends: [] }
  let index = 0
  return {
    calls,
    ops: {
      connect_tcp: async () => 21,
      accept: async () => null,
      listen_tcp: async () => ({ ok: true, fd: 20, host: '127.0.0.1', port: 1234 }),
      recv: async () => {
        if (index === 0) {
          await sleep(5)
          index += 1
          return chunks[0]
        }
        return null
      },
      send: async (fd, bytes) => {
        calls.sends.push(bytes.length)
        return bytes.length
      },
      wait: async () => {
        await sleep(1)
        return 0
      },
      close: async () => {
        calls.closed += 1
      },
      set_nodelay: async () => null,
      peer_addr: async () => '127.0.0.1:1',
    },
  }
}

await test('memory pair delivers encoded frames both ways and closes both ends', async () => {
  const pair = create_memory_pair()
  const seen_a = []
  const seen_b = []
  pair.a.on_message((frame) => seen_a.push(frame))
  pair.b.on_message((frame) => seen_b.push(frame))
  assert.equal(pair.a.send({ type: 1, sequence: 4, metadata: { id: 'a' }, payload: Uint8Array.of(1, 2) }), null)
  assert.equal(pair.b.send({ type: 2, metadata: { id: 'b' } }), null)
  await pair.flush()
  assert.equal(seen_b.length, 1)
  assert.equal(seen_b[0].type, 1)
  assert.equal(seen_b[0].sequence, 4)
  assert.deepEqual(seen_b[0].metadata, { id: 'a' })
  assert.deepEqual([...seen_b[0].payload], [1, 2])
  assert.equal(seen_a.length, 1)
  assert.deepEqual(seen_a[0].metadata, { id: 'b' })
  assert.ok(pair.a.send({ type: 1, metadata: 'not-an-object' }) instanceof Error)
  const closed = []
  pair.a.on_close((info) => closed.push(['a', info.reason]))
  pair.b.on_close((info) => closed.push(['b', info.reason]))
  await pair.close()
  assert.equal(closed.length, 2)
  assert.ok(pair.a.send({ type: 1, metadata: {} }) instanceof Error)
})

await test('real loopback TCP listener and connector exchange DMSH frames', async () => {
  let resolve_accepted = null
  const accepted = new Promise((resolve) => {
    resolve_accepted = resolve
  })
  const listener = await create_listener({
    host: '127.0.0.1',
    port: 0,
    wait_ms: 1,
    on_connection: (connection) => resolve_accepted(connection),
  })
  assert.ok(!(listener instanceof Error), listener?.message)
  assert.ok(listener.port > 0)
  assert.equal(listener.address, `127.0.0.1:${listener.port}`)

  const client = await connect_to({ host: '127.0.0.1', port: listener.port, wait_ms: 1, timeout_ms: 1000 })
  assert.ok(!(client instanceof Error), client?.message)
  const server = await accepted

  const from_client = once(server, 'message')
  const from_server = once(client, 'message')
  assert.equal(client.send({ type: 1, sequence: 9, metadata: { hello: 'server' }, payload: Uint8Array.of(7) }), null)
  assert.equal(server.send({ type: 2, sequence: 10, metadata: { hello: 'client' } }), null)
  const received_server = await from_client
  const received_client = await from_server
  assert.deepEqual(received_server.metadata, { hello: 'server' })
  assert.deepEqual([...received_server.payload], [7])
  assert.equal(received_server.sequence, 9)
  assert.deepEqual(received_client.metadata, { hello: 'client' })
  assert.equal(received_client.sequence, 10)

  const client_closed = once(client, 'close')
  await server.close({ drain: false })
  const close_info = await client_closed
  assert.equal(close_info.reason, 'eof')
  await client.close({ drain: false })
  await listener.close()
  assert.equal(listener.closed, true)
})

await test('host-bound listen accepts IPv4, wildcard and IPv6 hosts and rejects invalid ones', async () => {
  const calls = []
  const ops = {
    listen_tcp: async (options) => {
      calls.push(options)
      return { ok: true, fd: 1, port: options.port, host: options.host }
    },
    accept: async () => null,
    wait: async () => {
      await sleep(2)
      return 0
    },
    recv: async () => null,
    send: async () => 0,
    close: async () => {},
    peer_addr: async () => '',
  }
  const listener = await create_listener({ ops, host: '100.64.0.1', port: 7444 })
  assert.ok(!(listener instanceof Error), listener?.message)
  assert.equal(listener.host, '100.64.0.1')
  assert.equal(listener.address, '100.64.0.1:7444')
  assert.equal(calls[0].host, '100.64.0.1')
  await listener.close()
  const wildcard = await create_listener({ ops, host: '0.0.0.0', port: 7444 })
  assert.ok(!(wildcard instanceof Error), wildcard?.message)
  assert.equal(wildcard.address, '0.0.0.0:7444')
  await wildcard.close()
  const ipv6 = await create_listener({ ops, host: '::1', port: 7445 })
  assert.ok(!(ipv6 instanceof Error), ipv6?.message)
  assert.equal(ipv6.address, '[::1]:7445')
  await ipv6.close()
  const invalid = await create_listener({ ops, host: 'bad host', port: 7444 })
  assert.ok(invalid instanceof Error)
  assert.ok(invalid.message.includes('invalid bind host'))
})

await test('malformed and oversized frames are rejected and close the connection', async () => {
  const good = encode_frame({ type: 1, metadata: { a: 1 } }).bytes
  const bad_magic = good.slice()
  bad_magic[0] = 0x00
  const malformed = malformed_ops([bad_magic])
  const first = await connect_to({ ops: malformed.ops, host: '127.0.0.1', port: 7444, wait_ms: 1 })
  assert.ok(!(first instanceof Error))
  const first_error = await once(first, 'error')
  assert.ok(first_error.message.includes('malformed'))
  await once(first, 'close')

  const oversized = new Uint8Array(HEADER_BYTES)
  oversized.set(MAGIC, 0)
  const view = new DataView(oversized.buffer)
  view.setUint16(4, 1, true)
  view.setUint8(6, 1)
  view.setUint32(12, MAX_METADATA_BYTES + 1, true)
  const huge = malformed_ops([oversized])
  const second = await connect_to({ ops: huge.ops, host: '127.0.0.1', port: 7444, wait_ms: 1 })
  const second_error = await once(second, 'error')
  assert.ok(second_error.message.includes('metadata length exceeds'))
  await once(second, 'close')
})

await test('outbound queue backpressure and partial writes are bounded', async () => {
  const calls = { sends: [], closed: 0 }
  let blocked = true
  const ops = {
    connect_tcp: async () => 31,
    accept: async () => null,
    listen_tcp: async () => ({ ok: true, fd: 30, port: 1, host: '127.0.0.1' }),
    recv: async () => null,
    send: async (fd, bytes) => {
      calls.sends.push(bytes.length)
      if (blocked) return null
      return 1
    },
    wait: async () => {
      await sleep(1)
      return 0
    },
    close: async () => {
      calls.closed += 1
    },
    set_nodelay: async () => null,
    peer_addr: async () => '127.0.0.1:2',
  }
  const frame = { type: 1, metadata: { a: 1 } }
  const size = encode_frame(frame).bytes.length
  const connection = await connect_to({ ops, host: '127.0.0.1', port: 7444, wait_ms: 1, max_queue_bytes: size * 2 - 1 })
  assert.equal(connection.send(frame), null)
  const rejected = connection.send(frame)
  assert.ok(rejected instanceof Error)
  assert.ok(rejected.message.includes('exceeds'))
  blocked = false
  await sleep(20)
  assert.ok(calls.sends.length >= 2)
  assert.equal(connection.queued_bytes, 0)
  await connection.close({ drain: false })
  assert.ok(calls.closed >= 1)
})

await test('connect timeout is enforced with an error value', async () => {
  const ops = { connect_tcp: () => new Promise(() => {}) }
  const started = Date.now()
  const result = await connect_to({ ops, host: '127.0.0.1', port: 7444, timeout_ms: 30 })
  assert.ok(result instanceof Error)
  assert.ok(result.message.includes('timed out'))
  assert.ok(Date.now() - started < 500)
})
