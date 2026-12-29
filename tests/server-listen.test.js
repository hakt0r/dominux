import { assert, test } from 'test:runner'
import { remove } from 'rt:io'
import { bind_tcp, listener_name, tcp_host_of, tcp_port_of } from '../src/server/listen.js'
import { prepare_listeners } from '../src/server/loop.js'

const the_error = (error) => error

const mock_shim = (options = {}) => {
  const calls = { socket: [], bind_tcp: [], bind_tcp_host: [], listen: [] }
  const shim = {
    socket_tcp: async () => calls.socket.push(7) && (options.socket ?? 7),
    bind_tcp: async (fd, port) => {
      calls.bind_tcp.push({ fd, port })
      return options.bind ?? 0
    },
    bind_tcp_host: async (fd, host, port) => {
      calls.bind_tcp_host.push({ fd, host, port })
      return options.bind ?? 0
    },
    listen: async (fd, backlog) => {
      calls.listen.push({ fd, backlog })
      return 0
    },
    errno: async () => 13,
    strerror: async (err) => `errno-${err}`,
  }
  return { shim, calls }
}

const capture_log = () => {
  const records = []
  const log = { info: (scope, message, extra) => records.push({ scope, message, extra }), debug: () => {} }
  return { log, records }
}

await test('a configured TCP host is passed to bind_tcp_host and named in status', async () => {
  const { shim, calls } = mock_shim()
  const { log, records } = capture_log()
  const bound = await bind_tcp(shim, '100.64.0.7', 6010, log)
  assert.deepEqual(bound, { fd: 7, host: '100.64.0.7', port: 6010, name: '100.64.0.7:6010' })
  assert.deepEqual(calls.bind_tcp_host, [{ fd: 7, host: '100.64.0.7', port: 6010 }])
  assert.equal(calls.bind_tcp.length, 0, 'legacy wildcard bind is not used when a host is set')
  assert.deepEqual(records, [{
    scope: 'server',
    message: 'listening',
    extra: { transport: 'tcp', host: '100.64.0.7', port: 6010, name: '100.64.0.7:6010' },
  }])
})

await test('an absent host keeps the legacy bind_tcp wildcard path', async () => {
  const { shim, calls } = mock_shim()
  const { log, records } = capture_log()
  const bound = await bind_tcp(shim, null, 6001, log)
  assert.equal(bound.name, ':6001')
  assert.equal(bound.host, null)
  assert.deepEqual(calls.bind_tcp, [{ fd: 7, port: 6001 }])
  assert.equal(calls.bind_tcp_host.length, 0, 'bind_tcp_host is only called for an explicit host')
  assert.equal(records[0].extra.host, '0.0.0.0')
  assert.equal(records[0].extra.name, ':6001')
})

await test('tcp_host_of reads config aliases and validates before binding', async () => {
  assert.equal(tcp_host_of({}), null)
  assert.equal(tcp_host_of({ listenHost: '127.0.0.1' }), '127.0.0.1')
  assert.equal(tcp_host_of({ bind_host: '[::1]' }), '::1')
  assert.equal(tcp_host_of({ bindHost: '*' }), '0.0.0.0')
  assert.equal(listener_name('::1', 6001), '[::1]:6001')
  assert.equal(tcp_port_of({ display: 2 }), 6002)
  const { shim, calls } = mock_shim()
  const { log } = capture_log()
  const config = { display: 1, listen: ['tcp'], bind_host: 'bad host' }
  const error = await prepare_listeners(config, log, shim).catch(the_error)
  assert.ok(error instanceof Error, 'an invalid bind host rejects')
  assert.ok(error.message.includes('-listen-host'))
  assert.ok(error.message.includes('invalid bind host'))
  assert.equal(calls.socket.length, 0, 'validation fails before a socket is opened')
})

await test('prepare_listeners reports the configured host on the TCP listener', async () => {
  const { shim, calls } = mock_shim()
  const { log } = capture_log()
  const prepared = await prepare_listeners(
    { display: 1, listen: ['tcp'], listenHost: '127.0.0.1' },
    log,
    shim,
  )
  assert.equal(prepared.listeners.length, 1)
  assert.deepEqual(prepared.listeners[0], {
    fd: 7,
    host: '127.0.0.1',
    port: 6001,
    name: '127.0.0.1:6001',
    transport: 'tcp',
  })
  assert.deepEqual(calls.bind_tcp_host, [{ fd: 7, host: '127.0.0.1', port: 6001 }])
})

await test('a failing host bind surfaces the bound address and strerror', async () => {
  const { shim, calls } = mock_shim({ bind: -98 })
  const { log } = capture_log()
  const error = await bind_tcp(shim, '100.64.0.7', 6010, log).catch(the_error)
  assert.ok(error instanceof Error)
  assert.ok(error.message.includes('100.64.0.7:6010'))
  assert.ok(error.message.includes('errno-13'))
  assert.equal(calls.bind_tcp_host.length, 1)
  assert.equal(calls.listen.length, 0, 'listen is not called after a failed bind')
})

await test('the unix X11 socket is bound world-writable so cookie auth admits non-root clients', async () => {
  const display = 97
  const calls = { bind: [] }
  const shim = {
    socket_unix: async () => 7,
    bind_unix: async (fd, path, mode) => {
      calls.bind.push({ fd, path, mode })
      return 0
    },
    listen: async () => 0,
    getpid: async () => 1234,
    errno: async () => 13,
    strerror: async (err) => `errno-${err}`,
  }
  const { log, records } = capture_log()
  const prepared = await prepare_listeners({ display, listen: ['unix'] }, log, shim)
  try {
    assert.equal(prepared.unixPath, `/tmp/.X11-unix/X${display}`)
    assert.deepEqual(calls.bind, [{ fd: 7, path: prepared.unixPath, mode: 0o777 }])
    assert.equal(prepared.listeners[0].transport, 'unix')
    assert.equal(records[0].message, 'listening')
  } finally {
    await remove(prepared.lock).catch(the_error)
  }
})
