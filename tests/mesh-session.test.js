import { assert, test } from 'test:runner'
import { create_session } from '../src/mesh/session.js'
import { create_memory_pair } from '../src/mesh/transport.js'
import { create_source } from '../src/mesh/source.js'
import { create_proxy } from '../src/mesh/proxy.js'
import { create_input } from '../src/mesh/input.js'
import { create_clipboard_service } from '../src/mesh/clipboard-service.js'
import { frame, hello, parse_message } from '../src/mesh/protocol.js'
import { create_accumulator, encode_frame } from '../src/mesh/wire.js'

const WINDOW = 'desktop-a/1/0x400001'
const WINDOW_META = {
  window: WINDOW,
  title: 'Terminal',
  class: ['xterm', 'XTerm'],
  geometry: { x: 0, y: 0, width: 10, height: 10, border: 0 },
  override_redirect: false,
  transient_for: null,
  wm_type: 'normal',
  size_hints: { min_w: 0, min_h: 0, max_w: 0, max_h: 0 },
  parent: null,
}
const TOKEN = Uint8Array.from({ length: 32 }, (_, index) => index + 1)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const wait_ready = (session, timeout_ms = 1000) =>
  new Promise((resolve, reject) => {
    if (session.phase === 'ready') return resolve(session)
    if (session.phase === 'failed' || session.closed) return reject(new Error(session.last_error ?? 'session failed'))
    let timer = null
    let offs = []
    const finish = (error) => {
      clearTimeout(timer)
      for (const off of offs) off()
      if (error) reject(error)
      else resolve(session)
    }
    timer = setTimeout(() => finish(new Error('timed out waiting for ready')), timeout_ms)
    offs = [
      session.on('ready', () => finish()),
      session.on('error', (info) => {
        if (session.phase === 'failed') finish(new Error(session.last_error ?? info?.errors?.[0] ?? 'failed'))
      }),
      session.on('close', (info) => finish(new Error(session.last_error ?? `closed: ${info?.reason ?? 'closed'}`))),
    ]
  })

const wait_event = (session, event, timeout_ms = 1000) =>
  new Promise((resolve, reject) => {
    let timer = null
    let off = null
    const finish = (error, value) => {
      clearTimeout(timer)
      if (off !== null) off()
      if (error) reject(error)
      else resolve(value)
    }
    timer = setTimeout(() => finish(new Error(`timed out waiting for ${event}`)), timeout_ms)
    off = session.on(event, (value) => finish(null, value))
  })

const wait_for = async (predicate, timeout_ms = 1000) => {
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    if (predicate()) return true
    await sleep(2)
  }
  return false
}

const full_frame = (serial) =>
  frame({
    window: WINDOW,
    serial,
    width: 10,
    height: 10,
    format: 'bgra8888',
    full: true,
    payload: new Uint8Array(10 * 10 * 4).fill(serial),
  })

const make_fixture = (options = {}) => {
  const pair = options.pair ?? create_memory_pair()
  const token = options.token ?? TOKEN
  const subscribe_requests = []
  const server_source = options.server_source ?? create_source({
    windows: [WINDOW_META],
    subscribe: async (request) => {
      subscribe_requests.push(request)
      return { ok: true, meta: WINDOW_META }
    },
  })
  const server_input = options.server_input ?? create_input()
  const server_proxy = create_proxy()
  const client_proxy = create_proxy()
  const server_clipboard = create_clipboard_service()
  const client_clipboard = create_clipboard_service()
  const server = create_session({
    role: 'server',
    id: 'desktop-a',
    display: ':1',
    connection: pair.a,
    token,
    resolve_token: options.resolve_token ?? ((peer_id) => (peer_id === 'laptop' ? token : null)),
    policy_for: options.server_policy ?? (() => ({ allow_input: true, allow_clipboard: true })),
    source: server_source,
    proxy: server_proxy,
    input: server_input,
    clipboard: server_clipboard,
    seen_nonces: new Set(),
  })
  const client = create_session({
    role: 'client',
    id: 'laptop',
    display: ':2',
    connection: pair.b,
    token: options.client_token ?? token,
    expected_peer_id: options.expected_peer_id ?? 'desktop-a',
    policy_for: options.client_policy ?? (() => ({ allow_input: true, allow_clipboard: true })),
    source: options.client_source ?? create_source(),
    proxy: client_proxy,
    input: create_input(),
    clipboard: client_clipboard,
    seen_nonces: new Set(),
  })
  const start = async () => {
    assert.ok(!(server instanceof Error), server?.message)
    assert.ok(!(client instanceof Error), client?.message)
    const server_ready = wait_ready(server)
    const client_ready = wait_ready(client)
    const results = await Promise.all([server.start(), client.start()])
    for (const result of results) assert.ok(result.ok, JSON.stringify(result.errors))
    await Promise.all([server_ready, client_ready])
  }
  return {
    pair,
    token,
    server,
    client,
    server_source,
    server_input,
    server_proxy,
    client_proxy,
    server_clipboard,
    client_clipboard,
    subscribe_requests,
    start,
  }
}

