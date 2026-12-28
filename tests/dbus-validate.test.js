import { assert, test } from 'test:runner'
import { valid_signature } from '../src/dbus/codec.js'
import {
  decode_utf8,
  MAX_NAME_LENGTH,
  validate_bus_name,
  validate_bus_namespace,
  validate_error_name,
  validate_interface_name,
  validate_member_name,
  validate_object_path,
  validate_signature,
  validate_unique_name,
  validate_utf8,
  validate_well_known_name,
} from '../src/dbus/validate.js'

const accepted = (validator, values) => {
  for (const value of values) {
    const result = validator(value)
    assert.ok(result === null, `${JSON.stringify(value)} should be valid: ${result?.message}`)
  }
}

const rejected = (validator, values) => {
  for (const value of values) {
    const result = validator(value)
    assert.ok(result instanceof Error, `${JSON.stringify(value)} should be rejected`)
  }
}

await test('well-known bus name grammar accepts dotted names and rejects malformed ones', () => {
  accepted(validate_well_known_name, ['a.b', 'org.freedesktop.DBus', 'a_b.c-d', '_a._b', 'org.bluez'])
  rejected(validate_well_known_name, [
    '',
    'single',
    '.a.b',
    'a.b.',
    'a..b',
    '1a.b',
    'a.1b',
    'a.-b',
    'a.b!',
    ':1.2',
    'a.b\0',
    null,
    42,
  ])
  const long_valid = `${'a'.repeat(120)}.${'a'.repeat(120)}.${'a'.repeat(13)}`
  assert.equal(long_valid.length, MAX_NAME_LENGTH)
  assert.equal(validate_well_known_name(long_valid), null)
  assert.ok(validate_well_known_name(`${long_valid}a`) instanceof Error)
})

await test('unique name grammar requires a colon and at least two elements', () => {
  accepted(validate_unique_name, [':1.0', ':1.42', ':abc.def', ':1.2-a_b'])
  rejected(validate_unique_name, ['', '1.0', 'org.example', ':1', ':1.', ':1..2', ':1.2!', ':.2', ':1.2\0', null])
  assert.ok(validate_unique_name(`:1.${'a'.repeat(252)}b`) instanceof Error)
  accepted(validate_bus_name, ['org.example.Name', ':1.7'])
  rejected(validate_bus_name, ['', 'single', ':1', 'org..example', 'org.1name'])
})

await test('bus namespace grammar allows a single element but not unique names', () => {
  accepted(validate_bus_namespace, ['org', 'org.example', 'a_b.c-d'])
  rejected(validate_bus_namespace, ['', ':org', ':1.2', '.org', 'org.', 'org..example', '1org', 'org.1x', 'org.x!'])
})

await test('object path grammar walks slash separated elements', () => {
  accepted(validate_object_path, ['/', '/a', '/a/b_1', '/A0/9', '/org/freedesktop/DBus'])
  rejected(validate_object_path, ['', 'a', '/a/', '//a', '/a//b', '/a-b', '/a.b', '/a b', '/a\0', null, 7])
  assert.ok(validate_object_path('/a/b') === null)
  assert.ok(validate_object_path('/a/') instanceof Error)
})

await test('interface, member and error names follow their distinct grammars', () => {
  accepted(validate_interface_name, ['a.b', 'org.freedesktop.DBus', 'a_b.c_1'])
  rejected(validate_interface_name, ['', 'single', '.a.b', 'a.b.', 'a..b', 'a.b-c', '1a.b', 'a.1b', ':1.2', 'a.b\0'])
  accepted(validate_member_name, ['Hello', '_m', 'm1', 'A'])
  rejected(validate_member_name, ['', 'a.b', '-a', '1a', 'a-b', ':a', 'a b', 'a\0', null])
  accepted(validate_error_name, ['org.freedesktop.DBus.Error.Failed', 'org.example.Nope'])
  rejected(validate_error_name, ['', 'a', 'a-b.c', 'a.b-c', 'a..b', ':1.2', 'a.b\0'])
})

await test('signature validation enforces syntax, length and nesting limits', () => {
  accepted(validate_signature, [
    '',
    'y',
    'a{sv}',
    'a{bs}',
    '(ii)',
    'a{sa{sv}}',
    'a{ii}',
    `${'a'.repeat(32)}y`,
    'y'.repeat(255),
  ])
  rejected(validate_signature, [
    'a',
    '{sv}',
    '(i',
    'i)',
    'a{vs}',
    'a{}',
    '()',
    'z',
    'a\0y',
    `${'a'.repeat(33)}y`,
    'y'.repeat(256),
    null,
    5,
  ])
  assert.ok(valid_signature('a{bs}'))
  assert.ok(!valid_signature(`${'a'.repeat(33)}y`))
  assert.ok(!valid_signature('y'.repeat(256)))
})

await test('UTF-8 validation is strict and rejects embedded NUL bytes', () => {
  assert.equal(validate_utf8(Uint8Array.from([0x61, 0xc3, 0xa9])), null)
  assert.equal(decode_utf8(Uint8Array.from([0x61, 0xc3, 0xa9])), 'aé')
  assert.equal(decode_utf8(Uint8Array.from([0x61, 0x62])), 'ab')
  assert.ok(validate_utf8(Uint8Array.from([0xff])) instanceof Error)
  assert.ok(validate_utf8(Uint8Array.from([0xc3])) instanceof Error)
  assert.ok(validate_utf8(Uint8Array.from([0x61, 0x00, 0x62])) instanceof Error)
  assert.ok(validate_utf8('not bytes') instanceof Error)
  assert.ok(decode_utf8(Uint8Array.from([0xed, 0xa0, 0x80])) instanceof Error)
})
