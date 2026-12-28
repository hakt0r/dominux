import { assert, test } from 'test:runner'
import { is_valid_guid, new_guid } from '../src/dbusd/guid.js'

const HEX32 = /^[0-9a-f]{32}$/

await test('new_guid returns a 32-character lowercase hex string', () => {
  const first = new_guid()
  assert.ok(!(first instanceof Error), first?.message)
  assert.equal(typeof first, 'string')
  assert.equal(first.length, 32)
  assert.match(first, HEX32)
  assert.ok(is_valid_guid(first))
  const second = new_guid()
  assert.match(second, HEX32)
  assert.notEqual(first, second)
})

await test('new_guid uses an injected crypto source byte for byte', () => {
  const seen = []
  const crypto = {
    getRandomValues(bytes) {
      seen.push(bytes.length)
      for (let index = 0; index < bytes.length; index += 1) bytes[index] = index
      return bytes
    },
  }
  const guid = new_guid({ crypto })
  assert.equal(guid, '000102030405060708090a0b0c0d0e0f')
  assert.deepEqual(seen, [16])
})

await test('new_guid reports a missing crypto source as an Error', () => {
  const result = new_guid({ crypto: {} })
  assert.ok(result instanceof Error)
  assert.match(result.message, /crypto/)
})

await test('is_valid_guid checks length and hex characters only', () => {
  assert.ok(is_valid_guid('0123456789abcdef0123456789abcdef'))
  assert.ok(is_valid_guid('0123456789ABCDEF0123456789ABCDEF'))
  assert.ok(!is_valid_guid('0123456789abcdef0123456789abcde'))
  assert.ok(!is_valid_guid('0123456789abcdef0123456789abcdef0'))
  assert.ok(!is_valid_guid('0123456789abcdef0123456789abcdeg'))
  assert.ok(!is_valid_guid('0123456789abcdef0123456789abcde-'))
  assert.ok(!is_valid_guid(null))
  assert.ok(!is_valid_guid(123))
})
