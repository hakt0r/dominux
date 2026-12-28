import { assert, test } from 'test:runner'
import { build_message, parse_message } from '../src/dbus/message.js'
import { canonical_match, format_match, matches, parse_match } from '../src/dbus/match.js'

const message = (type = 'signal', fields = {}, body = []) => ({ type, fields, body })

const parsed = (text) => {
  const rule = parse_match(text)
  assert.ok(!(rule instanceof Error), rule?.message)
  return rule
}

await test('a match rule parses every key and formats canonically', () => {
  const rule = parsed(
    "member='Changed',type='signal',sender='org.example.Service',interface='org.example.Thing'," +
      "path='/org/example',path_namespace='/org',destination=':1.9',arg0='one',arg63='end'," +
      "arg0namespace='org.example',eavesdrop='true'",
  )
  assert.equal(rule.type, 'signal')
  assert.equal(rule.member, 'Changed')
  assert.equal(rule.eavesdrop, true)
  const text = format_match(rule)
  assert.ok(!(text instanceof Error), text?.message)
  assert.equal(
    text,
    "type='signal',sender='org.example.Service',interface='org.example.Thing',member='Changed'," +
      "path='/org/example',path_namespace='/org',destination=':1.9',arg0='one',arg63='end'," +
      "arg0namespace='org.example',eavesdrop='true'",
  )
  assert.equal(canonical_match(text), text)
})

await test('unquoted and spaced values are accepted and canonicalized', () => {
  assert.equal(
    canonical_match('type=signal, interface = x.y , member = Changed'),
    "type='signal',interface='x.y',member='Changed'",
  )
  assert.equal(format_match({}), '')
  assert.deepEqual(parse_match(''), {})
  assert.equal(format_match({ type: 'signal', member: undefined }), "type='signal'")
})

await test('escaping preserves quotes, backslashes and separators', () => {
  const rule = parsed("arg0='a,b\\'c\\\\d'")
  assert.equal(rule.arg0, "a,b'c\\d")
  assert.equal(format_match(rule), "arg0='a,b\\'c\\\\d'")
  assert.equal(parsed('arg0=a\\,b').arg0, 'a,b')
  assert.equal(parsed("arg0='has = and , inside'").arg0, 'has = and , inside')
  assert.ok(parse_match("arg0='unterminated") instanceof Error)
  assert.ok(parse_match('arg0=a\\') instanceof Error)
})

await test('eavesdrop only accepts true and false', () => {
  assert.equal(parsed("eavesdrop='false'").eavesdrop, false)
  assert.equal(parsed("eavesdrop='true'").eavesdrop, true)
  assert.equal(format_match({ eavesdrop: false }), "eavesdrop='false'")
  assert.ok(parse_match("eavesdrop='maybe'") instanceof Error)
})

await test('invalid keys, duplicates and malformed syntax are Error values', () => {
  const invalid_rules = [
    "type='signal',type='method_call'",
    "arg0='a',arg0='b'",
    "arg64='a'",
    "arg00='a'",
    "arg-1='a'",
    "arg='a'",
    "unknown='x'",
    "type='signal',",
    'type',
    'type=',
    "='signal'",
    'type==signal',
    "type='signal' extra",
    "type='bad'",
    "sender='single'",
    "sender='org..x'",
    "interface='single'",
    "member='a.b'",
    "path='relative'",
    "path_namespace='relative'",
    "destination='org.1x'",
    "arg0namespace=':1.2'",
    "arg0namespace='org..x'",
    "member='a\0b'",
    42,
  ]
  for (const text of invalid_rules) {
    assert.ok(parse_match(text) instanceof Error, String(text))
  }
  assert.ok(parse_match("type='signal'").type === 'signal')
  assert.ok(canonical_match("type='bad'") instanceof Error)
  assert.ok(format_match({ type: 'bad' }) instanceof Error)
  assert.ok(format_match({ arg0: 7 }) instanceof Error)
  assert.ok(format_match({ bogus: 'x' }) instanceof Error)
  assert.ok(format_match(null) instanceof Error)
})

