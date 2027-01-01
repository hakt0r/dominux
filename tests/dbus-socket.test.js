import { assert, test } from 'test:runner'
import { readFile, remove } from 'rt:io'
import { Response, serve, unix } from 'rt:net'
import { FD, waitAny } from 'rt:os'
import { connect } from '../src/dbus/bus.js'
import { build_message, parse_message } from '../src/dbus/message.js'
import { open_socket } from '../src/dbus/socket.js'

const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()
const GUID = '0123456789abcdef0123456789abcdef'
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const timeout_error = () => Object.assign(new Error('recv timed out'), { name: 'TimeoutError', code: 'ETIMEDOUT' })
const abort_error = () => Object.assign(new Error('recv aborted'), { name: 'AbortError', code: 'ABORT_ERR' })

const create_pair = (handlers = {}) => {
  const recv_queue = []
  let waiting = null
  let closed = false
  const send_calls = []
  const recv_calls = []
  const closed_fds = []
  const deliver_to = (entry, item) => {
    if (item === null) entry.resolve(null)
    else entry.resolve({ data: Uint8Array.from(item.data), fds: [...(item.fds ?? [])] })
  }
  const sock = {
    get closed() {
      return closed
    },
    async sendmsg(bytes, fds, settings) {
      send_calls.push({ bytes: Uint8Array.from(bytes), fds: [...fds], settings })
      if (typeof handlers.sendmsg === 'function') return handlers.sendmsg(bytes, fds, settings)
      return bytes.length
    },
    recvmsg(settings = {}) {
      recv_calls.push(settings)
      return new Promise((resolve, reject) => {
        if (closed) {
          resolve(null)
          return
        }
        if (recv_queue.length > 0) {
          deliver_to({ resolve }, recv_queue.shift())
          return
        }
        const signal = settings.signal ?? null
        if (signal?.aborted) {
          reject(abort_error())
          return
        }
        let timer = null
        const cleanup = () => {
          if (timer !== null) clearTimeout(timer)
          signal?.removeEventListener('abort', on_abort)
          if (waiting === entry) waiting = null
        }
        const entry = {
          resolve: (item) => {
            cleanup()
            deliver_to({ resolve }, item)
          },
          reject: (error) => {
            cleanup()
            reject(error)
          },
        }
        const on_abort = () => entry.reject(abort_error())
        signal?.addEventListener('abort', on_abort, { once: true })
        if (settings.timeout !== undefined && settings.timeout !== null) {
          timer = setTimeout(() => entry.reject(timeout_error()), Math.max(0, Number(settings.timeout)))
        }
        waiting = entry
      })
    },
    closeFd(fd) {
      closed_fds.push(fd)
    },
    async close() {
      closed = true
      if (waiting !== null) waiting.resolve(null)
    },
  }
  const push = (data, fds = []) => {
    const bytes = typeof data === 'string' ? ENCODER.encode(data) : data
    const item = { data: bytes, fds }
    if (waiting !== null) waiting.resolve(item)
    else recv_queue.push(item)
  }
  const end = () => {
    if (waiting !== null) waiting.resolve(null)
    else recv_queue.push(null)
  }
  return { sock, send_calls, recv_calls, closed_fds, push, end }
}

const create_adapter = (make_pair = () => create_pair()) => {
  const connects = []
  const pairs = []
  const close_fds = []
  const unix = {
    async connect(target) {
      connects.push(target)
      const pair = make_pair(target, pairs.length)
      pairs.push(pair)
      return pair.sock
    },
    closeFd(fd) {
      close_fds.push(fd)
    },
  }
  return { unix, connects, pairs, close_fds }
}

const temp_socket_path = (label) =>
  `/tmp/dominus-dbus-${label}-${Date.now()}-${Math.floor(Math.random() * 1000)}.sock`
