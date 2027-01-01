import { assert, test } from 'test:runner'
import { mkdir, remove, stat } from 'rt:io'
import {
  CONTROL_MAX_LINE_BYTES,
  control_path,
  control_request,
  create_control_server,
  encode_control_response,
  handle_control_request,
  parse_control_line,
} from '../src/mesh/control.js'
import { load_backend } from '../src/backend/mesh.js'

let counter = 0
const roots = []
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const temp_root = async () => {
  const root = `/tmp/dm-mesh-${Date.now()}-${counter++}`
  await mkdir(root)
  roots.push(root)
  return root
}

const cleanup_roots = async () => {
  for (const root of roots.splice(0)) await remove(root, { recursive: true }).catch(() => {})
}

const fake_manager = (calls) => ({
  status: () => ({
    service: 'mesh',
    node: 'desktop-a',
    listen: '127.0.0.1:7444',
    bound: true,
    sessions: 1,
    shares: 0,
    views: 0,
    ready_peers: [],
  }),
  list: async () => ({ node: 'desktop-a', windows: [], shares: [], peers: [], views: [] }),
  share: async (request) => {
    calls.push(['share', request])
    return { ok: true, window: request.window, peers: request.peers ?? null }
  },
  unshare: async (request) => {
    calls.push(['unshare', request])
    return { ok: true, window: request.window }
  },
  open: async (request) => {
    calls.push(['open', request])
    return { ok: true, peer: request.peer, window: request.window }
  },
  move: async (request) => {
    calls.push(['move', request])
    return { ok: true, window: request.window, from: 'desktop-a', to: request.to }
  },
  log: (request) => {
    calls.push(['log', request])
    return { events: [] }
  },
})

const write_all = async (ops, fd, bytes) => {
  let offset = 0
  while (offset < bytes.length) {
    const written = await ops.send(fd, bytes.subarray(offset))
    if (written instanceof Error) return written
    if (written === null) await sleep(2)
    else offset += written
  }
  return null
}

const read_lines = async (ops, fd, count) => {
  let buffer = new Uint8Array(0)
  const lines = []
  const deadline = Date.now() + 1500
  while (lines.length < count && Date.now() < deadline) {
    const chunk = await ops.recv(fd, 65536)
    if (chunk instanceof Error) return chunk
    if (chunk === null) {
      await sleep(2)
      continue
    }
    if (chunk.length === 0) break
    const merged = new Uint8Array(buffer.length + chunk.length)
    merged.set(buffer, 0)
    merged.set(chunk, buffer.length)
    buffer = merged
    for (;;) {
      const index = buffer.indexOf(0x0a)
      if (index < 0) break
      lines.push(new TextDecoder().decode(buffer.slice(0, index)))
      buffer = buffer.slice(index + 1)
    }
  }
  return lines
}

await test('control parser and response encoder enforce the JSON-lines contract', () => {
  const parsed = parse_control_line('{"id":2,"op":" status "}')
  assert.ok(parsed.ok)
  assert.equal(parsed.request.id, 2)
  assert.equal(parsed.request.op, 'status')
  assert.equal(parse_control_line('[1,2]').ok, false)
  assert.equal(parse_control_line('{bad').ok, false)
  assert.equal(parse_control_line('{"id":1}').ok, false)
  assert.equal(parse_control_line('').ok, false)
  assert.equal(parse_control_line('x'.repeat(CONTROL_MAX_LINE_BYTES + 1)).ok, false)
  assert.ok(encode_control_response({ id: 1, ok: true }).endsWith('\n'))
  const circular = {}
  circular.self = circular
  assert.ok(encode_control_response(circular).includes('not serializable'))
  assert.equal(control_path('/run/user/1000/dominux'), '/run/user/1000/dominux/mesh/control')
})

