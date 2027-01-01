import { assert, test } from 'test:runner'
import { readFile } from 'rt:io'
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

await test('real loopback streams deliver concurrent bursts without loss', async () => {
  const count = 24
  let server = null
  const listener = await create_listener({
    host: '127.0.0.1',
    port: 0,
    on_connection: (connection) => {
      server = connection
    },
  })
  assert.ok(!(listener instanceof Error), listener?.message)
  const client = await connect_to({ host: '127.0.0.1', port: listener.port, timeout_ms: 1000 })
  assert.ok(!(client instanceof Error), client?.message)
  const deadline = Date.now() + 1000
  while (server === null && Date.now() < deadline) await sleep(1)
  assert.ok(server !== null)
  const server_seen = []
  const client_seen = []
  const all_seen = () => server_seen.length === count && client_seen.length === count
  let done = null
  const finished = new Promise((resolve) => {
    done = resolve
  })
  const check = () => {
    if (all_seen() && done !== null) done(true)
  }
  server.on_message((frame) => {
    server_seen.push(frame.sequence)
    check()
  })
  client.on_message((frame) => {
    client_seen.push(frame.sequence)
    check()
  })
  for (let sequence = 0; sequence < count; sequence++) {
    assert.equal(client.send({ type: 1, sequence, metadata: { from: 'client', sequence } }), null)
    assert.equal(server.send({ type: 2, sequence, metadata: { from: 'server', sequence } }), null)
  }
  const timed_out = new Promise((resolve) => setTimeout(() => resolve(false), 2000))
  assert.equal(await Promise.race([finished, timed_out]), true)
  assert.deepEqual(server_seen, Array.from({ length: count }, (_, index) => index))
  assert.deepEqual(client_seen, Array.from({ length: count }, (_, index) => index))
  await server.close({ drain: false })
  await client.close({ drain: false })
  await listener.close()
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

const abort_error = () => Object.assign(new Error('aborted'), { name: 'AbortError', code: 'ABORT_ERR' })
const deferred_socket = (fd, remote) => {
  const queue = []
  const waiters = []
  const sent = []
  let closed = false
  const settle = (waiter, value) => {
    queueMicrotask(() => waiter.resolve(value))
  }
  const flush = () => {
    while (waiters.length > 0 && queue.length > 0) settle(waiters.shift(), { data: queue.shift(), fds: [] })
  }
  return {
    fd,
    remote,
    needs_mux: false,
    sent,
    get closed() {
      return closed
    },
    sendmsg: async (bytes) => {
      const copy = new Uint8Array(bytes)
      sent.push(copy)
      return 1
    },
    recvmsg: (settings = {}) => {
      if (queue.length > 0) return Promise.resolve({ data: queue.shift(), fds: [] })
      if (closed) return Promise.resolve(null)
      if (settings.signal?.aborted) return Promise.reject(abort_error())
      return new Promise((resolve, reject) => {
        const waiter = { resolve }
        const on_abort = () => {
          const index = waiters.indexOf(waiter)
          if (index >= 0) waiters.splice(index, 1)
          reject(abort_error())
        }
        settings.signal?.addEventListener('abort', on_abort, { once: true })
        waiters.push(waiter)
      })
    },
    push: (chunk) => {
      queue.push(chunk)
      flush()
    },
    close: async () => {
      closed = true
      while (waiters.length > 0) settle(waiters.shift(), null)
    },
  }
}

await test('stream ops exchange fragmented frames and partial writes without polling', async () => {
  const server_socket = deferred_socket(40, '127.0.0.1:7444')
  const client_socket = deferred_socket(41, '127.0.0.1:7444')
  let accept_pending = true
  const listener = {
    fd: 39,
    host: '127.0.0.1',
    port: 7444,
    accept: async (settings = {}) => {
      if (!accept_pending) {
        if (settings.signal?.aborted) throw abort_error()
        await new Promise((resolve, reject) => {
          const on_abort = () => reject(abort_error())
          settings.signal?.addEventListener('abort', on_abort, { once: true })
        })
      }
      accept_pending = false
      return server_socket
    },
    close: async () => {},
  }
  let delivered = null
  const ops = {
    tcp_listen: async () => listener,
    tcp_connect: async () => client_socket,
    unix_listen: async () => new Error('unused'),
    unix_connect: async () => new Error('unused'),
  }
  const bound = await create_listener({
    ops,
    host: '127.0.0.1',
    port: 7444,
    on_connection: (connection) => {
      delivered = connection
    },
  })
  assert.ok(!(bound instanceof Error), bound?.message)
  assert.equal(bound.port, 7444)
  const client = await connect_to({ ops, host: '127.0.0.1', port: 7444 })
  assert.ok(!(client instanceof Error), client?.message)
  const deadline = Date.now() + 500
  while (delivered === null && Date.now() < deadline) await sleep(1)
  assert.ok(delivered !== null)
  const received = once(delivered, 'message')
  const frame = { type: 1, sequence: 9, metadata: { a: 1 }, payload: Uint8Array.of(7) }
  const encoded = encode_frame(frame).bytes
  assert.equal(client.send(frame), null)
  const write_deadline = Date.now() + 500
  while (
    client_socket.sent.reduce((sum, part) => sum + part.length, 0) < encoded.length && Date.now() < write_deadline
  ) {
    await sleep(1)
  }
  const written = new Uint8Array(client_socket.sent.reduce((sum, part) => sum + part.length, 0))
  let offset = 0
  for (const part of client_socket.sent) {
    written.set(part, offset)
    offset += part.length
  }
  assert.deepEqual([...written.slice(0, encoded.length)], [...encoded])
  assert.equal(client.queued_bytes, 0)
  server_socket.push(encoded.slice(0, 5))
  server_socket.push(encoded.slice(5, 20))
  server_socket.push(encoded.slice(20))
  const message = await received
  assert.equal(message.sequence, 9)
  assert.deepEqual(message.metadata, { a: 1 })
  assert.deepEqual([...message.payload], [7])
  await client.close({ drain: false })
  await bound.close()
})

await test('mesh transport and control use rt:net streams with no FFI or polling sleeps', async () => {
  const sources = [
    ['src/backend/mesh-libc.js', await readFile(new URL('../src/backend/mesh-libc.js', import.meta.url).pathname, {
      encoding: 'utf8',
    })],
    ['src/mesh/transport.js', await readFile(new URL('../src/mesh/transport.js', import.meta.url).pathname, {
      encoding: 'utf8',
    })],
    ['src/mesh/control.js', await readFile(new URL('../src/mesh/control.js', import.meta.url).pathname, {
      encoding: 'utf8',
    })],
  ]
  for (const [name, text] of sources) {
    assert.ok(!text.includes("from 'rt:ffi'"), `${name} still imports rt:ffi`)
    assert.ok(!text.includes('dlopen'), `${name} still opens libc`)
    assert.ok(!text.includes('sleep_ms'), `${name} still has a sleep loop`)
    assert.ok(!text.includes('revents === 0'), `${name} still sleeps on revents`)
    assert.ok(!text.includes('shim'), `${name} still uses the shim`)
    assert.ok(!text.includes('poll('), `${name} still polls a socket`)
  }
  const mesh_libc = sources[0][1]
  assert.ok(mesh_libc.includes("from 'rt:net'"))
  assert.ok(mesh_libc.includes('tcp.listen'))
  assert.ok(mesh_libc.includes('tcp.connect'))
  assert.ok(!/\bnc\b/.test(mesh_libc), 'src/backend/mesh-libc.js still mentions nc')
  assert.ok(!mesh_libc.includes('busybox'), 'src/backend/mesh-libc.js still mentions busybox')
  assert.ok(!mesh_libc.includes('Command'), 'src/backend/mesh-libc.js still uses rt:process Command')
  assert.ok(!mesh_libc.includes("from 'rt:process'"), 'src/backend/mesh-libc.js still imports rt:process')
  assert.ok(!mesh_libc.includes('spawn'), 'src/backend/mesh-libc.js still spawns a subprocess')
  assert.ok(!mesh_libc.includes('which('), 'src/backend/mesh-libc.js still probes PATH')
  assert.ok(!/\b(sh|bash|env)\b/.test(mesh_libc), 'src/backend/mesh-libc.js still bridges through a shell')
  assert.ok(sources[1][1].includes('recvmsg'))
  assert.ok(sources[1][1].includes('sendmsg'))
  assert.ok(sources[2][1].includes('recvmsg'))
})