const open_real_pair = async (label, options = {}) => {
  const path = temp_socket_path(label)
  const listener = await unix.listen({ path }, { backlog: 8 })
  const link = await open_socket(`unix:path=${path}`, options)
  assert.ok(!(link instanceof Error), link?.message)
  const server = await listener.accept({ timeout: 1000 })
  assert.ok(server !== null, 'accepted the unix stream')
  return { link, server, listener, path }
}
const close_real_pair = async ({ link, server, listener, path }) => {
  await link.close()
  await server.close()
  await listener.close()
  await remove(path).catch(() => null)
}
const read_text = async (sock, length) => {
  let text = ''
  const deadline = Date.now() + 1000
  while (text.length < length) {
    const left = deadline - Date.now()
    if (left <= 0) break
    const ready = await waitAny([{ fd: sock.fd, events: FD.READABLE | FD.HANGUP | FD.ERROR }], { timeout: left })
    if (!Array.isArray(ready) || ready.length === 0) break
    const message = await sock.recvmsg({ timeout: 0 })
    if (message === null || message === undefined) break
    text += DECODER.decode(message.data)
  }
  return text
}
const with_link = async (options = {}, body) => {
  const adapter = create_adapter(options.make_pair)
  const link = await open_socket(`unix:path=${options.path ?? '/tmp/dominux-test-bus'}`, { unix: adapter.unix, ...options })
  assert.ok(!(link instanceof Error), link?.message)
  try {
    await body({ link, adapter })
  } finally {
    await link.close()
  }
}

const serve_bus = () => {
  const adapter = create_adapter((target, index) => {
    const pair = create_pair()
    const unique = `:1.${index + 10}`
    pair.sock.sendmsg = async (bytes, fds, settings) => {
      pair.send_calls.push({ bytes: Uint8Array.from(bytes), fds: [...fds], settings })
      const text = DECODER.decode(bytes)
      const first = bytes[0]
      if (first === 0 || /^(AUTH|DATA|NEGOTIATE|BEGIN|REJECTED|ERROR|CANCEL)/.test(text)) {
        if (text.includes('NEGOTIATE_UNIX_FD')) pair.push('AGREE_UNIX_FD\r\n')
        else if (text.includes('AUTH')) pair.push(`OK ${GUID}\r\n`)
        return bytes.length
      }
      const message = parse_message(bytes)
      if (message instanceof Error || message.type !== 'method_call') return bytes.length
      const base = {
        destination: message.fields.sender,
        replySerial: message.serial,
        serial: 200 + pair.send_calls.length,
      }
      if (message.fields.member === 'Hello') {
        pair.push(build_message({ ...base, type: 'method_return', signature: 's', body: [unique] }))
        return bytes.length
      }
      if (message.fields.member === 'AddMatch' || message.fields.member === 'RemoveMatch') return bytes.length
      if (message.fields.member === 'Take') {
        pair.push(
          build_message({ ...base, type: 'method_return', signature: 'u', body: [7], unixFds: 1 }),
          [77],
        )
        return bytes.length
      }
      if (message.fields.member === 'TakeClose') {
        pair.push(
          build_message({ ...base, type: 'method_return', signature: 'u', body: [5], unixFds: 1 }),
          [88],
        )
        return bytes.length
      }
      pair.push(build_message({ ...base, type: 'method_return', signature: 'u', body: [1] }))
      return bytes.length
    }
    return pair
  })
  return adapter
}

await test('open_socket connects unix path and abstract addresses and rejects unsupported ones', async () => {
  const targets = []
  const unix = {
    async connect(target) {
      targets.push(target)
      return create_pair().sock
    },
    closeFd() {},
  }
  const by_path = await open_socket('unix:path=/run/user/1000/bus', { unix })
  const by_abstract = await open_socket('unix:abstract=/tmp/dbus-abc', { unix })
  const by_object = await open_socket({ transport: 'unix', abstract: 'dominux-abstract' }, { unix })
  assert.deepEqual(targets, [
    { path: '/run/user/1000/bus' },
    { abstract: '/tmp/dbus-abc' },
    { abstract: 'dominux-abstract' },
  ])
  assert.ok(by_path && !(by_path instanceof Error))
  assert.ok(by_abstract && !(by_abstract instanceof Error))
  assert.ok(by_object && !(by_object instanceof Error))
  await by_path.close()
  await by_abstract.close()
  await by_object.close()
  assert.ok((await open_socket('tcp:host=localhost,port=1', { unix })) instanceof Error)
  const failure = await open_socket('unix:path=/missing', {
    unix: {
      async connect() {
        throw new Error('ENOENT')
      },
    },
  })
  assert.ok(failure instanceof Error)
  assert.match(failure.message, /connect \/missing failed: ENOENT/)
})