await test('matching filters type, interface, member, path and destination', () => {
  const call = message('method_call', {
    sender: ':1.5',
    interface: 'org.example.Thing',
    member: 'Do',
    path: '/org/example/Thing',
    destination: 'org.example.Service',
  })
  assert.ok(matches(parsed(''), call))
  assert.ok(matches(parsed("type='method_call'"), call))
  assert.ok(!matches(parsed("type='signal'"), call))
  assert.ok(matches(parsed("interface='org.example.Thing',member='Do',path='/org/example/Thing'"), call))
  assert.ok(!matches(parsed("interface='org.example.Other'"), call))
  assert.ok(!matches(parsed("member='Other'"), call))
  assert.ok(!matches(parsed("path='/other'"), call))
  assert.ok(matches(parsed("destination='org.example.Service'"), call))
  assert.ok(!matches(parsed("destination='org.example.Other'"), call))
})

await test('path_namespace matches the path and its children only', () => {
  const nested = parsed("path_namespace='/org/example'")
  for (const path of ['/org/example', '/org/example/Thing']) {
    assert.ok(matches(nested, message('signal', { path })), path)
  }
  assert.ok(!matches(nested, message('signal', { path: '/org/exampleX' })))
  assert.ok(!matches(nested, message('signal', { path: '/org/other' })))
  assert.ok(!matches(nested, message('signal', {})))
  const root = parsed("path_namespace='/'")
  for (const path of ['/', '/org/example', '/a/b']) assert.ok(matches(root, message('signal', { path })), path)
  assert.ok(!matches(root, message('signal', {})))
})

await test('sender rules resolve well-known names through the supplied owner', () => {
  const signal = message('signal', { sender: ':1.9' })
  assert.ok(matches(parsed("sender=':1.9'"), signal))
  assert.ok(!matches(parsed("sender=':1.8'"), signal))
  assert.ok(!matches(parsed("sender='org.example.Service'"), signal))
  assert.ok(
    matches(parsed("sender='org.example.Service'"), signal, {
      owner_of: (name) => (name === 'org.example.Service' ? ':1.9' : null),
    }),
  )
  assert.ok(matches(parsed("sender='org.example.Service'"), signal, { sender_owner: ':1.9' }))
  assert.ok(matches(parsed("sender='org.example.Service'"), signal, { sender_names: new Set(['org.example.Service']) }))
  assert.ok(matches(parsed("sender='org.example.Service'"), signal, { sender_names: ['org.example.Service'] }))
  assert.ok(matches(parsed("sender='org.example.Service'"), message('signal', { sender: 'org.example.Service' })))
})

await test('argN rules match only string arguments at the right index', () => {
  const call = message('method_call', { path: '/a', member: 'M' }, ['first', 42, 'third'])
  assert.ok(matches(parsed("arg0='first'"), call))
  assert.ok(!matches(parsed("arg0='second'"), call))
  assert.ok(!matches(parsed("arg1='42'"), call))
  assert.ok(!matches(parsed("arg3='missing'"), call))
  assert.ok(matches(parsed("arg2='third'"), call))
  const body = Array.from({ length: 64 }, (_, index) => `v${index}`)
  const wide = message('method_call', { path: '/a', member: 'M' }, body)
  assert.ok(matches(parsed("arg63='v63'"), wide))
  assert.ok(!matches(parsed("arg63='v62'"), wide))
  assert.ok(!matches(parsed("arg0='v0'"), message('signal', { path: '/a' }, [new Uint8Array([1])])))
})

await test('arg0namespace matches dotted bus-name prefixes', () => {
  const rule = parsed("arg0namespace='org.example'")
  const emit = (value) => message('signal', { path: '/a' }, [value])
  assert.ok(matches(rule, emit('org.example')))
  assert.ok(matches(rule, emit('org.example.Service')))
  assert.ok(!matches(rule, emit('org.exampleX')))
  assert.ok(!matches(rule, emit('org.examples.Service')))
  assert.ok(!matches(rule, emit('com.other')))
  assert.ok(!matches(rule, emit(7)))
  assert.ok(!matches(rule, message('signal', { path: '/a' }, [])))
})

await test('the matcher accepts a rule string and the parsed message shape', () => {
  const bytes = build_message({
    type: 'signal',
    serial: 4,
    sender: ':1.7',
    path: '/a/b',
    interface: 'org.example.Thing',
    member: 'Changed',
    signature: 's',
    body: ['hello'],
  })
  const parsed_message = parse_message(bytes)
  assert.ok(!(parsed_message instanceof Error), parsed_message?.message)
  assert.ok(matches("type='signal',interface='org.example.Thing',arg0='hello'", parsed_message))
  assert.ok(!matches("type='signal',arg0='other'", parsed_message))
  assert.ok(!matches("type='signal',member='other'", parsed_message))
  assert.ok(!matches('type=', parsed_message))
  assert.ok(!matches(null, parsed_message))
})