await test('handle_control_request routes ops, echoes ids and returns error values', async () => {
  const calls = []
  const manager = fake_manager(calls)
  const status = await handle_control_request(manager, { id: 1, op: 'status' })
  assert.equal(status.id, 1)
  assert.equal(status.ok, true)
  assert.equal(status.node, 'desktop-a')
  const shared = await handle_control_request(manager, { id: 2, op: 'share', window: '0x400001', peers: ['laptop'] })
  assert.equal(shared.ok, true)
  assert.deepEqual(calls[0], ['share', { window: '0x400001', peers: ['laptop'], clipboard: undefined }])
  const opened = await handle_control_request(manager, {
    id: 3,
    op: 'open',
    peer: 'laptop',
    window: 'desktop-a/1/0x400001',
  })
  assert.equal(opened.peer, 'laptop')
  const moved = await handle_control_request(manager, {
    id: 4,
    op: 'move',
    window: 'desktop-a/1/0x400001',
    to: 'tablet',
  })
  assert.equal(moved.to, 'tablet')
  const pinged = await handle_control_request(manager, { id: 5, op: 'ping' })
  assert.equal(pinged.ok, true)
  assert.equal(pinged.pong, true)
  const unknown = await handle_control_request(manager, { id: 6, op: 'wat' })
  assert.equal(unknown.ok, false)
  assert.ok(unknown.error.includes('unknown control op'))
  const missing = await handle_control_request(manager, { id: 7 })
  assert.equal(missing.ok, false)
  const failed = await handle_control_request({
    status: async () => {
      throw new Error('boom')
    },
  }, { id: 8, op: 'status' })
  assert.equal(failed.ok, false)
  assert.equal(failed.error, 'boom')
  const rejected = await handle_control_request({ share: async () => ({ ok: false, errors: ['bad window'] }) }, {
    id: 9,
    op: 'share',
  })
  assert.equal(rejected.ok, false)
  assert.equal(rejected.error, 'bad window')
  const missing_manager = await handle_control_request(null, { id: 10, op: 'status' })
  assert.equal(missing_manager.ok, false)
})

await test('control server serves JSON lines with 0600 socket and 0700 directory', async () => {
  const root = await temp_root()
  const path = `${root}/mesh/control`
  const calls = []
  const manager = fake_manager(calls)
  const server = await create_control_server({ path, manager })
  assert.ok(!(server instanceof Error), server?.message)
  const socket_stat = await stat(path)
  assert.equal(socket_stat.mode & 0o777, 0o600)
  const dir_stat = await stat(`${root}/mesh`)
  assert.equal(dir_stat.mode & 0o777, 0o700)

  const status = await control_request({ path, request: { id: 1, op: 'status' } })
  assert.equal(status.id, 1)
  assert.equal(status.ok, true)
  assert.equal(status.node, 'desktop-a')
  const shared = await control_request({ path, request: { id: 2, op: 'share', window: '0x400001', peers: ['laptop'] } })
  assert.equal(shared.ok, true)
  assert.equal(shared.window, '0x400001')
  assert.deepEqual(calls[0], ['share', { window: '0x400001', peers: ['laptop'], clipboard: undefined }])
  const unknown = await control_request({ path, request: { id: 3, op: 'nope' } })
  assert.equal(unknown.ok, false)
  assert.equal(unknown.id, 3)
  const missing_op = await control_request({ path, request: { id: 4 } })
  assert.equal(missing_op.ok, false)
  assert.ok(missing_op.error.includes('op'))
  assert.ok(server.clients() >= 0)
  await server.close()
  await server.close()
  const gone = await stat(path).catch((error) => error)
  assert.ok(gone instanceof Error)
  await cleanup_roots()
})