await test('sendmsg carries fds on the first partial write and plain bytes afterwards', async () => {
  let writes = 0
  const adapter = create_adapter(() =>
    create_pair({
      sendmsg: (bytes) => {
        writes += 1
        return writes === 1 ? Math.floor(bytes.length / 2) : bytes.length
      },
    })
  )
  const link = await open_socket('unix:path=/tmp/bus', { unix: adapter.unix })
  const bytes = ENCODER.encode('d-bus message payload')
  try {
    const result = await link.send(bytes, [3, 4])
    assert.equal(result, undefined)
    const calls = adapter.pairs[0].send_calls
    assert.equal(calls.length, 2)
    assert.deepEqual([...calls[0].bytes], [...bytes])
    assert.deepEqual(calls[0].fds, [3, 4])
    assert.ok(calls[0].settings.timeout >= 1 && calls[0].settings.timeout <= 5000)
    assert.deepEqual([...calls[1].bytes], [...bytes.subarray(Math.floor(bytes.length / 2))])
    assert.deepEqual(calls[1].fds, [])
  } finally {
    await link.close()
  }
})

await test('send errors and fd limits return Error values', async () => {
  await with_link({
    make_pair: () => create_pair({ sendmsg: () => Promise.reject(new Error('broken pipe')) }),
  }, async ({ link }) => {
    const failed = await link.send(new Uint8Array([1]))
    assert.ok(failed instanceof Error)
    assert.match(failed.message, /dbus: send failed: broken pipe/)
  })
  await with_link({
    make_pair: () => create_pair({ sendmsg: () => Promise.reject(timeout_error()) }),
  }, async ({ link }) => {
    const timed = await link.send(new Uint8Array([1]))
    assert.ok(timed instanceof Error)
    assert.match(timed.message, /dbus: send timed out/)
  })
  await with_link({}, async ({ link, adapter }) => {
    const too_many = await link.send(new Uint8Array([1]), Array.from({ length: 17 }, (_, index) => index + 1))
    assert.ok(too_many instanceof Error)
    assert.match(too_many.message, /at most 16 fds/)
    assert.equal(adapter.pairs[0].send_calls.length, 0)
  })
})

await test('recvmsg buffers partial chunks and keeps the fd queue in arrival order', async () => {
  await with_link({ fds: true }, async ({ link, adapter }) => {
    const pair = adapter.pairs[0]
    pair.push(Uint8Array.of(1, 2, 3), [11])
    assert.equal(await link.wait_readable(50), true)
    assert.deepEqual([...link.take()], [1, 2, 3])
    assert.deepEqual(link.take_fds(), [11])
    pair.push(Uint8Array.of(4, 5), [12])
    assert.equal(await link.pump_readable(), true)
    assert.deepEqual([...link.take()], [4, 5])
    assert.deepEqual(link.take_fds(), [12])
    link.unread(Uint8Array.of(9))
    assert.equal(await link.pump_readable(), true)
    assert.deepEqual([...link.take()], [9])
    assert.equal(pair.recv_calls.length, 2, 'buffered and unread bytes do not re-read the socket')
  })
})

await test('EOF and socket errors close the transport', async () => {
  await with_link({}, async ({ link, adapter }) => {
    adapter.pairs[0].end()
    assert.equal(await link.wait_readable(50), true)
    assert.equal(link.closed, true)
    assert.equal(await link.pump_readable(), false)
    assert.ok((await link.send(new Uint8Array([1]))) instanceof Error)
  })
  await with_link({
    make_pair: () => create_pair({ recvmsg: undefined }),
  }, async ({ link, adapter }) => {
    const pair = adapter.pairs[0]
    pair.sock.recvmsg = () => Promise.reject(new Error('ECONNRESET'))
    assert.equal(await link.wait_readable(50), true)
    assert.equal(link.closed, true)
  })
})

