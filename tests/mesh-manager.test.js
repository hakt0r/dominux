import { assert, test } from 'test:runner'
import { create_manager } from '../src/mesh/manager.js'
import { create_source } from '../src/mesh/source.js'
import { create_input } from '../src/mesh/input.js'
import { encode_token } from '../src/mesh/config.js'
import { frame } from '../src/mesh/protocol.js'

const WINDOW = 'desktop-a/1/0x400001'
const WINDOW_TWO = 'desktop-a/1/0x400002'
const TOKEN = encode_token(Uint8Array.from({ length: 32 }, (_, index) => index + 1))

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const wait_for = async (predicate, timeout_ms = 2000) => {
  const deadline = Date.now() + timeout_ms
  while (Date.now() < deadline) {
    if (predicate()) return true
    await sleep(2)
  }
  return false
}

const meta = (window, title = 'Terminal') => ({
  window,
  title,
  class: ['xterm', 'XTerm'],
  geometry: { x: 0, y: 0, width: 10, height: 10, border: 0 },
  override_redirect: false,
  transient_for: null,
  wm_type: 'normal',
  size_hints: { min_w: 0, min_h: 0, max_w: 0, max_h: 0 },
  parent: null,
})

const peer_config = (address, extra = {}) => ({
  address,
  token: TOKEN,
  allow_clipboard: true,
  allow_input: true,
  ...extra,
})

const full_frame = (serial) =>
  frame({
    window: WINDOW,
    serial,
    width: 10,
    height: 10,
    full: true,
    payload: new Uint8Array(10 * 10 * 4).fill(serial),
  })

await test('share/unshare/list/status work without a listener and host-bound listen is allowed', async () => {
  const source = create_source({ windows: [meta(WINDOW, 'One'), meta(WINDOW_TWO, 'Two')] })
  const manager = create_manager({
    config: { id: 'desktop-a', listen: '127.0.0.1:7444', peers: { laptop: peer_config('127.0.0.1:7444') } },
    source,
    listen: false,
  })
  assert.ok(!(manager instanceof Error), manager?.message)
  const started = await manager.start()
  assert.equal(started.ok, true)
  assert.equal(started.address, null)
  const missing = await manager.share({ window: '0xdeadbeef' })
  assert.equal(missing.ok, false)
  const blocked = await manager.share({ window: '0x400001', peers: ['ghost'] })
  assert.equal(blocked.ok, false)
  assert.ok(blocked.errors[0].includes('unknown peer'))
  const empty = await manager.share({ window: '0x400001', peers: [] })
  assert.equal(empty.ok, false)
  const shared = await manager.share({ window: '0x400001', peers: ['laptop'] })
  assert.ok(shared.ok)
  assert.equal(shared.window, WINDOW)
  assert.deepEqual(shared.peers, ['laptop'])
  const listed = await manager.list()
  assert.equal(listed.windows.length, 2)
  const one = listed.windows.find((item) => item.window === WINDOW)
  assert.equal(one.shared, true)
  assert.deepEqual(one.share_peers, ['laptop'])
  assert.equal(listed.shares.length, 1)
  assert.equal(listed.peers[0].id, 'laptop')
  assert.equal(listed.peers[0].connected, false)
  const all = await manager.share({ window: WINDOW_TWO })
  assert.ok(all.ok)
  assert.equal(all.peers, null)
  const status = manager.status()
  assert.equal(status.service, 'mesh')
  assert.equal(status.node, 'desktop-a')
  assert.equal(status.bound, false)
  assert.equal(status.shares, 2)
  assert.equal(manager.log({ limit: 2 }).events.length, 2)
  assert.ok(manager.log().events.some((event) => event.kind === 'share'))
  const unshared = await manager.unshare({ window: '0x400001' })
  assert.ok(unshared.ok)
  assert.equal((await manager.list()).shares.length, 1)
  assert.equal((await manager.unshare({ window: '0x400001' })).ok, false)
  await manager.stop()
  assert.equal(manager.stopped, true)

  const host_bound = create_manager({
    config: { id: 'desktop-a', listen: '0.0.0.0:7444', peers: {} },
    source,
    port: 0,
  })
  assert.ok(!(host_bound instanceof Error))
  const opened = await host_bound.start()
  assert.ok(opened.ok, JSON.stringify(opened.errors ?? opened.message))
  assert.equal(opened.host, '0.0.0.0')
  assert.ok(opened.port > 0)
  const policy = host_bound.status().policy
  assert.equal(policy.loopback, false)
  assert.equal(policy.wildcard, true)
  assert.ok(policy.warnings.length > 0)
  await host_bound.stop()
})

