import { assert, test } from 'test:runner'
import { create_command } from '../src/launcher/command.js'
import { create_object, valid_actions, valid_objects } from '../src/launcher/model.js'
import { create_usage } from '../src/launcher/usage.js'
import { ACTIONS, DOCS, harness, labels, OBJECTS } from './launcher-command-helpers.js'
test('selecting a row and running picks that row', () => {
  const command = harness()
  command.key({ type: 'query', text: 'e' })
  command.key({ type: 'select', index: 1 })
  const view = command.view()
  const chosen = view.panes[0].rows[view.panes[0].cursor].label
  const result = command.key({ type: 'run' })
  assert.equal(result.effect.object.label, chosen)
})
test('escape closes and unknown events change nothing', () => {
  const command = harness()
  assert.equal(command.key({ type: 'dismiss' }).effect.type, 'close')
  assert.deepEqual(command.key({ type: 'nope' }), { changed: false, effect: null })
  assert.deepEqual(command.key(), { changed: false, effect: null })
})
test('a learned object leads the empty-query pane', () => {
  const usage = create_usage({ entries: { 'object:host1': { count: 6, at: 0 } }, clock: () => 0 })
  const command = harness({ usage, clock: () => 0 })
  assert.equal(command.view().panes[0].rows[0].label, 'host1')
  command.key({ type: 'query', text: 'host1' })
  const jumped = command.key({ type: 'run' })
  assert.equal(jumped.effect, null)
  assert.equal(command.view().stage, 2)
  assert.deepEqual(labels(command.view().panes[2]), ['ls'])
  const result = command.key({ type: 'run' })
  assert.equal(result.effect.object.id, 'host1')
  assert.equal(result.effect.action.id, 'ssh')
  assert.equal(result.effect.indirect.id, 'ls')
})
test('a run with no rows is a no-op, not an error', () => {
  const command = harness()
  command.key({ type: 'query', text: 'zzzz' })
  assert.deepEqual(command.key({ type: 'run' }), { changed: false, effect: null })
  assert.deepEqual(command.view().panes[0].rows, [])
})
test('a pane reports its full match total before the row limit', () => {
  const view = harness().view({ row_limit: 2 })
  assert.equal(view.panes[0].rows.length, 2)
  assert.equal(view.panes[0].total, OBJECTS.length)
})
test('an action bound to one object is hidden from every other object', () => {
  const bound = valid_actions([
    ...ACTIONS,
    { id: 'new-window', label: 'New Window', types: ['application'], object: 'files' },
  ])
  const command = create_command({ objects: OBJECTS, actions: bound })
  command.key({ type: 'query', text: 'term' })
  command.key({ type: 'next' })
  assert.ok(!labels(command.view().panes[1]).includes('New Window'))

  command.key({ type: 'prev' })
  command.key({ type: 'query', text: 'files' })
  command.key({ type: 'next' })
  assert.ok(labels(command.view().panes[1]).includes('New Window'))
})
test('a host runs its default ssh verb with a command argument', () => {
  const command = harness()
  command.key({ type: 'query', text: 'host1' })
  command.key({ type: 'next' })
  assert.deepEqual(labels(command.view().panes[1]), ['SSH'])
  const result = command.key({ type: 'run' })
  assert.equal(result.effect, null)
  assert.equal(command.view().stage, 2)
  assert.deepEqual(labels(command.view().panes[2]), ['ls'])
})
test('reset returns the whole sentence and the scope to a fresh pane', () => {
  const folder = create_object({ id: 'folder:/tmp', type: 'folder', label: '/tmp', payload: { path: '/tmp' } })
  const command = harness()
  command.enter_scope({ parent: folder, objects: [] })
  command.key({ type: 'query', text: 'host1' })
  command.key({ type: 'next' })
  assert.equal(command.view().stage, 1)
  assert.equal(command.reset(), true)
  const view = command.view()
  assert.equal(view.stage, 0)
  assert.equal(view.scope, 0)
  assert.deepEqual(
    view.panes.map((pane) => pane.query),
    ['', '', ''],
  )
  assert.equal(view.panes[0].rows.length, OBJECTS.length)
})
test('view row_limit trims the rows the painter builds without changing cursor clamp', () => {
  const command = harness()
  command.key({ type: 'select', index: OBJECTS.length - 1 })
  const view = command.view({ row_limit: 2 })
  assert.equal(view.panes[0].rows.length, 2)
  assert.equal(view.panes[0].cursor, OBJECTS.length - 1)
  assert.equal(command.view().panes[0].rows.length, OBJECTS.length)
})
test('a row_limit below zero falls back to every row and zero returns none', () => {
  const command = harness()
  assert.equal(command.view({ row_limit: -1 }).panes[0].rows.length, OBJECTS.length)
  assert.equal(command.view({ row_limit: 0 }).panes[0].rows.length, 0)
})