await test('wait_readable uses one native recvmsg timeout, never polling', async () => {
  await with_link({}, async ({ link, adapter }) => {
    const pair = adapter.pairs[0]
    let timer_ran = false
    const timer = setTimeout(() => {
      timer_ran = true
    }, 2)
    const started = Date.now()
    const readable = await link.wait_readable(20)
    clearTimeout(timer)
    assert.equal(readable, false)
    assert.ok(Date.now() - started >= 12, 'waited for the native deadline')
    assert.ok(timer_ran, 'the event loop kept running during the wait')
    assert.equal(pair.recv_calls.length, 1, 'one recvmsg call, not a poll loop')
    assert.equal(pair.recv_calls[0].timeout, 20)
    assert.ok(pair.recv_calls[0].signal instanceof AbortSignal)
  })
})

await test('a send preempts an idle receive wait by aborting its signal', async () => {
  await with_link({}, async ({ link, adapter }) => {
    const pair = adapter.pairs[0]
    const waiting = link.wait_readable(5000)
    await sleep(2)
    const started = Date.now()
    const sent = await link.send(Uint8Array.of(7, 8))
    const readable = await waiting
    assert.equal(sent, undefined)
    assert.equal(readable, false)
    assert.ok(Date.now() - started < 100, 'the send did not wait for the receive timeout')
    assert.equal(pair.recv_calls.length, 1)
    assert.equal(pair.recv_calls[0].signal.aborted, true)
    assert.equal(pair.send_calls.length, 1)
  })
})

await test('a D-Bus bus over the transport passes fds both ways and closes unclaimed ones', async () => {
  const adapter = serve_bus()
  const bus = await connect({
    address: 'unix:path=/tmp/dominus-test-bus',
    uid: 1000,
    unix_fd: true,
    unix: adapter.unix,
    reconnect: false,
  })
  assert.ok(!(bus instanceof Error), bus?.message)
  assert.equal(bus.unique_name, ':1.10')
  assert.equal(adapter.connects[0].path, '/tmp/dominus-test-bus')
  try {
    const taken = await bus.call_with_fds({
      destination: 'org.example',
      path: '/x',
      interface: 'a.b',
      member: 'Take',
    })
    assert.ok(!(taken instanceof Error), taken?.message)
    assert.deepEqual(taken.body, [7])
    assert.deepEqual(taken.fds, [77])

    await bus.call_with_fds({
      destination: 'org.example',
      path: '/x',
      interface: 'a.b',
      member: 'Push',
      signature: 'h',
      body: [0],
      fds: [9],
    })
    const pair = adapter.pairs[0]
    const pushed = pair.send_calls.find((call) => {
      const message = parse_message(call.bytes)
      return !(message instanceof Error) && message.fields.member === 'Push'
    })
    assert.ok(pushed !== undefined)
    assert.deepEqual(pushed.fds, [9])
    assert.equal(parse_message(pushed.bytes).fields.unixFds, 1)

    const closed_body = await bus.call({
      destination: 'org.example',
      path: '/x',
      interface: 'a.b',
      member: 'TakeClose',
    })
    assert.deepEqual(closed_body, [5])
    await sleep(2)
    assert.ok(pair.closed_fds.includes(88), 'call() closes reply fds after extracting the body')

    pair.push(
      build_message({
        type: 'signal',
        serial: 900,
        sender: ':1.9',
        path: '/other',
        interface: 'other.iface',
        member: 'Ignored',
        unixFds: 1,
      }),
      [92],
    )
    await bus.pump()
    await sleep(2)
    assert.ok(pair.closed_fds.includes(92), 'an unmatched signal fd is closed')
  } finally {
    await bus.close()
  }
})

