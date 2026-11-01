// launcher match — text scoring, the usage blend and the ranked order.

import { test, assert } from 'test:runner'
import { create_usage } from '../src/launcher/usage.js'
import { valid_actions, valid_objects } from '../src/launcher/model.js'
import {
  blend,
  decay,
  fold,
  learned,
  rank_actions,
  rank_objects,
  score_object,
  score_text,
  usage_of,
} from '../src/launcher/match.js'

const DAY = 86400000

test('fold removes accents and case', () => {
  assert.equal(fold('  Caffè  '), '  caffe  ')
  assert.equal(fold(null), '')
  assert.equal(fold('ÄRGER'), 'arger')
})

test('match quality is exact, prefix, word start, initials, then subsequence', () => {
  assert.equal(score_text('open', 'Open'), 1)
  assert.equal(score_text('ope', 'Open'), 0.95)
  assert.equal(score_text('edit', 'Open Editor'), 0.9)
  assert.equal(score_text('oe', 'Open Editor'), 0.85)
  assert.ok(score_text('opn', 'Open') > 0.7)
  assert.ok(score_text('opn', 'Open') < 0.85)
  assert.equal(score_text('zzz', 'Open'), 0)
  assert.equal(score_text('', 'Open'), 1)
})

test('a separator inside the query does not match a plain word', () => {
  assert.equal(score_text('open editor', 'Open Editor'), 1)
  assert.equal(score_text('open  editor', 'Open Editor'), 0)
})

test('objects score on label, keywords and detail with descending weight', () => {
  const object = valid_objects([{ id: 'a', label: 'Terminal', keywords: ['shell'], detail: 'open a shell' }])[0]
  assert.equal(score_object('terminal', object), 1)
  assert.ok(score_object('shell', object) >= 0.95)
  assert.ok(score_object('open a', object) < 0.8)
  assert.ok(score_object('open a', object) > 0)
  assert.equal(score_object('', object), 1)
})

test('usage decays with age and is compressed into 0..1', () => {
  const now = 100 * DAY
  assert.ok(decay(0) > decay(14 * DAY))
  assert.ok(decay(14 * DAY) > decay(28 * DAY))
  assert.ok(decay(-5) === decay(0))
  assert.ok(usage_of({ count: 4, at: now }, now) > usage_of({ count: 4, at: now - 30 * DAY }, now))
  assert.equal(usage_of(null, now), 0)
  assert.ok(learned(100) < 1)
  assert.ok(blend(1, 0) < blend(1, 1))
})

test('ranking puts an exact hit above a prefix and keeps input order on a tie', () => {
  const objects = valid_objects([
    { id: 'a', label: 'Open Terminal' },
    { id: 'b', label: 'Open' },
    { id: 'c', label: 'Open' },
  ])
  const ranked = rank_objects('open', objects)
  assert.deepEqual(ranked.map((entry) => entry.id), ['b', 'c', 'a'])
})

test('a learned object overtakes an alphabetical neighbour', () => {
  const objects = valid_objects([{ id: 'a', label: 'Terminal' }, { id: 'b', label: 'Terminator' }])
  const usage = create_usage({ entries: { 'object:b': { count: 12, at: 1000 } } })
  assert.deepEqual(rank_objects('term', objects, { usage, now: 1000 }).map((entry) => entry.id), ['b', 'a'])
})

test('recent use beats a large but stale history', () => {
  const now = 100 * DAY
  const objects = valid_objects([{ id: 'old', label: 'Editor' }, { id: 'fresh', label: 'Editor' }])
  const usage = create_usage({
    entries: { 'object:old': { count: 200, at: now - 60 * DAY }, 'object:fresh': { count: 1, at: now } },
  })
  assert.deepEqual(rank_objects('ed', objects, { usage, now }).map((entry) => entry.id), ['fresh', 'old'])
})

test('the empty query ranks by usage instead of dropping everything', () => {
  const objects = valid_objects([{ id: 'a', label: 'Alpha' }, { id: 'b', label: 'Beta' }])
  const usage = create_usage({ entries: { 'object:b': { count: 2, at: 0 } } })
  assert.deepEqual(rank_objects('', objects, { usage, now: 0 }).map((entry) => entry.id), ['b', 'a'])
})

test('a query that matches nothing yields no rows', () => {
  const objects = valid_objects([{ id: 'a', label: 'Alpha' }])
  assert.deepEqual(rank_objects('zzz', objects), [])
})

test('actions rank by label and remember their own usage key', () => {
  const actions = valid_actions([
    { id: 'open', label: 'Open' },
    { id: 'reveal', label: 'Reveal' },
    { id: 'run', label: 'Run' },
  ])
  const usage = create_usage({ entries: { 'action:run': { count: 9, at: 0 } } })
  assert.deepEqual(rank_actions('', actions, { usage, now: 0 }).map((entry) => entry.id), ['run', 'open', 'reveal'])
  assert.deepEqual(rank_actions('rev', actions).map((entry) => entry.id), ['reveal'])
})