await test('two sessions handshake, negotiate caps and exchange window lists', async () => {
  const fixture = make_fixture()
  const server_list = wait_event(fixture.server, 'window_list')
  const client_list = wait_event(fixture.client, 'window_list')
  await fixture.start()
  assert.equal(fixture.server.phase, 'ready')
  assert.equal(fixture.client.phase, 'ready')
  assert.equal(fixture.server.peer.id, 'laptop')
  assert.equal(fixture.client.peer.id, 'desktop-a')
  assert.deepEqual(fixture.client.caps, ['dirty', 'deflate-raw', 'clipboard'])
  assert.deepEqual(fixture.server.caps, ['dirty', 'deflate-raw', 'clipboard'])
  const at_server = await server_list
  assert.equal(at_server.peer, 'laptop')
  assert.deepEqual(at_server.windows, [])
  const at_client = await client_list
  assert.equal(at_client.peer, 'desktop-a')
  assert.equal(at_client.windows.length, 1)
  assert.equal(at_client.windows[0].window, WINDOW)
  assert.equal(fixture.client.remote_windows.length, 1)
  await fixture.pair.close()
  assert.ok(await wait_for(() => fixture.server.closed && fixture.client.closed))
})

await test('subscribe routes to source and frames flow with paint ack backpressure', async () => {
  const fixture = make_fixture()
  const subscribed = wait_event(fixture.server, 'subscribe')
  await fixture.start()
  await fixture.client_proxy.open({ window: WINDOW, meta: WINDOW_META, peer: 'desktop-a' })
  const sub_result = fixture.client.subscribe(WINDOW, { mode: 'mirror' })
  assert.ok(sub_result.ok, JSON.stringify(sub_result.errors))
  const request = await subscribed
  assert.equal(request.window, WINDOW)
  assert.equal(request.peer, 'laptop')
  assert.equal(fixture.subscribe_requests.length, 1)
  assert.equal(fixture.subscribe_requests[0].peer, 'laptop')
  assert.ok(fixture.server.peer.subscriptions.has(WINDOW))
  assert.equal(fixture.server.send_frame(full_frame(1)).sent, true)
  const frames = []
  fixture.client.on('frame', (info) => frames.push(info))
  const acks = []
  fixture.server.on('ack', (info) => acks.push(info))
  assert.ok(await wait_for(() => acks.length >= 1 && frames.length >= 1))
  assert.equal(frames[0].frame.metadata.serial, 1)
  assert.equal(fixture.client_proxy.get(WINDOW).frames, 1)
  assert.equal(acks[0].ok, true)
  assert.equal(acks[0].serial, 1)
  assert.equal(fixture.server.peer.subscriptions.get(WINDOW).outstanding, null)

  assert.equal(fixture.server.send_frame(full_frame(2)).sent, true)
  const coalesced = fixture.server.send_frame(full_frame(3))
  assert.equal(coalesced.ok, true)
  assert.equal(coalesced.sent, false)
  assert.equal(coalesced.coalesced, true)
  assert.ok(await wait_for(() => acks.some((ack) => ack.ok && ack.sent === true && ack.serial === 3)))
  assert.ok(await wait_for(() => frames.some((item) => item.frame.metadata.serial === 3)))
  assert.ok(fixture.server.peer.subscriptions.has(WINDOW))
  const unsub_event = wait_event(fixture.server, 'unsubscribe')
  const unsubscribe = fixture.client.unsubscribe(WINDOW)
  assert.ok(unsubscribe.ok)
  assert.equal(fixture.client.views.length, 0)
  const unsubscribed = await unsub_event
  assert.equal(unsubscribed.window, WINDOW)
  assert.equal(fixture.server.peer.subscriptions.has(WINDOW), false)
  await fixture.pair.close()
})

