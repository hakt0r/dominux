import { assert, test } from 'test:runner'
import { remove } from 'rt:io'
import { bind_tcp, listener_name, tcp_host_of, tcp_port_of } from '../src/server/listen.js'
import { prepare_listeners } from '../src/server/loop.js'

const the_error = (error) => error

const fake_tcp = (options = {}) => {
  const calls = []
  const listener = { fd: 7, closed: false, close: async () => null }
  const adapter = {
    listen: async (args) => {
      calls.push(args)
      if (options.error !== undefined) throw options.error
      return listener
    },
  }
  return { adapter, calls, listener }
}

const fake_unix = () => {
  const calls = []
  const listener = { fd: 8, closed: false, close: async () => null }
  const adapter = {
    listen: async (address, options) => {
      calls.push({ address, options })
      return listener
    },
  }
  return { adapter, calls, listener }
}

const capture_log = () => {
  const records = []
  const log = { info: (scope, message, extra) => records.push({ scope, message, extra }), debug: () => {} }
  return { log, records }
}

await test('a configured TCP host is passed to the tcp listener and named in status', async () => {
  const { adapter, calls, listener } = fake_tcp()
  const { log, records } = capture_log()
  const bound = await bind_tcp('100.64.0.7', 6010, log, adapter)
  assert.equal(bound.fd, 7)
  assert.equal(bound.listener, listener)
  assert.equal(bound.host, '100.64.0.7')
  assert.equal(bound.port, 6010)
  assert.equal(bound.name, '100.64.0.7:6010')
  assert.deepEqual(calls, [{ host: '100.64.0.7', port: 6010, backlog: 128 }])
  assert.deepEqual(records, [{
    scope: 'server',
    message: 'listening',
    extra: { transport: 'tcp', host: '100.64.0.7', port: 6010, name: '100.64.0.7:6010' },
  }])
})

await test('an absent host binds the wildcard address but keeps the legacy name', async () => {
  const { adapter, calls } = fake_tcp()
  const { log, records } = capture_log()
  const bound = await bind_tcp(null, 6001, log, adapter)
  assert.equal(bound.name, ':6001')
  assert.equal(bound.host, null)
  assert.deepEqual(calls, [{ host: '0.0.0.0', port: 6001, backlog: 128 }])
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
  const tcp = fake_tcp()
  const { log } = capture_log()
  const config = { display: 1, listen: ['tcp'], bind_host: 'bad host' }
  const error = await prepare_listeners(config, log, { tcp: tcp.adapter }).catch(the_error)
  assert.ok(error instanceof Error, 'an invalid bind host rejects')
  assert.ok(error.message.includes('-listen-host'))
  assert.ok(error.message.includes('invalid bind host'))
  assert.equal(tcp.calls.length, 0, 'validation fails before a listener is opened')
})

await test('prepare_listeners reports the configured host on the TCP listener', async () => {
  const tcp = fake_tcp()
  const { log } = capture_log()
  const prepared = await prepare_listeners(
    { display: 1, listen: ['tcp'], listenHost: '127.0.0.1' },
    log,
    { tcp: tcp.adapter },
  )
  assert.equal(prepared.listeners.length, 1)
  assert.equal(prepared.listeners[0].fd, 7)
  assert.equal(prepared.listeners[0].listener, tcp.listener)
  assert.equal(prepared.listeners[0].host, '127.0.0.1')
  assert.equal(prepared.listeners[0].port, 6001)
  assert.equal(prepared.listeners[0].name, '127.0.0.1:6001')
  assert.equal(prepared.listeners[0].transport, 'tcp')
  assert.deepEqual(tcp.calls, [{ host: '127.0.0.1', port: 6001, backlog: 128 }])
})

await test('a failing host bind surfaces the bound address and reason', async () => {
  const tcp = fake_tcp({ error: new Error('permission denied') })
  const { log } = capture_log()
  const error = await bind_tcp('100.64.0.7', 6010, log, tcp.adapter).catch(the_error)
  assert.ok(error instanceof Error)
  assert.ok(error.message.includes('100.64.0.7:6010'))
  assert.ok(error.message.includes('permission denied'))
  assert.equal(tcp.calls.length, 1)
})

await test('the unix X11 socket is bound world-writable so cookie auth admits non-root clients', async () => {
  const display = 97
  const unix = fake_unix()
  const { log, records } = capture_log()
  const prepared = await prepare_listeners(
    { display, listen: ['unix'] },
    log,
    { unix: unix.adapter, pid_of: async () => 1234 },
  )
  try {
    assert.equal(prepared.unixPath, `/tmp/.X11-unix/X${display}`)
    assert.deepEqual(unix.calls, [{
      address: { path: prepared.unixPath },
      options: { mode: 0o777, backlog: 128 },
    }])
    assert.equal(prepared.listeners[0].fd, 8)
    assert.equal(prepared.listeners[0].listener, unix.listener)
    assert.equal(prepared.listeners[0].transport, 'unix')
    assert.equal(records[0].message, 'listening')
  } finally {
    await remove(prepared.lock).catch(the_error)
  }
})