await test('a dropped transport reconnects over the unix adapter and re-Hellos', async () => {
  const adapter = serve_bus()
  const bus = await connect({
    address: 'unix:abstract=dominus-reconnect',
    uid: 1000,
    unix: adapter.unix,
    reconnect: { initialMs: 1, factor: 1, maxMs: 5 },
    timeout: 200,
  })
  assert.ok(!(bus instanceof Error), bus?.message)
  assert.equal(adapter.connects[0].abstract, 'dominus-reconnect')
  assert.equal(bus.unique_name, ':1.10')
  try {
    adapter.pairs[0].end()
    const until = async (predicate, timeout_ms = 1000) => {
      const deadline = Date.now() + timeout_ms
      while (Date.now() < deadline) {
        if (await predicate()) return true
        await sleep(2)
      }
      return await predicate()
    }
    const reconnected = await until(async () => {
      await bus.pump({ timeout: 20 })
      return bus.connected && bus.reconnect_count === 1
    })
    assert.equal(reconnected, true)
    assert.equal(adapter.pairs.length, 2)
    assert.equal(adapter.connects[1].abstract, 'dominus-reconnect')
    assert.equal(bus.unique_name, ':1.11')
  } finally {
    await bus.close()
  }
})

await test('open_socket talks to a real jsrex unix listener over rt:net', async () => {
  const path = `/tmp/dominus-dbus-live-${Date.now()}-${Math.floor(Math.random() * 1000)}.sock`
  const server = serve({ unix: path }, () => new Response('pong'))
  const link = await open_socket(`unix:path=${path}`)
  assert.ok(!(link instanceof Error), link?.message)
  try {
    assert.equal(
      await link.send(ENCODER.encode('GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n')),
      undefined,
    )
    let text = ''
    const deadline = Date.now() + 2000
    while (Date.now() < deadline && !text.includes('pong')) {
      await link.wait_readable(Math.max(1, deadline - Date.now()))
      const chunk = link.take()
      if (chunk.length > 0) text += DECODER.decode(chunk)
    }
    assert.match(text, /HTTP\/1\.1 200/)
    assert.match(text, /pong/)
  } finally {
    await link.close()
    await Promise.resolve().then(() => server.close()).catch(() => null)
    await remove(path).catch(() => null)
  }
})

await test('the socket reader dispatches arriving messages with no pump call', async () => {
  const adapter = serve_bus()
  const bus = await connect({
    address: 'unix:path=/tmp/dominus-reader-bus',
    uid: 1000,
    unix: adapter.unix,
    reconnect: false,
  })
  assert.ok(!(bus instanceof Error), bus?.message)
  try {
    const hits = []
    bus.on({ type: 'signal', interface: 'a.b', member: 'Live' }, (info) => hits.push(info))
    adapter.pairs[0].push(
      build_message({
        type: 'signal',
        serial: 901,
        sender: ':1.9',
        path: '/x',
        interface: 'a.b',
        member: 'Live',
      }),
      [],
    )
    const deadline = Date.now() + 300
    while (Date.now() < deadline && hits.length === 0) await sleep(2)
    assert.equal(hits.length, 1)
    assert.equal(hits[0].member, 'Live')
  } finally {
    await bus.close()
  }
})

await test('a real socket reader and send do not collide on the in-flight operation', async () => {
  const pair = await open_real_pair('reader-send')
  try {
    const events = []
    pair.link.start_reader((status, error) => events.push({ status, error }))
    await sleep(5)
    assert.equal(await pair.link.send(ENCODER.encode('alpha')), undefined)
    assert.equal(await read_text(pair.server, 5), 'alpha')
    await pair.server.sendmsg(ENCODER.encode('omega'))
    const deadline = Date.now() + 1000
    let text = ''
    while (Date.now() < deadline && text.length < 5) {
      if (await pair.link.wait_readable(20)) text += DECODER.decode(pair.link.take())
    }
    assert.equal(text, 'omega')
    assert.equal(events.some((entry) => entry.status === 'error'), false, JSON.stringify(events))
  } finally {
    await close_real_pair(pair)
  }
})

await test('queued sends during an active reader are serialized without errors', async () => {
  const pair = await open_real_pair('queued-send')
  try {
    const events = []
    pair.link.start_reader((status, error) => events.push({ status, error }))
    await sleep(5)
    const messages = ['one', 'two', 'three', 'four', 'five']
    const results = await Promise.all(messages.map((text) => pair.link.send(ENCODER.encode(text))))
    assert.deepEqual(results, messages.map(() => undefined))
    assert.equal(await read_text(pair.server, messages.join('').length), messages.join(''))
    assert.equal(events.some((entry) => entry.status === 'error'), false, JSON.stringify(events))
  } finally {
    await close_real_pair(pair)
  }
})