await test('input is injected for shared windows and rejected when removed', async () => {
  const fixture = make_fixture()
  const subscribed = wait_event(fixture.server, 'subscribe')
  await fixture.start()
  fixture.client.subscribe(WINDOW)
  await subscribed
  const injected = wait_event(fixture.server, 'input')
  const result = fixture.client.send_input({ kind: 'motion', window: WINDOW, x: 4, y: 5 })
  assert.ok(result.ok, JSON.stringify(result.errors))
  const input_event = await injected
  assert.equal(input_event.metadata.x, 4)
  assert.equal(fixture.server_input.injected().length, 1)
  assert.equal(fixture.server_input.injected()[0].y, 5)

  const rejected = wait_event(fixture.server, 'input_rejected')
  fixture.server_source.set_windows([])
  const send = fixture.client.send_input({ kind: 'button', window: WINDOW, button: 1, pressed: true })
  assert.ok(send.ok)
  const info = await rejected
  assert.ok(info.errors[0].includes('input rejected'))
  assert.equal(fixture.server_input.injected().length, 1)
  await fixture.pair.close()
})

await test('input is rejected when peer allow_input is false', async () => {
  const fixture = make_fixture({ server_policy: () => ({ allow_input: false, allow_clipboard: true }) })
  const subscribed = wait_event(fixture.server, 'subscribe')
  await fixture.start()
  fixture.client.subscribe(WINDOW)
  await subscribed
  const rejected = wait_event(fixture.server, 'input_rejected')
  fixture.client.send_input({ kind: 'key', window: WINDOW, keysym: 0x61, pressed: true })
  const info = await rejected
  assert.ok(info.errors[0].includes('input rejected'))
  assert.equal(fixture.server_input.injected().length, 0)
  await fixture.pair.close()
})

await test('clipboard data and requests relay only with clipboard opt-in', async () => {
  const fixture = make_fixture()
  await fixture.start()
  const server_offer = wait_event(fixture.server, 'clipboard')
  fixture.client.send_clipboard_offer({ selection: 'CLIPBOARD', mimes: ['UTF8_STRING'] })
  const offer = await server_offer
  assert.equal(offer.kind, 'CLIPBOARD_OFFER')
  assert.deepEqual(fixture.server_clipboard.offers().CLIPBOARD, ['UTF8_STRING'])

  fixture.server_clipboard.set_local_text({ selection: 'CLIPBOARD', mime: 'UTF8_STRING', text: 'from-a' })
  const client_data = wait_event(fixture.client, 'clipboard')
  fixture.client.send_clipboard_request({ selection: 'CLIPBOARD', mime: 'UTF8_STRING' })
  const data_event = await client_data
  assert.equal(data_event.kind, 'CLIPBOARD_DATA')
  assert.equal(fixture.client_clipboard.text('CLIPBOARD'), 'from-a')

  fixture.client_clipboard.set_local_text({ selection: 'CLIPBOARD', mime: 'UTF8_STRING', text: 'from-b' })
  fixture.client.send_clipboard_data({ selection: 'CLIPBOARD', mime: 'UTF8_STRING', data: 'from-b' })
  assert.ok(await wait_for(() => fixture.server_clipboard.text('CLIPBOARD') === 'from-b'))
  await fixture.pair.close()
})

await test('clipboard messages are rejected when allow_clipboard is false', async () => {
  const fixture = make_fixture({ server_policy: () => ({ allow_input: false, allow_clipboard: false }) })
  await fixture.start()
  const rejected = wait_event(fixture.server, 'rejected')
  const result = fixture.client.send_clipboard_offer({ selection: 'CLIPBOARD', mimes: ['UTF8_STRING'] })
  assert.ok(result.ok)
  const info = await rejected
  assert.equal(info.kind, 'clipboard')
  assert.deepEqual(fixture.server_clipboard.offers(), {})
  await fixture.pair.close()
})

await test('ping gets pong and protocol errors after handshake are rejected', async () => {
  const fixture = make_fixture()
  await fixture.start()
  const pinged = wait_event(fixture.server, 'ping')
  const ponged = wait_event(fixture.client, 'pong')
  fixture.client.ping(7)
  assert.equal((await pinged).id, 7)
  assert.equal((await ponged).id, 7)

  const rejected = wait_event(fixture.client, 'rejected')
  const encoded = encode_frame({ type: 99, metadata: {} })
  assert.ok(encoded.ok)
  assert.equal(fixture.pair.a.send({ type: 99, metadata: {} }), null)
  const info = await rejected
  assert.equal(info.kind, 'message')
  assert.ok(info.errors[0].includes('unknown message type'))
  await fixture.pair.close()
})

