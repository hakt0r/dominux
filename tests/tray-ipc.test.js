// tray-ipc — the framed control protocol and its Unix socket server/client:
// JSON and binary frames, streaming chunks, multiple clients, error values.

import { assert, test } from 'test:runner'
import { mkdir, remove, stat } from 'rt:io'
import {
  create_frame_decoder,
  decode_frame,
  decode_frames,
  encode_binary_frame,
  encode_frame,
  encode_json_frame,
  FRAME_KIND,
  KIND_BINARY,
  KIND_JSON,
  MAX_FRAME_BYTES,
} from '../src/tray/ipc/protocol.js'
import { create_ipc_client, create_ipc_server } from '../src/tray/ipc/socket.js'

let counter = 0
const roots = []
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const temp_root = async () => {
  const root = `/tmp/dm-tray-ipc-${Date.now()}-${counter++}`
  await mkdir(root)
  roots.push(root)
  return root
}

const cleanup = async () => {
  for (const root of roots.splice(0)) await remove(root, { recursive: true }).catch(() => {})
}

const concat = (left, right) => {
  const out = new Uint8Array(left.length + right.length)
  out.set(left, 0)
  out.set(right, left.length)
  return out
}

test('the protocol frames JSON and binary payloads with a 1 MiB cap', () => {
  assert.equal(KIND_JSON, 0x4a)
  assert.equal(KIND_BINARY, 0x49)
  assert.deepEqual(FRAME_KIND, { JSON: 0x4a, BINARY: 0x49 })
  const json = encode_json_frame({ v: 1, type: 'hello', seq: 4 })
  assert.equal(json[4], 0x4a)
  assert.equal(new DataView(json.buffer).getUint32(0, true), json.length - 4)
  const decoded = decode_frame(json)
  assert.equal(decoded.kind, 'json')
  assert.deepEqual(decoded.message, { v: 1, type: 'hello', seq: 4 })

  const payload = Uint8Array.from([1, 2, 3, 4, 5, 6])
  const binary = encode_binary_frame({ v: 1, type: 'icon', hash: 'abc', width: 1, height: 1 }, payload)
  const frame = decode_frame(binary)
  assert.equal(frame.kind, 'binary')
  assert.equal(frame.header.hash, 'abc')
  assert.deepEqual([...frame.payload], [...payload])
  assert.deepEqual(decode_frame(encode_frame({ type: 'context' })).message, { type: 'context' })

  assert.ok(encode_json_frame(null) instanceof Error)
  assert.ok(encode_binary_frame(null, payload) instanceof Error)
  assert.ok(encode_binary_frame({ type: 'icon' }, 'nope') instanceof Error)
  const big = encode_json_frame({ v: 1, type: 'blob', text: 'x'.repeat(MAX_FRAME_BYTES) })
  assert.ok(big instanceof Error)
  assert.ok(decode_frame(Uint8Array.from([1, 2, 3])) instanceof Error)
  const bad = new Uint8Array(8)
  new DataView(bad.buffer).setUint32(0, 3, true)
  bad[4] = 0x5a
  assert.ok(decode_frame(bad) instanceof Error)
  const circular = {}
  circular.self = circular
  assert.ok(encode_json_frame(circular) instanceof Error)
})

test('decode_frames buffers split chunks and reports protocol errors as values', () => {
  const first = encode_json_frame({ v: 1, type: 'first' })
  const second = encode_binary_frame(
    { v: 1, type: 'icon', hash: 'h', width: 1, height: 1 },
    Uint8Array.from([9, 8, 7, 6]),
  )
  const merged = concat(first, second)
  const split = decode_frames(merged.subarray(0, first.length + 2))
  assert.equal(split.frames.length, 1)
  assert.equal(split.error, null)
  assert.equal(split.rest.length, 2)
  const rest = decode_frames(concat(split.rest, merged.subarray(first.length + 2)))
  assert.equal(rest.frames.length, 1)
  assert.equal(rest.frames[0].kind, 'binary')
  assert.deepEqual([...rest.frames[0].payload], [9, 8, 7, 6])

  const decoder = create_frame_decoder()
  const partial = decoder.push(merged.subarray(0, 3))
  assert.deepEqual(partial.frames, [])
  assert.equal(decoder.pending(), 3)
  const done = decoder.push(merged.subarray(3))
  assert.equal(done.frames.length, 2)
  assert.equal(done.error, null)

  const bad = new Uint8Array(8)
  new DataView(bad.buffer).setUint32(0, MAX_FRAME_BYTES + 1, true)
  assert.ok(decode_frames(bad).error instanceof Error)
})

