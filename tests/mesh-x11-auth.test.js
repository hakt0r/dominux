// mesh-x11-auth — MIT-MAGIC-COOKIE setup auth, explicit failures, display
// resolution from the service env and event stashing across roundtrips.

import { assert, test } from 'test:runner'
import { SETUP_PREFIX_BYTES, setup_request, u16_at } from 'rt:x11/wire.js'
import { cookie_from_xauthority, load_auth, roundtrip } from 'rt:x11'
import { open_x_connections, resolve_x_endpoint, resolve_xauthority } from '../src/mesh/connect.js'
import { prepare_x_adapters, service_x_env, should_open_x } from '../src/mesh/service.js'
import { authority_entry, COOKIE_NAME, encode_entry } from '../tools/dm/xauth.js'

const COOKIE = Uint8Array.from({ length: 16 }, (_, index) => index + 1)
const authority_bytes = (display = ':1', cookie = COOKIE) =>
  encode_entry(authority_entry({ address: 'host', display, name: COOKIE_NAME, data: cookie }))

await test('setup_request carries the MIT-MAGIC-COOKIE-1 name and cookie bytes', () => {
  const auth = { name: COOKIE_NAME, data: COOKIE }
  const packet = setup_request(auth)
  assert.equal(packet[0], 0x6c)
  assert.equal(u16_at(packet, 2), 11)
  assert.equal(u16_at(packet, 6), COOKIE_NAME.length)
  assert.equal(u16_at(packet, 8), COOKIE.length)
  assert.equal(new TextDecoder().decode(packet.subarray(12, 12 + COOKIE_NAME.length)), COOKIE_NAME)
  const data_at = 12 + COOKIE_NAME.length + ((4 - (COOKIE_NAME.length % 4)) % 4)
  assert.deepEqual([...packet.subarray(data_at, data_at + COOKIE.length)], [...COOKIE])
  const anonymous = setup_request(null)
  assert.equal(anonymous.length, 12)
  assert.equal(u16_at(anonymous, 6), 0)
  assert.equal(u16_at(anonymous, 8), 0)
})

await test('load_auth reads Xauthority for a display and refuses explicit bad auth', async () => {
  const bytes = authority_bytes(':2')
  const read_file = async (path) => {
    assert.equal(path, '/run/auth/user')
    return bytes
  }
  const found = await load_auth({
    display: ':2',
    xauthority: '/run/auth/user',
    read_file,
    env: () => undefined,
  })
  assert.ok(!(found instanceof Error), found?.message)
  assert.equal(found.name, COOKIE_NAME)
  assert.deepEqual([...found.data], [...COOKIE])
  const other_display = await load_auth({
    display: ':3',
    xauthority: '/run/auth/user',
    read_file,
    env: () => undefined,
  })
  assert.ok(other_display instanceof Error)
  assert.ok(other_display.message.includes('no MIT-MAGIC-COOKIE-1'))
  const requested = await load_auth({
    display: ':2',
    read_file,
    env: (key) => (key === 'XAUTHORITY' ? '/run/auth/user' : undefined),
  })
  assert.equal(requested instanceof Error, false)
  const missing_file = await load_auth({
    display: ':2',
    xauthority: '/run/missing',
    read_file: async () => {
      throw new Error('ENOENT')
    },
    env: () => undefined,
  })
  assert.ok(missing_file instanceof Error)
  assert.ok(missing_file.message.includes('cannot read Xauthority'))
  const invalid = await load_auth({
    auth: { name: 'MIT-MAGIC-COOKIE-1', data: new Uint8Array(0) },
    env: () => undefined,
  })
  assert.ok(invalid instanceof Error)
  const required = await load_auth({
    env: () => undefined,
    read_file: async () => new Error('missing'),
    require_auth: true,
  })
  assert.ok(required instanceof Error)
  const no_auth = await load_auth({ auth: null, env: () => undefined })
  assert.equal(no_auth, null)
  const from_socket = cookie_from_xauthority(authority_bytes(':7'), null, '/tmp/.X11-unix/X7')
  assert.deepEqual([...from_socket.data], [...COOKIE])
})

await test('resolve_x_endpoint prefers the session env and resolves XAUTHORITY', () => {
  const env = {
    DISPLAY: ':4',
    DOMINUX_DISPLAY: '/run/dominux/seats/seat0/display.json',
    XAUTHORITY: '/run/auth/user',
  }
  const endpoint = resolve_x_endpoint({ env, config: { displays: [':1'] } })
  assert.equal(endpoint.source, 'env')
  assert.equal(endpoint.display, ':4')
  assert.equal(endpoint.socket, null)
  assert.equal(resolve_xauthority({ env }), '/run/auth/user')
  const socket_env = { DOMINUX_MESH_SOCKET: '/tmp/.X11-unix/X9' }
  const socket_endpoint = resolve_x_endpoint({ env: socket_env, config: { displays: [':1'] } })
  assert.equal(socket_endpoint.source, 'env')
  assert.equal(socket_endpoint.socket, '/tmp/.X11-unix/X9')
  const dominux_display = resolve_x_endpoint({ env: { DOMINUX_DISPLAY: ':5' }, config: { displays: [':1'] } })
  assert.equal(dominux_display.display, ':5')
  const dominux_socket = resolve_x_endpoint({
    env: { DOMINUX_DISPLAY: '/tmp/.X11-unix/X6' },
    config: { displays: [':1'] },
  })
  assert.equal(dominux_socket.socket, '/tmp/.X11-unix/X6')
  const config_only = resolve_x_endpoint({ env: {}, config: { displays: [':2'] } })
  assert.equal(config_only.source, 'config')
  assert.equal(config_only.display, ':2')
  const explicit = resolve_x_endpoint({ env, socket: '/tmp/.X11-unix/X8', config: { displays: [':1'] } })
  assert.equal(explicit.source, 'option')
  assert.equal(explicit.socket, '/tmp/.X11-unix/X8')
})

