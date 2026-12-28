// mesh-compress — runtime deflate-raw frame payloads, negotiated capability
// gating, dirty tiles and direct-scanout readback verification.

import { assert, test } from 'test:runner'
import { ENCODING_DEFLATE_RAW, ENCODING_RAW } from '../src/mesh/wire.js'
import { CAP_DEFLATE_RAW, frame as frame_message } from '../src/mesh/protocol.js'
import {
  compression_available,
  decode_frame_payload,
  deflate_raw,
  encode_frame_payload,
  inflate_raw,
  supports_deflate_raw,
} from '../src/mesh/compress.js'
import { tile_rects, verify_direct_scanout_guard, verify_readback } from '../src/mesh/capture.js'
import { create_memory_pair } from '../src/mesh/transport.js'
import { create_session } from '../src/mesh/session.js'
import { create_source } from '../src/mesh/source.js'
import { create_proxy } from '../src/mesh/proxy.js'
import { create_input } from '../src/mesh/input.js'
import { create_clipboard_service } from '../src/mesh/clipboard-service.js'

const WINDOW = 'desktop-a/1/0x400001'
const META = {
  window: WINDOW,
  title: 'Terminal',
  class: ['xterm', 'XTerm'],
  geometry: { x: 0, y: 0, width: 8, height: 8, border: 0 },
  override_redirect: false,
  transient_for: null,
  wm_type: 'normal',
  size_hints: { min_w: 0, min_h: 0, max_w: 0, max_h: 0 },
  parent: null,
}
const TOKEN = Uint8Array.from({ length: 32 }, (_, index) => index + 1)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const wait_for = async (predicate, timeout_ms = 1000) => {
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    if (predicate()) return true
    await sleep(2)
  }
  return false
}

const wait_ready = (session, timeout_ms = 1000) =>
  new Promise((resolve, reject) => {
    if (session.phase === 'ready') return resolve(session)
    if (session.phase === 'failed' || session.closed) return reject(new Error(session.last_error ?? 'session failed'))
    let timer = null
    const offs = []
    const finish = (error) => {
      clearTimeout(timer)
      for (const off of offs) off()
      if (error) reject(error)
      else resolve(session)
    }
    timer = setTimeout(() => finish(new Error('timed out waiting for ready')), timeout_ms)
    offs.push(session.on('ready', () => finish()))
    offs.push(session.on('error', (info) => {
      if (session.phase === 'failed') finish(new Error(session.last_error ?? info?.errors?.[0] ?? 'failed'))
    }))
    offs.push(
      session.on('close', (info) => finish(new Error(session.last_error ?? `closed: ${info?.reason ?? 'closed'}`))),
    )
  })

await test('deflate-raw compresses repeated bytes and round-trips through the runtime streams', async () => {
  assert.equal(typeof compression_available(), 'boolean')
  assert.equal(supports_deflate_raw([CAP_DEFLATE_RAW]), true)
  assert.equal(supports_deflate_raw([]), false)
  const raw = new Uint8Array(4096)
  for (let index = 0; index < raw.length; index++) raw[index] = index % 16
  const compressed = await deflate_raw(raw)
  assert.ok(!(compressed instanceof Error), compressed?.message)
  assert.ok(compressed.length < raw.length, 'repeated data compresses')
  const back = await inflate_raw(compressed)
  assert.ok(!(back instanceof Error), back?.message)
  assert.deepEqual([...back], [...raw])
  assert.ok((await deflate_raw('not bytes')) instanceof Error)
  assert.ok((await inflate_raw(Uint8Array.of(1, 2, 3))) instanceof Error)
})

await test('frame payloads compress only when deflate-raw was negotiated and inflate checks sizes', async () => {
  const payload = new Uint8Array(8 * 8 * 4)
  for (let index = 0; index < payload.length; index++) payload[index] = index % 7
  const message = frame_message({ window: WINDOW, serial: 1, width: 8, height: 8, full: true, payload })
  const without_cap = await encode_frame_payload(message, [])
  assert.equal(without_cap.ok, true)
  assert.equal(without_cap.compressed, false)
  assert.equal(without_cap.message.encoding, ENCODING_RAW)

  const encoded = await encode_frame_payload(message, [CAP_DEFLATE_RAW])
  assert.equal(encoded.ok, true)
  assert.equal(encoded.compressed, true)
  assert.equal(encoded.message.encoding, ENCODING_DEFLATE_RAW)
  assert.ok(encoded.message.payload.length < payload.length)

  const rejected = await decode_frame_payload(encoded.message, [])
  assert.equal(rejected.ok, false)
  assert.ok(rejected.errors[0].includes('capability'))
  const decoded = await decode_frame_payload(encoded.message, [CAP_DEFLATE_RAW])
  assert.equal(decoded.ok, true)
  assert.equal(decoded.message.encoding, ENCODING_RAW)
  assert.deepEqual([...decoded.message.payload], [...payload])
  const corrupted = await decode_frame_payload({ ...encoded.message, payload: Uint8Array.of(1, 2, 3) }, [
    CAP_DEFLATE_RAW,
  ])
  assert.equal(corrupted.ok, false)
  const wrong_size = await decode_frame_payload({
    ...encoded.message,
    metadata: { ...encoded.message.metadata, width: 16, height: 16, rects: [{ x: 0, y: 0, w: 16, h: 16 }] },
  }, [CAP_DEFLATE_RAW])
  assert.equal(wrong_size.ok, false)
  assert.ok(wrong_size.errors[0].includes('inflated frame payload'))
})