test('an IPC server serves requests, broadcasts and binary frames to multiple clients', async () => {
  const root = await temp_root()
  const path = `${root}/control`
  const seen = []
  const server = await create_ipc_server({
    path,
    on_client: (client) => {
      server.send(client, { v: 1, type: 'welcome', service: 'test', generation: 1 })
    },
    on_message: async (client, frame) => {
      if (frame.kind === 'binary') {
        seen.push(['binary', frame.header.hash, frame.payload.length])
        return null
      }
      seen.push(['json', frame.message.type, frame.message.seq])
      if (frame.message.type === 'ping') return { v: 1, type: 'reply', seq: frame.message.seq, ok: true, pong: true }
      if (frame.message.type === 'broadcast') {
        server.broadcast({ v: 1, type: 'note', text: 'all' })
        return { v: 1, type: 'reply', seq: frame.message.seq, ok: true }
      }
      return { v: 1, type: 'reply', seq: frame.message.seq, ok: false, error: 'unknown' }
    },
  })
  assert.ok(!(server instanceof Error), server?.message)
  assert.equal((await stat(path)).mode & 0o777, 0o600)

  const a = create_ipc_client({ path })
  const b = create_ipc_client({ path })
  assert.equal(await a.open(), null)
  assert.equal(await b.open(), null)
  const frames_a = []
  const reply = await a.request({ type: 'ping' }, { on_frame: (frame) => frames_a.push(frame) })
  assert.equal(reply.ok, true)
  assert.equal(reply.pong, true)
  assert.ok(frames_a.some((frame) => frame.kind === 'json' && frame.message.type === 'welcome'))
  const failed = await a.request({ type: 'bogus' })
  assert.ok(failed instanceof Error)
  assert.ok(failed.message.includes('unknown'))

  assert.equal(await a.send({ v: 1, type: 'icon', hash: 'abc' }, Uint8Array.from([1, 2, 3, 4])), null)
  server.broadcast({ v: 1, type: 'note', text: 'hello' })

  const frames_b = []
  const deadline = Date.now() + 1000
  while (frames_b.length < 2 && Date.now() < deadline) {
    const next_b = await b.poll()
    frames_b.push(...next_b.frames)
    await sleep(2)
  }
  assert.ok(frames_b.some((frame) => frame.kind === 'json' && frame.message.type === 'welcome'))
  assert.ok(frames_b.some((frame) => frame.kind === 'json' && frame.message.type === 'note'))
  const reply_b = await b.request({ type: 'broadcast' }, { on_frame: (frame) => frames_b.push(frame) })
  assert.equal(reply_b.ok, true)
  const deadline_a = Date.now() + 1000
  while (
    !frames_b.some((frame) => frame.kind === 'json' && frame.message.type === 'note' && frame.message.text === 'all') &&
    Date.now() < deadline_a
  ) {
    const result = await b.poll()
    frames_b.push(...result.frames)
    await sleep(2)
  }
  assert.ok(
    frames_b.some((frame) => frame.kind === 'json' && frame.message.type === 'note' && frame.message.text === 'all'),
  )
  assert.ok(seen.some((entry) => entry[0] === 'binary' && entry[1] === 'abc' && entry[2] === 4))

  assert.equal(await a.close(), null)
  assert.equal(await b.close(), null)
  assert.equal(await server.close(), true)
  const gone = await stat(path).catch((error) => error)
  assert.ok(gone instanceof Error)
  assert.equal(server.closed, true)
  await cleanup()
})

test('an inherited listener fd is used without removing the socket path', async () => {
  const root = await temp_root()
  const path = `${root}/control`
  const { load_backend } = await import('../src/backend/mesh.js')
  const ops = await load_backend()
  assert.ok(!(ops instanceof Error))
  const bound = await ops.listen_unix({ path, mode: 0o600, backlog: 4 })
  assert.ok(!(bound instanceof Error), bound?.message)
  const server = await create_ipc_server({ path, fd: bound.fd, on_message: () => null })
  assert.ok(!(server instanceof Error), server?.message)
  assert.equal(server.standalone, false)
  const client = create_ipc_client({ path })
  assert.equal(await client.open(), null)
  await client.close()
  await server.close()
  assert.equal((await stat(path)).mode & 0o777, 0o600)
  await cleanup()
})

test('missing sockets and malformed frames become Error values', async () => {
  const root = await temp_root()
  const client = create_ipc_client({ path: `${root}/missing` })
  const opened = await client.open()
  assert.ok(opened instanceof Error)
  assert.equal(client.connected(), false)
  assert.equal(await client.close(), null)
  const no_path = create_ipc_client({ path: '' })
  assert.ok((await no_path.open()) instanceof Error)
  const server = await create_ipc_server({})
  assert.ok(server instanceof Error)
  await cleanup()
})
