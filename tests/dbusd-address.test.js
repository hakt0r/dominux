import { assert, test } from 'test:runner'
import { format_address, parse_address, percent_decode, percent_encode } from '../src/dbus/address.js'

await test('unix abstract addresses parse and decode percent escapes', () => {
  assert.deepEqual(parse_address('unix:abstract=/tmp/dbus-abc'), {
    transport: 'unix',
    abstract: '/tmp/dbus-abc',
  })
  assert.deepEqual(parse_address('unix:abstract=%2Ftmp%2Fdbus%20abc'), {
    transport: 'unix',
    abstract: '/tmp/dbus abc',
  })
  assert.deepEqual(parse_address('unix:abstract=/tmp/dbus-abc,guid=deadbeef'), {
    transport: 'unix',
    abstract: '/tmp/dbus-abc',
    guid: 'deadbeef',
  })
})

await test('path and abstract entries are selected or skipped as a unit', () => {
  assert.deepEqual(parse_address('unix:path=/a,abstract=/b;unix:path=/c'), {
    transport: 'unix',
    path: '/c',
  })
  assert.deepEqual(parse_address('unix:abstract=,path=/a'), { transport: 'unix', path: '/a' })
  assert.ok(parse_address('unix:path=,abstract=') instanceof Error)
  assert.ok(parse_address('unix:abstract=,guid=deadbeef') instanceof Error)
  assert.deepEqual(parse_address('unix:guid=%64eadbeef,path=/tmp/bus'), {
    transport: 'unix',
    path: '/tmp/bus',
    guid: 'deadbeef',
  })
})

await test('format_address escapes unix values and round-trips', () => {
  const path_endpoint = { transport: 'unix', path: '/run/user/1000/bus' }
  assert.equal(format_address(path_endpoint), 'unix:path=/run/user/1000/bus')
  assert.deepEqual(parse_address(format_address(path_endpoint)), path_endpoint)

  const escaped = { transport: 'unix', path: '/tmp/my bus,with=chars%', guid: 'deadbeef' }
  assert.equal(format_address(escaped), 'unix:path=/tmp/my%20bus%2Cwith%3Dchars%25,guid=deadbeef')
  assert.deepEqual(parse_address(format_address(escaped)), escaped)

  const abstract = { transport: 'unix', abstract: '/tmp/dbus-a b', guid: '0123456789abcdef0123456789abcdef' }
  assert.equal(format_address(abstract), 'unix:abstract=/tmp/dbus-a%20b,guid=0123456789abcdef0123456789abcdef')
  assert.deepEqual(parse_address(format_address(abstract)), abstract)
})

await test('format_address rejects incomplete or unsupported endpoints', () => {
  assert.ok(format_address(null) instanceof Error)
  assert.ok(format_address({ transport: 'tcp', path: '/a' }) instanceof Error)
  assert.ok(format_address({ transport: 'unix' }) instanceof Error)
  assert.ok(format_address({ transport: 'unix', path: '', abstract: '' }) instanceof Error)
  assert.ok(format_address({ transport: 'unix', path: '/a', abstract: '/b' }) instanceof Error)
  assert.ok(format_address({ transport: 'unix', path: '/a\0b' }) instanceof Error)
  assert.ok(format_address({ transport: 'unix', path: '/a', guid: '' }) instanceof Error)
  assert.ok(format_address({ transport: 'unix', path: '/a', guid: 42 }) instanceof Error)
})

await test('percent encoding round-trips arbitrary bytes', () => {
  const value = 'a b/c%2F,=é'
  assert.equal(percent_decode(percent_encode(value)), value)
  assert.equal(percent_decode('a%2Fb%25c'), 'a/b%c')
  assert.equal(percent_decode('literal%zz'), 'literal%zz')
  assert.equal(percent_encode('abc_-. /'), 'abc_-.%20/')
})
