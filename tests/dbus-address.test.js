import { test, assert } from 'test:runner'
import { parse_address, percent_decode } from '../src/dbus/address.js'

await test('a filesystem path is parsed', () => {
  const endpoint = parse_address('unix:path=/run/user/1000/bus')
  assert.deepEqual(endpoint, { transport: 'unix', path: '/run/user/1000/bus' })
})

await test('the first supported entry in a list wins', () => {
  const endpoint = parse_address('tcp:host=localhost,port=1;unix:path=/first;unix:path=/second')
  assert.deepEqual(endpoint, { transport: 'unix', path: '/first' })
})

await test('unknown keys are ignored next to a path', () => {
  const endpoint = parse_address('unix:guid=deadbeef,path=/tmp/bus')
  assert.deepEqual(endpoint, { transport: 'unix', path: '/tmp/bus' })
})

await test('percent escapes decode in the path', () => {
  const endpoint = parse_address('unix:path=%2Ftmp%2Fmy%20bus')
  assert.deepEqual(endpoint, { transport: 'unix', path: '/tmp/my bus' })
  assert.equal(percent_decode('a%2Fb%25c'), 'a/b%c')
})

await test('unsupported transports and abstract names are skipped', () => {
  assert.ok(parse_address('tcp:host=localhost') instanceof Error)
  assert.ok(parse_address('unix:abstract=/tmp/dbus-abc') instanceof Error)
  assert.ok(parse_address('unix:guid=42') instanceof Error)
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
