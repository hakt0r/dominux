// mesh-service-x — the service wires env display/socket/Xauthority into
// rt:x11 connections, builds real adapters and shuts them down cleanly.

import { assert, test } from 'test:runner'
import { mkdir, remove } from 'rt:io'
import { start_mesh } from '../src/subsystems/mesh/index.js'
import { control_path, control_request } from '../src/mesh/control.js'

const fake_connection = (role) => ({
  role,
  root: 0x7b,
  id_base: 0x400000,
  id_mask: 0x1fffff,
  depth: 24,
  image_byte_order: 0,
  max_request: 65535,
  sent: [],
  closed: false,
  async intern_atoms(names) {
    const out = {}
    names.forEach((name, index) => {
      out[name] = 0x100 + index
    })
    return out
  },
  async send(packet) {
    this.sent.push(packet)
    return packet.length
  },
  async roundtrip() {
    const reply = new Uint8Array(32)
    reply[0] = 1
    return reply
  },
  async pump() {
    return []
  },
  async close() {
    this.closed = true
    return null
  },
})

let counter = 0
const temp_root = async () => {
  const root = `/tmp/dm-mesh-svcx-${Date.now()}-${counter++}`
  await mkdir(root)
  return root
}

await test('start_mesh resolves DISPLAY and XAUTHORITY from ctx env and opens each adapter role', async () => {
  const runtime = await temp_root()
  const requests = []
  const connections = {}
  const handle = await start_mesh({
    runtime,
    env: { DISPLAY: ':7', XAUTHORITY: '/run/auth/user' },
    ready: () => {},
  }, {
    config: { id: 'desktop-a', displays: [':7'], listen: '127.0.0.1:7444', peers: {} },
    manager_options: { listen: false },
    x_connect: async (request) => {
      requests.push(request)
      connections[request.role] = fake_connection(request.role)
      return connections[request.role]
    },
    loop: false,
    runtime,
  })
  assert.ok(!(handle instanceof Error), handle?.message)
  assert.deepEqual(requests.map((request) => request.role), ['source', 'proxy', 'inject', 'clipboard'])
  for (const request of requests) {
    assert.equal(request.display, ':7')
    assert.equal(request.socket, undefined)
    assert.equal(request.xauthority, '/run/auth/user')
    assert.equal(request.env('XAUTHORITY'), '/run/auth/user')
    assert.equal(request.env('DISPLAY'), ':7')
  }
  assert.equal(typeof handle.manager.source.x_source?.list_windows, 'function')
  assert.equal(handle.manager.source.direct_scanout_guard, true)
  assert.ok(handle.manager.proxy.backend !== null)
  assert.equal(typeof handle.manager.input.injected, 'function')
  assert.ok(handle.manager.clipboard.x_clipboard !== null)
  const status = await control_request({
    path: control_path(runtime),
    request: { id: 1, op: 'status' },
  })
  assert.equal(status.ok, true)
  assert.equal(status.node, 'desktop-a')

  await handle.close()
  assert.equal(handle.manager.stopped, true)
  for (const connection of Object.values(connections)) assert.equal(connection.closed, true)
  await remove(runtime, { recursive: true }).catch(() => {})
})

await test('a socket env and mDNS config wire a socket connection and mdns status', async () => {
  const runtime = await temp_root()
  const requests = []
  const mdns_calls = []
  const mdns_adapter = {
    service_type: '_dominux-mesh._tcp.local',
    port: 7444,
    async start() {
      mdns_calls.push('start')
      return { ok: true }
    },
    async stop() {
      mdns_calls.push('stop')
      return { ok: true }
    },
    status: () => ({ enabled: true, running: true, peers: 0, discovered: [] }),
  }
  const handle = await start_mesh({
    runtime,
    env: { DOMINUX_MESH_SOCKET: '/tmp/.X11-unix/X9' },
    ready: () => {},
  }, {
    config: { id: 'desktop-a', displays: [':1'], listen: '127.0.0.1:7444', peers: {}, mdns: true },
    manager_options: { listen: false, mdns: mdns_adapter },
    x_connect: async (request) => {
      requests.push(request)
      return fake_connection(request.role)
    },
    loop: false,
    runtime,
  })
  assert.ok(!(handle instanceof Error), handle?.message)
  assert.equal(requests[0].socket, '/tmp/.X11-unix/X9')
  assert.equal(requests[0].display, undefined)
  const status = await control_request({ path: control_path(runtime), request: { id: 1, op: 'status' } })
  assert.equal(status.ok, true)
  assert.equal(status.mdns.enabled, true)
  assert.equal(status.mdns.running, true)
  await handle.close()
  assert.deepEqual(mdns_calls, ['start', 'stop'])
  await remove(runtime, { recursive: true }).catch(() => {})
})

await test('an unreachable env display fails startup with a clear error', async () => {
  const runtime = await temp_root()
  const handle = await start_mesh({
    runtime,
    env: { DISPLAY: ':7' },
    ready: () => {},
  }, {
    config: { id: 'desktop-a', displays: [':7'], listen: '127.0.0.1:7444', peers: {} },
    manager_options: { listen: false },
    x_connect: async () => new Error('connect refused'),
    loop: false,
    runtime,
  })
  assert.ok(handle instanceof Error)
  assert.ok(handle.message.includes('source'))
  assert.ok(handle.message.includes('connect refused'))
  await remove(runtime, { recursive: true }).catch(() => {})
})