await test('malformed and oversized lines are rejected and persistent clients serve several lines', async () => {
  const root = await temp_root()
  const path = `${root}/mesh/control`
  const server = await create_control_server({
    path,
    handler: async (request) => ({ id: request.id ?? null, ok: true, echo: request.op }),
  })
  assert.ok(!(server instanceof Error), server?.message)
  const ops = await load_backend()
  assert.ok(!(ops instanceof Error), ops?.message)

  const raw_fd = await ops.connect_unix({ path, timeout_ms: 1000 })
  assert.ok(Number.isInteger(raw_fd) && raw_fd >= 0)
  const scripted = new TextEncoder().encode('not-json\n{"id":7,"op":"status"}\n')
  assert.equal(await write_all(ops, raw_fd, scripted), null)
  const lines = await read_lines(ops, raw_fd, 2)
  assert.equal(lines.length, 2)
  const bad = JSON.parse(lines[0])
  assert.equal(bad.ok, false)
  assert.ok(bad.error.includes('invalid control JSON'))
  const good = JSON.parse(lines[1])
  assert.equal(good.id, 7)
  assert.equal(good.echo, 'status')
  await ops.close(raw_fd)

  const attack_fd = await ops.connect_unix({ path, timeout_ms: 1000 })
  assert.ok(Number.isInteger(attack_fd) && attack_fd >= 0)
  const huge = new Uint8Array(CONTROL_MAX_LINE_BYTES + 100)
  huge.fill(0x61)
  huge[huge.length - 1] = 0x0a
  assert.equal(await write_all(ops, attack_fd, huge), null)
  const replies = await read_lines(ops, attack_fd, 1)
  assert.equal(replies.length, 1)
  const overflow = JSON.parse(replies[0])
  assert.equal(overflow.ok, false)
  assert.ok(overflow.error.includes('exceeds'))
  await ops.close(attack_fd)
  await server.close()
  await cleanup_roots()
})

await test('an inherited control fd serves requests without owning the socket path', async () => {
  const root = await temp_root()
  const path = `${root}/mesh/control`
  await mkdir(`${root}/mesh`)
  const ops = await load_backend()
  const bound = await ops.listen_unix({ path, mode: 0o600, backlog: 8 })
  assert.ok(!(bound instanceof Error), bound?.message)
  const server = await create_control_server({
    fd: bound.fd,
    path,
    handler: async (request) => ({ id: request.id ?? 0, ok: true, inherited: true }),
  })
  assert.ok(!(server instanceof Error), server?.message)
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  const response = await control_request({ path, request: { id: 5, op: 'status' } })
  assert.equal(response.ok, true)
  assert.equal(response.inherited, true)
  assert.equal(response.id, 5)
  await server.close()
  const still_there = await stat(path).catch((error) => error)
  assert.ok(!(still_there instanceof Error))
  await cleanup_roots()
})

const stream_socket = (options = {}) => {
  const sent = []
  const chunks = [...(options.chunks ?? [])]
  let closed = false
  return {
    fd: 9,
    needs_mux: false,
    sent,
    get closed() {
      return closed
    },
    sendmsg: async (bytes) => {
      const limit = options.send_chunk ?? bytes.length
      const part = bytes.slice(0, limit)
      sent.push(part)
      return part.length
    },
    recvmsg: async (settings = {}) => {
      if (chunks.length > 0) return { data: chunks.shift(), fds: [] }
      if (options.timeout) {
        return Object.assign(new Error('timed out'), { name: 'TimeoutError', code: 'ETIMEDOUT' })
      }
      return null
    },
    close: async () => {
      closed = true
    },
  }
}

await test('control request retries partial writes and reads, and maps stream timeouts to Errors', async () => {
  const socket = stream_socket({
    send_chunk: 3,
    chunks: [new TextEncoder().encode('{"id":7,'), new TextEncoder().encode('"ok":true}\n')],
  })
  const ops = {
    unix_connect: async () => socket,
  }
  const response = await control_request({ ops, path: '/tmp/fake-control', request: { id: 7, op: 'ping' } })
  assert.equal(response.ok, true)
  assert.equal(response.id, 7)
  assert.ok(socket.sent.length > 1)
  assert.equal(socket.closed, true)
  const written = socket.sent.map((part) => new TextDecoder().decode(part)).join('')
  assert.equal(written, '{"id":7,"op":"ping"}\n')

  const silent = stream_socket({ timeout: true })
  const timed = await control_request({
    ops: { unix_connect: async () => silent },
    path: '/tmp/fake-control',
    timeout_ms: 25,
    request: { id: 8, op: 'ping' },
  })
  assert.ok(timed instanceof Error)
  assert.ok(timed.message.includes('timed out'))
  assert.equal(silent.closed, true)
})