await test('bad token and unknown peer fail the handshake and close', async () => {
  const wrong = make_fixture({ client_token: Uint8Array.from({ length: 32 }, () => 9) })
  await Promise.all([wrong.server.start(), wrong.client.start()])
  assert.ok(await wait_for(() => wrong.client.phase === 'failed' && wrong.server.phase === 'failed'))
  assert.ok(wrong.client.last_error.includes('proof rejected') || wrong.client.last_error.includes('handshake'))
  assert.equal(wrong.server.phase, 'failed')
  assert.ok(await wait_for(() => wrong.pair.a.closed && wrong.pair.b.closed))

  const unknown = make_fixture({ resolve_token: () => null })
  await Promise.all([unknown.server.start(), unknown.client.start()])
  assert.ok(await wait_for(() => unknown.server.phase === 'failed'))
  assert.ok(unknown.server.last_error.includes('unknown peer laptop'))
  assert.ok(await wait_for(() => unknown.client.phase === 'failed' || unknown.client.closed))
})

await test('reset clears views and re-runs the handshake on the same connection', async () => {
  const fixture = make_fixture()
  const subscribed = wait_event(fixture.server, 'subscribe')
  await fixture.start()
  fixture.client.subscribe(WINDOW)
  await subscribed
  assert.equal(fixture.client.views.length, 1)
  assert.ok(fixture.server.peer.subscriptions.has(WINDOW))

  const server_ready = wait_event(fixture.server, 'ready')
  const client_ready = wait_event(fixture.client, 'ready')
  const server_reset = fixture.server.reset()
  const client_reset = fixture.client.reset()
  assert.ok((await server_reset).ok)
  assert.ok((await client_reset).ok)
  await Promise.all([server_ready, client_ready])
  assert.equal(fixture.server.phase, 'ready')
  assert.equal(fixture.client.phase, 'ready')
  assert.equal(fixture.client.views.length, 0)
  assert.deepEqual(fixture.server.peer.subscriptions.size, 0)
  assert.equal(fixture.client.peer.id, 'desktop-a')
  await fixture.pair.close()
})

await test('session exposes snapshots and validates connect inputs', async () => {
  assert.ok(create_session({ role: 'client' }) instanceof Error)
  const fixture = make_fixture()
  await fixture.start()
  const snapshot = fixture.client.snapshot()
  assert.equal(snapshot.role, 'client')
  assert.equal(snapshot.phase, 'ready')
  assert.equal(snapshot.peer.id, 'desktop-a')
  assert.deepEqual(snapshot.caps, ['dirty', 'deflate-raw', 'clipboard'])
  assert.ok(fixture.client.send_input({ kind: 'motion', window: WINDOW, x: 0, y: 0 }).ok === false)
  assert.equal(fixture.client.send_ack(WINDOW, -1).ok, false)
  await fixture.client.close()
  assert.equal(fixture.client.closed, true)
  await fixture.pair.close()
})

await test('a WINDOW remove closes the proxy and drops the view and remote metadata', async () => {
  const fixture = make_fixture()
  await fixture.start()
  await fixture.client_proxy.open({ window: WINDOW, meta: WINDOW_META, peer: 'desktop-a' })
  const subscribed = wait_event(fixture.server, 'subscribe')
  assert.ok(fixture.client.subscribe(WINDOW).ok)
  await subscribed
  const seen = []
  fixture.client.on('window', (info) => seen.push(info))
  const sent = fixture.server.send_window_update('remove', WINDOW_META)
  assert.ok(sent.ok, JSON.stringify(sent.errors))
  assert.ok(await wait_for(() => seen.some((info) => info.action === 'remove')))
  assert.equal(fixture.client_proxy.get(WINDOW), null)
  assert.equal(fixture.client.remote_windows.length, 0)
  assert.equal(fixture.client.views.length, 0)
  await fixture.pair.close()
})

await test('wire accumulator still yields parsed protocol messages for the session', async () => {
  const accumulator = create_accumulator()
  const hello_message = hello({ id: 'desktop-a', display: ':1', nonce: 'n', caps: ['dirty'] })
  const encoded = encode_frame(hello_message).bytes
  const pushed = accumulator.push(encoded)
  assert.ok(pushed.ok)
  assert.equal(pushed.frames.length, 1)
  const parsed = parse_message(pushed.frames[0])
  assert.ok(parsed.ok)
  assert.equal(parsed.message.type, hello_message.type)
})