await test('a negotiated session sends compressed frames and the proxy receives raw pixels', async () => {
  const pair = create_memory_pair()
  const sent = []
  const original_send = pair.a.send
  pair.a.send = (message) => {
    sent.push(message)
    return original_send(message)
  }
  const presents = []
  const client_proxy = create_proxy({
    backend: {
      present: async (request) => {
        presents.push(request)
        return { ok: true, ack: true }
      },
    },
  })
  const server = create_session({
    role: 'server',
    id: 'desktop-a',
    display: ':1',
    connection: pair.a,
    token: TOKEN,
    resolve_token: () => TOKEN,
    policy_for: () => ({ allow_input: false, allow_clipboard: false }),
    source: create_source({
      windows: [META],
      subscribe: async () => ({ ok: true, meta: META }),
    }),
    proxy: create_proxy(),
    input: create_input(),
    clipboard: create_clipboard_service(),
    seen_nonces: new Set(),
  })
  const client = create_session({
    role: 'client',
    id: 'laptop',
    display: ':2',
    connection: pair.b,
    token: TOKEN,
    expected_peer_id: 'desktop-a',
    policy_for: () => ({ allow_input: false, allow_clipboard: false }),
    source: create_source(),
    proxy: client_proxy,
    input: create_input(),
    clipboard: create_clipboard_service(),
    seen_nonces: new Set(),
  })
  const server_ready = wait_ready(server)
  const client_ready = wait_ready(client)
  await Promise.all([server.start(), client.start()])
  await Promise.all([server_ready, client_ready])
  assert.ok((await client_proxy.open({ window: WINDOW, meta: META, peer: 'desktop-a' })).ok)
  assert.ok(client.subscribe(WINDOW).ok)
  assert.ok(await wait_for(() => server.peer.subscriptions.has(WINDOW)))
  assert.ok(await wait_for(() => client.views.length === 1))
  assert.ok(await wait_for(() => sent.every((message) => message.type !== 10)))
  const payload = new Uint8Array(8 * 8 * 4)
  for (let index = 0; index < payload.length; index++) payload[index] = index % 5
  const frame = frame_message({ window: WINDOW, serial: 1, width: 8, height: 8, full: true, payload })
  const result = await server.send_frame_encoded(frame)
  assert.equal(result.ok, true, JSON.stringify(result.errors))
  assert.equal(result.compressed, true)
  const wire_frame = sent.find((message) => message.type === 10)
  assert.ok(wire_frame !== undefined, 'a FRAME reached the transport')
  assert.equal(wire_frame.encoding, ENCODING_DEFLATE_RAW)
  assert.ok(wire_frame.payload.length < payload.length)
  assert.ok(await wait_for(() => presents.length === 1))
  assert.equal(presents[0].metadata.window, WINDOW)
  assert.deepEqual([...presents[0].payload], [...payload])
  assert.ok(await wait_for(() => client.phase === 'ready'))
  await pair.close()
})

await test('dirty tiles split damaged rectangles and readback verification checks pixels', async () => {
  const tiles = tile_rects([{ x: 1, y: 2, w: 5, h: 5 }], 2, 8, 8)
  assert.deepEqual(tiles, [
    { x: 1, y: 2, w: 2, h: 2 },
    { x: 3, y: 2, w: 2, h: 2 },
    { x: 5, y: 2, w: 1, h: 2 },
    { x: 1, y: 4, w: 2, h: 2 },
    { x: 3, y: 4, w: 2, h: 2 },
    { x: 5, y: 4, w: 1, h: 2 },
    { x: 1, y: 6, w: 2, h: 1 },
    { x: 3, y: 6, w: 2, h: 1 },
    { x: 5, y: 6, w: 1, h: 1 },
  ])
  assert.deepEqual(tile_rects([{ x: 0, y: 0, w: 2, h: 2 }], 0, 4, 4), [{ x: 0, y: 0, w: 2, h: 2 }])

  const image_reply = () => {
    const header = new Uint8Array(32)
    header[0] = 1
    header[1] = 24
    const data = new Uint8Array(4)
    data.set([7, 8, 9, 0])
    const out = new Uint8Array(36)
    out.set(header, 0)
    out.set(data, 32)
    return out
  }
  const connection = {
    image_byte_order: 0,
    async roundtrip(packet) {
      if (packet[0] === 73) return image_reply()
      const header = new Uint8Array(40)
      header[0] = 1
      header[1] = 32
      const view = new DataView(header.buffer)
      view.setUint32(8, 0x99, true)
      view.setUint32(12, 0x98, true)
      view.setUint32(16, 1, true)
      view.setUint32(32, 1, true)
      return header
    },
  }
  const verified = await verify_readback(connection, 0x400001, { x: 0, y: 0, w: 1, h: 1 }, { compare: true })
  assert.equal(verified.ok, true)
  assert.equal(verified.bytes, 4)
  const guard = await verify_direct_scanout_guard(
    connection,
    { _NET_WM_BYPASS_COMPOSITOR: 0x99, CARDINAL: 0x98 },
    0x400001,
  )
  assert.equal(guard.ok, true)
  assert.equal(guard.value, 1)
  const missing = await verify_direct_scanout_guard(connection, {}, 0x400001)
  assert.equal(missing.ok, false)
  const short_connection = {
    image_byte_order: 0,
    async roundtrip() {
      const header = new Uint8Array(32)
      header[0] = 1
      header[1] = 24
      return header
    },
  }
  const truncated = await verify_readback(short_connection, 1, { x: 0, y: 0, w: 2, h: 2 })
  assert.ok(truncated instanceof Error)
  assert.ok(truncated.message.includes('truncated') || truncated.message.includes('mismatch'))
})