await test('two managers over loopback handshake, share, open, frame, ack, input and move', async () => {
  const subscribe_a = []
  const subscribe_c = []
  const sourceA = create_source({
    windows: [meta(WINDOW)],
    subscribe: async (request) => {
      subscribe_a.push(request)
      return { ok: true, meta: meta(WINDOW) }
    },
  })
  const sourceC = create_source({
    windows: [meta(WINDOW)],
    subscribe: async (request) => {
      subscribe_c.push(request)
      return { ok: true, meta: meta(WINDOW) }
    },
  })
  const inputA = create_input()
  const managerA = create_manager({
    config: { id: 'desktop-a', listen: '127.0.0.1:7444', peers: { laptop: peer_config('127.0.0.1:1') } },
    source: sourceA,
    input: inputA,
    port: 0,
    connect_timeout_ms: 1500,
  })
  const startedA = await managerA.start()
  assert.ok(startedA.ok, JSON.stringify(startedA.errors ?? startedA.message))
  const portA = startedA.port
  assert.ok(portA > 0)
  const managerC = create_manager({
    config: { id: 'tablet', listen: '127.0.0.1:7444', peers: { laptop: peer_config('127.0.0.1:1') } },
    source: sourceC,
    port: 0,
    connect_timeout_ms: 1500,
  })
  const startedC = await managerC.start()
  assert.ok(startedC.ok, JSON.stringify(startedC.errors ?? startedC.message))
  const portC = startedC.port
  const managerB = create_manager({
    config: {
      id: 'laptop',
      listen: '127.0.0.1:7444',
      peers: { 'desktop-a': peer_config(`127.0.0.1:${portA}`), tablet: peer_config(`127.0.0.1:${portC}`) },
    },
    source: create_source(),
    listen: false,
    connect_timeout_ms: 1500,
  })
  assert.ok(await managerB.start())
  try {
    assert.ok((await managerA.share({ window: WINDOW, peers: ['laptop'] })).ok)
    assert.ok((await managerC.share({ window: WINDOW, peers: ['laptop'] })).ok)
    const opened = await managerB.open({ peer: 'desktop-a', window: WINDOW })
    assert.ok(opened.ok, JSON.stringify(opened.errors))
    assert.equal(opened.peer, 'desktop-a')
    assert.ok(await wait_for(() => subscribe_a.length === 1))
    assert.equal(subscribe_a[0].peer, 'laptop')
    const sessionA = managerA.session_for('laptop')
    assert.ok(sessionA !== null && sessionA.phase === 'ready')
    const sessionB = managerB.session_for('desktop-a')
    assert.ok(sessionB !== null && sessionB.phase === 'ready')
    assert.ok(await wait_for(() => sessionA.peer.subscriptions.has(WINDOW)))
    assert.equal(sessionA.send_frame(full_frame(1)).sent, true)
    assert.ok(await wait_for(() => managerB.proxy.get(WINDOW)?.frames === 1))
    assert.ok(await wait_for(() => sessionA.peer.subscriptions.get(WINDOW)?.lastAckSerial === 1))
    const input = sessionB.send_input({ kind: 'motion', window: WINDOW, x: 3, y: 4 })
    assert.ok(input.ok, JSON.stringify(input.errors))
    assert.ok(await wait_for(() => inputA.injected().length === 1))
    assert.equal(inputA.injected()[0].x, 3)

    const listedB = await managerB.list()
    assert.deepEqual(listedB.views, [{ window: WINDOW, peer: 'desktop-a' }])
    assert.ok(listedB.peers.some((peer) => peer.id === 'desktop-a' && peer.connected === true))
    const noop = await managerB.move({ window: WINDOW, to: 'desktop-a' })
    assert.ok(noop.ok)
    assert.equal(noop.moved, false)
    const moved = await managerB.move({ window: WINDOW, to: 'tablet' })
    assert.ok(moved.ok, JSON.stringify(moved.errors))
    assert.equal(moved.from, 'desktop-a')
    assert.equal(moved.to, 'tablet')
    assert.ok(await wait_for(() => subscribe_c.length === 1))
    assert.equal(subscribe_c[0].peer, 'laptop')
    assert.deepEqual((await managerB.list()).views, [{ window: WINDOW, peer: 'tablet' }])
    assert.ok(await wait_for(() => !sessionA.peer.subscriptions.has(WINDOW)))
    const ghost_move = await managerB.move({ window: WINDOW, to: 'ghost' })
    assert.equal(ghost_move.ok, false)
    assert.ok(ghost_move.errors[0].includes('unknown peer'))
    assert.deepEqual(
      (await managerB.list()).views,
      [{ window: WINDOW, peer: 'tablet' }],
      'a failed retarget keeps the view',
    )
    assert.equal((await managerB.move({ window: 'desktop-a/1/0x999', to: 'tablet' })).ok, false)
    const missing = await managerB.open({ peer: 'ghost', window: WINDOW })
    assert.equal(missing.ok, false)
  } finally {
    await managerB.stop()
    await managerA.stop()
    await managerC.stop()
  }
})
