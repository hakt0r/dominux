// launcher command — the three-pane sentence driven by hand-built events.

import { test, assert } from 'test:runner'
import { create_command } from '../src/launcher/command.js'
import { valid_actions, valid_objects } from '../src/launcher/model.js'
import { create_usage } from '../src/launcher/usage.js'

const OBJECTS = valid_objects([
  { id: 'term', type: 'application', label: 'Terminal', keywords: ['shell'] },
  { id: 'files', type: 'application', label: 'Files' },
  { id: 'code', type: 'application', label: 'Code' },
  { id: 'host1', type: 'host', label: 'host1' },
  { id: 'ls', type: 'command', label: 'ls' },
])

const ACTIONS = valid_actions([
  { id: 'open', label: 'Open', types: ['application', 'file', 'folder'] },
  { id: 'open-with', label: 'Open With', types: ['application', 'file'], indirect: 'application' },
  { id: 'ssh', label: 'SSH', types: ['host'], indirect: 'command' },
  { id: 'run', label: 'Run', types: ['command'] },
])

const harness = (options = {}) => create_command({ objects: OBJECTS, actions: ACTIONS, ...options })

const labels = (pane) => pane.rows.map((row) => row.label)

test('the object pane is the only one open in a fresh command', () => {
  const view = harness().view()
  assert.equal(view.stage, 0)
  assert.deepEqual(view.panes.map((pane) => pane.open), [true, false, false])
  assert.deepEqual(view.panes.map((pane) => pane.active), [true, false, false])
  assert.equal(view.panes[0].rows.length, OBJECTS.length)
  assert.equal(view.subtitle, '5 objects · 4 actions')
})

test('typing narrows the object pane and enter runs the default verb', () => {
  const command = harness()
  const typed = command.key({ type: 'query', text: 'term' })
  assert.equal(typed.changed, true)
  assert.equal(typed.effect, null)
  assert.deepEqual(labels(command.view().panes[0]), ['Terminal'])

  const result = command.key({ type: 'run' })
  assert.equal(result.effect.type, 'run')
  assert.equal(result.effect.object.id, 'term')
  assert.equal(result.effect.action.id, 'open')
  assert.equal(result.effect.indirect, null)
})

test('running bumps the object, the verb and the whole command', () => {
  const usage = create_usage({ clock: () => 7 })
  const command = harness({ usage })
  command.key({ type: 'query', text: 'term' })
  command.key({ type: 'run' })
  assert.deepEqual(usage.get('object:term'), { count: 1, at: 7 })
  assert.deepEqual(usage.get('action:open'), { count: 1, at: 7 })
  assert.deepEqual(usage.get('command:term|open|'), { count: 1, at: 7 })
})

test('tab locks the object and opens the verbs with the default first', () => {
  const command = harness()
  command.key({ type: 'query', text: 'term' })
  command.key({ type: 'next' })
  const view = command.view()
  assert.equal(view.stage, 1)
  assert.equal(view.panes[0].chosen, 'Terminal')
  assert.equal(view.panes[1].active, true)
  assert.equal(view.panes[1].rows[0].label, 'Open')
  assert.deepEqual(labels(view.panes[1]).sort(), ['Open', 'Open With'])
})

test('an incomplete verb moves to the argument pane instead of running', () => {
  const command = harness()
  command.key({ type: 'query', text: 'term' })
  command.key({ type: 'next' })
  command.key({ type: 'query', text: 'with' })
  const stepped = command.key({ type: 'run' })
  assert.equal(stepped.effect, null)
  assert.equal(command.view().stage, 2)

  const indirect = command.view().panes[2]
  assert.equal(indirect.active, true)
  assert.equal(command.view().panes[1].chosen, 'Open With')
  assert.deepEqual(labels(indirect).sort(), ['Code', 'Files', 'Terminal'])
  assert.ok(!labels(indirect).includes('host1'))

  const result = command.key({ type: 'run' })
  assert.equal(result.effect.action.id, 'open-with')
  assert.equal(result.effect.indirect.id, 'term')
  assert.equal(result.effect.object.id, 'term')
})

test('a complete verb at the action pane runs at once', () => {
  const command = harness()
  command.key({ type: 'query', text: 'term' })
  command.key({ type: 'next' })
  const result = command.key({ type: 'run' })
  assert.equal(result.effect.object.id, 'term')
  assert.equal(result.effect.action.id, 'open')
})

test('append grows only the current pane query', () => {
  const command = harness()
  command.key({ type: 'append', text: 'te' })
  command.key({ type: 'append', text: 'rm' })
  assert.equal(command.view().panes[0].query, 'term')
  assert.deepEqual(labels(command.view().panes[0]), ['Terminal'])
  command.key({ type: 'next' })
  command.key({ type: 'append', text: 'wi' })
  assert.equal(command.view().panes[1].query, 'wi')
  assert.equal(command.view().panes[0].query, 'term')
})

test('backspace at an empty pane walks the sentence back', () => {
  const command = harness()
  command.key({ type: 'query', text: 'term' })
  command.key({ type: 'next' })
  command.key({ type: 'step', delta: 1 })
  command.key({ type: 'next' })
  assert.equal(command.view().stage, 2)

  command.key({ type: 'backspace' })
  const view = command.view()
  assert.equal(view.stage, 1)
  assert.equal(view.panes[1].cursor, 1)
  assert.equal(view.panes[1].query, '')

  command.key({ type: 'backspace' })
  assert.equal(command.view().stage, 0)
})

test('leaving the argument pane via tab returns to the object pane', () => {
  const command = harness()
  command.key({ type: 'query', text: 'term' })
  command.key({ type: 'next' })
  command.key({ type: 'query', text: 'with' })
  command.key({ type: 'next' })
  command.key({ type: 'next' })
  const view = command.view()
  assert.equal(view.stage, 0)
  assert.equal(view.panes[1].open, false)
  assert.equal(view.panes[0].query, 'term')
})

test('the cursor is clamped to the rows that exist', () => {
  const command = harness()
  command.key({ type: 'step', delta: 99 })
  assert.equal(command.view().panes[0].cursor, OBJECTS.length - 1)
  command.key({ type: 'step', delta: 5 })
  assert.equal(command.view().panes[0].cursor, OBJECTS.length - 1)
  command.key({ type: 'step', delta: -99 })
  assert.equal(command.view().panes[0].cursor, 0)
  command.key({ type: 'select', index: 99 })
  assert.equal(command.view().panes[0].cursor, OBJECTS.length - 1)
})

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

test('reset returns the whole sentence to the fresh pane, so a resident launcher starts clean', () => {
  const command = harness()
  command.key({ type: 'query', text: 'host1' })
  command.key({ type: 'next' })
  assert.equal(command.view().stage, 1)
  assert.equal(command.reset(), true)
  const view = command.view()
  assert.equal(view.stage, 0)
  assert.deepEqual(view.panes.map((pane) => pane.query), ['', '', ''])
  assert.equal(view.panes[0].rows.length, OBJECTS.length)
})
