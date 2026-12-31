// session server argv — the inspector flag leads before --server/run.

import { assert, test } from 'test:runner'
import { inspect_args, SERVER_ENTRY, server_command, server_invocation } from '../tools/session/server.js'

const CONFIG = { noauth: true, nested: false, refresh: null }

await test('inspect_args normalizes config and environment values', () => {
  assert.deepEqual(inspect_args({}, () => ''), [])
  assert.deepEqual(inspect_args({}, () => '   '), [])
  assert.deepEqual(inspect_args({ inspect: '127.0.0.1:9333' }, () => ''), ['--inspect=127.0.0.1:9333'])
  assert.deepEqual(inspect_args({ inspect: '--inspect=0.0.0.0:9229' }, () => ''), ['--inspect=0.0.0.0:9229'])
  assert.deepEqual(inspect_args({}, () => '127.0.0.1:9233'), ['--inspect=127.0.0.1:9233'])
  assert.deepEqual(inspect_args({ inspect: '127.0.0.1:9333' }, () => '127.0.0.1:9233'), ['--inspect=127.0.0.1:9333'])
})

await test('inspect precedes --server for a compiled server binary', () => {
  const argv = server_invocation(
    { binary: '/opt/dominux/bin/dominux-server', exe: '/opt/dominux/bin/dominux' },
    1,
    { ...CONFIG, inspect: '127.0.0.1:9333' },
  )
  assert.deepEqual(argv.slice(0, 5), [
    '/opt/dominux/bin/dominux-server',
    '--inspect=127.0.0.1:9333',
    '--',
    ':1',
    '-noauth',
  ])
})

await test('inspect precedes run for a jsrex source server', () => {
  const argv = server_invocation(
    { binary: null, exe: '/home/x/jsrex/target/debug/jsrex' },
    2,
    { ...CONFIG, inspect: '127.0.0.1:9333' },
  )
  assert.deepEqual(argv.slice(0, 6), [
    '/home/x/jsrex/target/debug/jsrex',
    '--inspect=127.0.0.1:9333',
    'run',
    SERVER_ENTRY,
    '--',
    ':2',
  ])
})

await test('inspect precedes --server for a CLI executable fallback', () => {
  const argv = server_invocation(
    { binary: null, exe: '/usr/bin/dominux' },
    3,
    { ...CONFIG, inspect: '127.0.0.1:9333' },
  )
  assert.deepEqual(argv.slice(0, 5), [
    '/usr/bin/dominux',
    '--inspect=127.0.0.1:9333',
    '--server',
    '--',
    ':3',
  ])
})

await test('server_command wires the inspect flag into the live invocation', async () => {
  const argv = await server_command(4, { ...CONFIG, inspect: '127.0.0.1:9334' })
  assert.equal(argv.indexOf('--inspect=127.0.0.1:9334'), 1)
  assert.ok(argv.includes(':4'))
})
