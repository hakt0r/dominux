import { test, assert } from 'test:runner'
import { format_address, parse_address, percent_decode, percent_encode } from '../src/dbus/address.js'

await test('a filesystem path is parsed', () => {
  const endpoint = parse_address('unix:path=/run/user/1000/bus')
  assert.deepEqual(endpoint, { transport: 'unix', path: '/run/user/1000/bus' })
})

await test('the first supported entry in a list wins', () => {
  const endpoint = parse_address('tcp:host=localhost,port=1;unix:path=/first;unix:path=/second')
  assert.deepEqual(endpoint, { transport: 'unix', path: '/first' })
})

await test('a guid parameter is parsed next to a path', () => {
  const endpoint = parse_address('unix:guid=deadbeef,path=/tmp/bus')
  assert.deepEqual(endpoint, { transport: 'unix', path: '/tmp/bus', guid: 'deadbeef' })
})

await test('percent escapes decode in the path', () => {
  const endpoint = parse_address('unix:path=%2Ftmp%2Fmy%20bus')
  assert.deepEqual(endpoint, { transport: 'unix', path: '/tmp/my bus' })
  assert.equal(percent_decode('a%2Fb%25c'), 'a/b%c')
})

await test('abstract unix names are parsed and transports without an endpoint are rejected', () => {
  assert.deepEqual(parse_address('unix:abstract=/tmp/dbus-abc'), { transport: 'unix', abstract: '/tmp/dbus-abc' })
  assert.ok(parse_address('tcp:host=localhost') instanceof Error)
  assert.ok(parse_address('unix:guid=42') instanceof Error)
})

await test('an endpoint formats back to an escaped address', () => {
  const endpoint = { transport: 'unix', path: '/tmp/my bus', guid: 'deadbeef' }
  assert.equal(format_address(endpoint), 'unix:path=/tmp/my%20bus,guid=deadbeef')
  assert.deepEqual(parse_address(format_address(endpoint)), endpoint)
  assert.equal(format_address({ transport: 'unix', abstract: '/tmp/dbus-a b' }), 'unix:abstract=/tmp/dbus-a%20b')
  assert.equal(percent_encode('a b/c%'), 'a%20b/c%25')
  assert.ok(format_address({ transport: 'unix' }) instanceof Error)
  assert.ok(format_address({ transport: 'unix', path: '/a', abstract: '/b' }) instanceof Error)
  assert.ok(format_address({ transport: 'tcp', path: '/a' }) instanceof Error)
})

await test('an empty or malformed address is an Error value', () => {
  assert.ok(parse_address('') instanceof Error)
  assert.ok(parse_address('nonsense') instanceof Error)
  assert.ok(parse_address(null) instanceof Error)
  assert.ok(parse_address(undefined) instanceof Error)
})

await test('junk entries do not hide a later good address', () => {
  const endpoint = parse_address('nonsense;unix:path=/later')
  assert.deepEqual(endpoint, { transport: 'unix', path: '/later' })
})