await test('nonblocking reads distinguish no readiness from EOF and HUP', async () => {
  const pair = await open_real_pair('readiness')
  try {
    assert.equal(await pair.link.pump_readable(), false)
    assert.equal(await pair.link.wait_readable(20), false)
    assert.equal(pair.link.closed, false)
    await pair.server.sendmsg(ENCODER.encode('ready'))
    assert.equal(await pair.link.wait_readable(500), true)
    assert.equal(DECODER.decode(pair.link.take()), 'ready')
    assert.equal(pair.link.closed, false)
    await pair.server.close()
    assert.equal(await pair.link.wait_readable(500), true)
    assert.equal(pair.link.closed, true)
    assert.equal(await pair.link.pump_readable(), false)
  } finally {
    await close_real_pair(pair)
  }
})

await test('a live reader preserves passed fds and their ownership', async () => {
  const pair = await open_real_pair('fds', { fds: true })
  const extra_path = temp_socket_path('fds-extra')
  const extra = await unix.listen({ path: extra_path }, { backlog: 4 })
  try {
    const events = []
    pair.link.start_reader((status, error) => events.push({ status, error }))
    await sleep(5)
    assert.equal(await pair.link.send(ENCODER.encode('push'), [extra.fd]), undefined)
    const inbound = await pair.server.recvmsg({ timeout: 1000 })
    assert.ok(inbound !== null)
    assert.equal(DECODER.decode(inbound.data), 'push')
    assert.equal(inbound.fds.length, 1)
    assert.ok(Number.isInteger(inbound.fds[0]) && inbound.fds[0] >= 0)
    assert.notEqual(inbound.fds[0], extra.fd)
    await Promise.resolve().then(() => unix.closeFd(inbound.fds[0])).catch(() => null)
    await pair.server.sendmsg(ENCODER.encode('give'), [extra.fd])
    const deadline = Date.now() + 1000
    let text = ''
    let fds = []
    while (Date.now() < deadline && (text.length < 4 || fds.length === 0)) {
      if (await pair.link.wait_readable(20)) {
        text += DECODER.decode(pair.link.take())
        fds = fds.concat(pair.link.take_fds())
      }
    }
    assert.equal(text, 'give')
    assert.equal(fds.length, 1)
    assert.ok(Number.isInteger(fds[0]) && fds[0] >= 0)
    assert.notEqual(fds[0], extra.fd)
    await Promise.resolve().then(() => unix.closeFd(fds[0])).catch(() => null)
    assert.equal(events.some((entry) => entry.status === 'error'), false, JSON.stringify(events))
  } finally {
    await pair.link.close()
    await pair.server.close()
    await pair.listener.close()
    await extra.close()
    await remove(pair.path).catch(() => null)
    await remove(extra_path).catch(() => null)
  }
})

await test('D-Bus wait, pump, auth and socket code carry no polling workaround', async () => {
  const files = [
    '../src/dbus/socket.js',
    '../src/dbus/bus-core.js',
    '../src/dbus/auth.js',
    '../src/dbus/bus-support.js',
  ]
  for (const file of files) {
    const text = await readFile(new URL(file, import.meta.url).pathname, { encoding: 'utf8' })
    assert.ok(!text.includes('poll_readable_until'), `${file} has the removed poll helper`)
    assert.ok(!text.includes('shim.poll'), `${file} still polls the FFI shim`)
    assert.ok(!text.includes('sleep_ms(1)'), `${file} still has a 1ms sleep loop`)
    assert.ok(!text.includes('waitFd'), `${file} uses waitFd for transport`)
  }
  const socket_text = await readFile(new URL('../src/dbus/socket.js', import.meta.url).pathname, { encoding: 'utf8' })
  assert.ok(socket_text.includes("from 'rt:net'"), 'the transport imports rt:net')
  assert.ok(socket_text.includes("from 'rt:os'") && socket_text.includes('waitAny'), 'the transport waits via waitAny')
  assert.ok(!socket_text.includes("from 'rt:ffi'"), 'the transport does not use rt:ffi')
})
