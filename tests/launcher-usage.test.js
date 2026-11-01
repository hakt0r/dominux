// launcher usage — the learning table: parse, prune, bump, round trip.

import { test, assert } from 'test:runner'
import { create_usage, parse_usage, serialize_usage } from '../src/launcher/usage.js'

const DAY = 86400000
const NOW = 1000 * DAY

test('parsing keeps only well-formed entries and defaults a missing stamp', () => {
  const entries = parse_usage('{"a":{"count":2,"at":5},"b":{"count":0},"c":null,"d":{"count":"x"}}')
  assert.deepEqual(Object.keys(entries), ['a'])
  assert.deepEqual(entries.a, { count: 2, at: 5 })
})

test('garbage parses to an empty table instead of throwing', () => {
  assert.deepEqual(parse_usage('not json'), {})
  assert.deepEqual(parse_usage('[1,2]'), {})
  assert.deepEqual(parse_usage('null'), {})
  assert.deepEqual(parse_usage(''), {})
})

test('serialisation drops stale keys and writes valid JSON', () => {
  const text = serialize_usage(
    { fresh: { count: 3, at: NOW }, stale: { count: 90, at: NOW - 200 * DAY } },
    NOW,
  )
  const entries = parse_usage(text)
  assert.deepEqual(Object.keys(entries), ['fresh'])
  assert.ok(text.endsWith('\n'))
})

test('serialisation caps the table, keeping the most used', () => {
  const entries = {}
  for (let index = 0; index < 2100; index += 1) entries[`k${index}`] = { count: index + 1, at: NOW }
  const kept = parse_usage(serialize_usage(entries, NOW))
  assert.equal(Object.keys(kept).length, 2000)
  assert.ok('k2099' in kept)
  assert.ok(!('k0' in kept))
})

test('bumping counts up and stamps the injected clock', () => {
  let ticks = 0
  const usage = create_usage({ clock: () => (ticks += 1) * 10 })
  assert.equal(usage.bump('object:a'), 1)
  assert.deepEqual(usage.get('object:a'), { count: 1, at: 10 })
  assert.equal(usage.bump('object:a'), 2)
  assert.deepEqual(usage.get('object:a'), { count: 2, at: 20 })
  assert.equal(usage.get('nothing'), null)
  assert.equal(usage.size, 1)
})

test('a snapshot round-trips through the file format', () => {
  const usage = create_usage({ entries: { 'action:open': { count: 4, at: NOW } }, clock: () => NOW })
  usage.bump('action:open')
  const entries = parse_usage(serialize_usage(usage.snapshot(), NOW))
  assert.deepEqual(entries['action:open'], { count: 5, at: NOW })
})