await test('service x env stays quiet without session env and opens injected connections', async () => {
  const config = { displays: [':1'] }
  assert.equal(should_open_x({}, {}, config), false, 'ambient DISPLAY is ignored without a worker/service env')
  assert.equal(should_open_x({ env: { DISPLAY: ':9' } }, {}, config), true)
  assert.equal(should_open_x({ env: { DOMINUX_SERVICE: 'mesh' } }, {}, config), true)
  assert.equal(should_open_x({}, { connect_x: false }, config), false)
  assert.equal(should_open_x({}, { display: ':3' }, config), true)
  assert.equal(service_x_env({ env: { DISPLAY: ':2' } }, {})('DISPLAY'), ':2')

  const calls = []
  const connections = {
    source: {
      send: async () => 1,
      roundtrip: async () => new Uint8Array(32),
      close: async () => {
        calls.push('close-source')
      },
    },
    proxy: {
      send: async () => 1,
      roundtrip: async () => new Uint8Array(32),
      close: async () => {
        calls.push('close-proxy')
      },
    },
    inject: {
      send: async () => 1,
      roundtrip: async () => new Uint8Array(32),
      close: async () => {
        calls.push('close-inject')
      },
    },
  }
  const prepared = await prepare_x_adapters({
    ctx: {},
    options: {
      x_connections: connections,
      x_clipboard_options: { window: 0x401000, create_window: false },
      env: { DISPLAY: ':9' },
    },
    config,
    manager_options: {
      clipboard: { on_offer: () => ({ ok: true }), on_request: () => ({ ok: true }), on_data: () => ({ ok: true }) },
    },
  })
  assert.ok(!(prepared instanceof Error), prepared?.message)
  assert.equal(prepared.manager_options.source_connection, connections.source)
  assert.equal(prepared.manager_options.proxy_connection, connections.proxy)
  assert.equal(prepared.manager_options.inject_connection, connections.inject)
  // clipboard role was skipped because an explicit clipboard service was supplied.
  assert.equal(prepared.roles.includes('clipboard'), false)
  await prepared.x.close()
  assert.deepEqual(calls.sort(), ['close-inject', 'close-proxy', 'close-source'])

  const opened_calls = []
  const opened = await open_x_connections({
    x_connect: (request) => {
      opened_calls.push(request.role)
      return {
        send: async () => 1,
        roundtrip: async () => new Uint8Array(32),
        close: async () => {},
      }
    },
    env: { DISPLAY: ':3', XAUTHORITY: '/run/auth/user' },
    config,
    roles: ['source', 'proxy'],
  })
  assert.ok(!(opened instanceof Error), opened?.message)
  assert.deepEqual(opened_calls, ['source', 'proxy'])
  assert.equal(opened.endpoint.display, ':3')
  assert.equal(opened.xauthority, '/run/auth/user')
  await opened.close()
})

await test('x connection preparation needs no native shim for any role', async () => {
  const requests = []
  let loads = 0
  const result = await prepare_x_adapters({
    ctx: {},
    options: {
      env: { DISPLAY: ':5' },
      load_shim: async () => {
        loads += 1
        return { marker: 'native-shim' }
      },
      x_connect: async (request) => {
        requests.push(request)
        return {
          send: async () => 1,
          roundtrip: async () => new Uint8Array(32),
          close: async () => {},
        }
      },
    },
    config: { displays: [':5'] },
    manager_options: {
      clipboard: { on_offer: () => ({ ok: true }), on_request: () => ({ ok: true }), on_data: () => ({ ok: true }) },
    },
  })
  assert.ok(!(result instanceof Error), result?.message)
  assert.deepEqual(requests.map((request) => request.role), ['source', 'proxy', 'inject'])
  for (const request of requests) assert.equal(Object.hasOwn(request, 'shim'), false, 'no shim is plumbed into x11')
  assert.equal(loads, 0, 'the transport does not load the native shim')
  await result.x.close()

  const clipboard_requests = []
  const shared_loads = []
  const opened = await open_x_connections({
    env: { DISPLAY: ':5' },
    roles: ['clipboard'],
    load_shim: async () => {
      shared_loads.push('load')
      return { marker: 'native-shim' }
    },
    x_connect: async (request) => {
      clipboard_requests.push(request)
      return { send: async () => 1, roundtrip: async () => new Uint8Array(32), close: async () => {} }
    },
  })
  assert.ok(!(opened instanceof Error), opened?.message)
  assert.equal(Object.hasOwn(clipboard_requests[0], 'shim'), false)
  assert.equal(shared_loads.length, 0)
  await opened.close()
})

await test('roundtrip stashes events seen while waiting for a reply', async () => {
  const fake_channel = () => {
    const packets = [
      Uint8Array.from([2, 1, 0, 0]),
      Uint8Array.from([1, 0, 0, 0]),
    ]
    const stashed = []
    return {
      stashed,
      async send() {},
      async read_packet() {
        return packets.shift()
      },
      stash(packet) {
        stashed.push(packet)
      },
    }
  }
  const channel = fake_channel()
  const reply = await roundtrip(channel, Uint8Array.of(99))
  assert.equal(reply[0], 1)
  assert.equal(channel.stashed.length, 1)
  assert.equal(channel.stashed[0][0], 2)
  assert.equal(SETUP_PREFIX_BYTES, 8)
})
