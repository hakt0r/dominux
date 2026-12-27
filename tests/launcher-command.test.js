// launcher command — the three-pane sentence driven by hand-built events.

import { test, assert } from 'test:runner'
import { create_command } from '../src/launcher/command.js'
import { create_object, valid_actions, valid_objects } from '../src/launcher/model.js'
import { create_usage } from '../src/launcher/usage.js'

const OBJECTS = valid_objects([
  { id: 'term', type: 'application', label: 'Terminal', keywords: ['shell'] },
  { id: 'files', type: 'application', label: 'Files' },
  { id: 'code', type: 'application', label: 'Code' },
  { id: 'host1', type: 'host', label: 'host1' },
  { id: 'ls', type: 'command', label: 'ls' },
  { id: 'notes', type: 'file', label: 'notes.txt', payload: { path: '/home/u/notes.txt' } },
])

const ACTIONS = valid_actions([
  { id: 'open', label: 'Open', types: ['application', 'file', 'folder'] },
  { id: 'open-with', label: 'Open With', types: ['application', 'file'], indirect: 'application' },
  { id: 'ssh', label: 'SSH', types: ['host'], indirect: 'command' },
  { id: 'run', label: 'Run', types: ['command'] },
])

const harness = (options = {}) => create_command({ objects: OBJECTS, actions: ACTIONS, ...options })

const DOCS = create_object({
  id: 'folder:/tmp/docs',
  type: 'folder',
  label: 'Docs',
  payload: { path: '/tmp/docs' },
})

const labels = (pane) => pane.rows.map((row) => row.label)

test('the sentence always renders three panes, the future ones pending', () => {
  const view = harness().view()
  assert.equal(view.stage, 0)
  assert.deepEqual(
    view.panes.map((pane) => pane.role),
    ['object', 'action', 'indirect'],
  )
  assert.deepEqual(
    view.panes.map((pane) => pane.open),
    [true, true, true],
  )
  assert.deepEqual(
    view.panes.map((pane) => pane.active),
    [true, false, false],
  )
  assert.deepEqual(
    view.panes.map((pane) => pane.pending),
    [false, true, true],
  )
  assert.equal(view.panes[0].rows.length, OBJECTS.length)
  assert.equal(view.subtitle, '6 objects · 4 actions')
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
  assert.equal(result.effect.fields, null)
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
  assert.equal(view.panes[0].pending, false)
  assert.equal(view.panes[1].active, true)
  assert.equal(view.panes[1].rows[0].label, 'Open')
  assert.equal(view.panes[1].rows[0].hint, '')
  assert.deepEqual(labels(view.panes[1]).sort(), ['Open', 'Open With'])
})

test('shift+tab retreats from the verb pane without losing the object', () => {
  const command = harness()
  command.key({ type: 'query', text: 'term' })
  command.key({ type: 'next' })
  const outcome = command.key({ type: 'prev' })
  assert.equal(outcome.changed, true)
  const view = command.view()
  assert.equal(view.stage, 0)
  assert.equal(view.panes[0].query, 'term')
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
  assert.equal(indirect.pending, false)
  assert.equal(command.view().panes[1].chosen, 'Open With')
  assert.deepEqual(labels(indirect).sort(), ['Code', 'Files', 'Terminal'])
  assert.ok(!labels(indirect).includes('host1'))
  assert.ok(indirect.rows.every((row) => row.hint === 'application'))

  const result = command.key({ type: 'run' })
  assert.equal(result.effect.action.id, 'open-with')
  assert.equal(result.effect.indirect.id, 'term')
  assert.equal(result.effect.object.id, 'term')
})

test('the argument pane takes every type an indirect declaration names', () => {
  const actions = valid_actions([
    { id: 'open', label: 'Open', types: ['file', 'media'] },
    { id: 'place', label: 'Place', types: ['file'], indirect: ['folder', 'application'] },
  ])
  const objects = valid_objects([
    { id: 'f1', type: 'file', label: 'a.txt' },
    { id: 'd1', type: 'folder', label: 'Docs' },
    { id: 'a1', type: 'application', label: 'Terminal' },
    { id: 'h1', type: 'host', label: 'host1' },
  ])
  const command = create_command({ objects, actions })
  command.key({ type: 'query', text: 'a.txt' })
  command.key({ type: 'next' })
  command.key({ type: 'query', text: 'place' })
  command.key({ type: 'run' })
  assert.deepEqual(labels(command.view().panes[2]).sort(), ['Docs', 'Terminal'])
})

test('an any-typed indirect offers every object', () => {
  const actions = valid_actions([{ id: 'mix', label: 'Mix', types: ['file'], indirect: '*' }])
  const objects = valid_objects([
    { id: 'f1', type: 'file', label: 'a.txt' },
    { id: 'h1', type: 'host', label: 'host1' },
  ])
  const command = create_command({ objects, actions })
  command.key({ type: 'query', text: 'a.txt' })
  command.key({ type: 'next' })
  command.key({ type: 'run' })
  assert.deepEqual(labels(command.view().panes[2]).sort(), ['a.txt', 'host1'])
})

test('a folder argument offers file-system folders, the recent one first', () => {
  const objects = valid_objects([
    { id: 'folder:/home/u/Documents', type: 'folder', label: 'Documents', payload: { path: '/home/u/Documents' } },
    { id: 'folder:/home/u/Downloads', type: 'folder', label: 'Downloads', payload: { path: '/home/u/Downloads' } },
    { id: 'file:/home/u/a.txt', type: 'file', label: 'a.txt', payload: { path: '/home/u/a.txt' } },
  ])
  const actions = valid_actions([
    { id: 'open', label: 'Open', types: ['file', 'folder'] },
    { id: 'copy', label: 'Copy', types: ['file'], indirect: 'folder' },
  ])
  const entries = { 'object:folder:/home/u/Downloads': { count: 5, at: 0 } }
  const usage = create_usage({ entries, clock: () => 0 })
  const command = create_command({ objects, actions, usage, clock: () => 0 })
  command.key({ type: 'query', text: 'a.txt' })
  command.key({ type: 'next' })
  command.key({ type: 'query', text: 'copy' })
  command.key({ type: 'run' })
  const pane = command.view().panes[2]
  assert.deepEqual(labels(pane), ['Downloads', 'Documents'])
  assert.ok(pane.rows.every((row) => row.kind === 'folder'))
  assert.ok(pane.rows.every((row) => row.hint === 'folder'))
})

test('an action with fields opens an inline form in the verb pane', () => {
  const actions = valid_actions([
    { id: 'open', label: 'Open', types: ['file'] },
    { id: 'rename', label: 'Rename', types: ['file'], fields: [{ name: 'name', label: 'New name' }] },
  ])
  const command = create_command({ objects: OBJECTS, actions })
  command.key({ type: 'query', text: 'notes' })
  command.key({ type: 'next' })
  command.key({ type: 'query', text: 'rename' })
  const opened = command.key({ type: 'run' })
  assert.equal(opened.effect, null)
  const view = command.view()
  assert.equal(view.stage, 1)
  assert.deepEqual(labels(view.panes[1]), [])
  assert.equal(view.panes[1].form.action, 'rename')
  assert.deepEqual(
    view.panes[1].form.fields.map((field) => ({ label: field.label, secret: field.secret, active: field.active })),
    [{ label: 'New name', secret: false, active: true }],
  )

  command.key({ type: 'append', text: 'draft' })
  assert.equal(command.view().panes[1].form.fields[0].value, 'draft')
  const result = command.key({ type: 'run' })
  assert.equal(result.effect.type, 'run')
  assert.equal(result.effect.action.id, 'rename')
  assert.deepEqual(result.effect.fields, { name: 'draft' })
})

test('a multi-field form tab walks the fields and enter submits the last', () => {
  const actions = valid_actions([
    {
      id: 'save',
      label: 'Save As',
      types: ['file'],
      fields: [
        { name: 'name', label: 'Name' },
        { name: 'pin', label: 'PIN', secret: true },
      ],
    },
  ])
  const command = create_command({ objects: OBJECTS, actions })
  command.key({ type: 'query', text: 'notes' })
  command.key({ type: 'next' })
  command.key({ type: 'run' })
  command.key({ type: 'append', text: 'copy' })
  command.key({ type: 'next' })
  const form = command.view().panes[1].form
  assert.equal(form.index, 1)
  assert.equal(form.fields[1].secret, true)
  assert.equal(form.fields[1].active, true)
  command.key({ type: 'append', text: '1234' })
  command.key({ type: 'backspace' })
  const result = command.key({ type: 'run' })
  assert.deepEqual(result.effect.fields, { name: 'copy', pin: '123' })
})

test('escape cancels the form and returns to the verb list', () => {
  const actions = valid_actions([
    { id: 'open', label: 'Open', types: ['file'] },
    { id: 'rename', label: 'Rename', types: ['file'], fields: [{ name: 'name', label: 'New name' }] },
  ])
  const command = create_command({ objects: OBJECTS, actions })
  command.key({ type: 'query', text: 'notes' })
  command.key({ type: 'next' })
  command.key({ type: 'query', text: 'rename' })
  command.key({ type: 'run' })
  const cancelled = command.key({ type: 'dismiss' })
  assert.equal(cancelled.effect, null)
  assert.equal(cancelled.changed, true)
  const view = command.view()
  assert.equal(view.stage, 1)
  assert.equal(view.panes[1].form, null)
  assert.deepEqual(labels(view.panes[1]), ['Rename'])
})

test('a form before an argument carries its fields into the run effect', () => {
  const actions = valid_actions([
    {
      id: 'move',
      label: 'Move',
      types: ['file'],
      indirect: 'folder',
      fields: [{ name: 'suffix', label: 'Suffix' }],
    },
  ])
  const objects = valid_objects([
    { id: 'f1', type: 'file', label: 'a.txt', payload: { path: '/tmp/a.txt' } },
    { id: 'd1', type: 'folder', label: 'Docs', payload: { path: '/tmp/docs' } },
  ])
  const command = create_command({ objects, actions })
  command.key({ type: 'query', text: 'a.txt' })
  command.key({ type: 'next' })
  command.key({ type: 'run' })
  command.key({ type: 'append', text: 'bak' })
  const stepped = command.key({ type: 'run' })
  assert.equal(stepped.effect, null)
  assert.equal(command.view().stage, 2)
  const result = command.key({ type: 'run' })
  assert.equal(result.effect.action.id, 'move')
  assert.equal(result.effect.indirect.id, 'd1')
  assert.deepEqual(result.effect.fields, { suffix: 'bak' })
})

test('run collection emits a browse effect instead of an exec callback', () => {
  const objects = valid_objects([
    { id: 'collection:fav', type: 'collection', label: 'Favourites', payload: { paths: ['/a', '/b'] } },
  ])
  const actions = valid_actions([{ id: 'collection-run', label: 'Run Collection', types: ['collection'] }])
  const command = create_command({ objects, actions })
  command.key({ type: 'next' })
  const result = command.key({ type: 'run' })
  assert.equal(result.changed, false)
  assert.equal(result.effect.type, 'browse')
  assert.equal(result.effect.object.id, 'collection:fav')
})

test('enter on a folder emits a browse effect instead of opening it', () => {
  const objects = valid_objects([
    { id: 'folder:/tmp/docs', type: 'folder', label: 'Docs', payload: { path: '/tmp/docs' } },
  ])
  const command = create_command({ objects, actions: ACTIONS })
  const result = command.key({ type: 'run' })
  assert.equal(result.changed, false)
  assert.equal(result.effect.type, 'browse')
  assert.equal(result.effect.object.id, 'folder:/tmp/docs')
  assert.equal(command.view().stage, 0)
})

test('a scoped command lists children after a parent row and pops on backspace', () => {
  const children = [
    create_object({ id: 'folder:/tmp/docs/sub', type: 'folder', label: 'sub', payload: { path: '/tmp/docs/sub' } }),
    create_object({ id: 'file:/tmp/docs/a.txt', type: 'file', label: 'a.txt', payload: { path: '/tmp/docs/a.txt' } }),
  ]
  const command = harness()
  command.key({ type: 'query', text: 'term' })
  assert.equal(command.enter_scope({ parent: DOCS, objects: children }), true)
  const view = command.view()
  assert.equal(view.stage, 0)
  assert.equal(view.scope, 1)
  assert.deepEqual(labels(view.panes[0]), ['..', 'sub', 'a.txt'])
  assert.equal(view.panes[0].rows[0].detail, 'Docs')
  assert.equal(view.panes[0].query, '')

  command.key({ type: 'query', text: 'a' })
  assert.deepEqual(labels(command.view().panes[0]).sort(), ['..', 'a.txt'])
  command.key({ type: 'backspace' })
  assert.equal(command.view().scope, 1)
  command.key({ type: 'backspace' })
  assert.equal(command.view().scope, 0)
  assert.equal(command.view().panes[0].query, 'term')
  assert.deepEqual(labels(command.view().panes[0]), ['Terminal'])
})

test('enter on the parent row returns to the enclosing scope', () => {
  const command = harness()
  command.enter_scope({ parent: DOCS, objects: [] })
  assert.equal(command.view().panes[0].rows[0].label, '..')
  const outcome = command.key({ type: 'run' })
  assert.equal(outcome.changed, true)
  assert.equal(outcome.effect, null)
  assert.equal(command.view().scope, 0)
})

test('a nested scope keeps a small stack so backspace walks all the way out', () => {
  const outer = create_object({ id: 'folder:/tmp', type: 'folder', label: '/tmp', payload: { path: '/tmp' } })
  const inner = create_object({ id: 'folder:/tmp/docs', type: 'folder', label: 'docs', payload: { path: '/tmp/docs' } })
  const command = harness()
  command.enter_scope({ parent: outer, objects: [inner] })
  command.enter_scope({ parent: inner, objects: [] })
  assert.equal(command.view().scope, 2)
  command.key({ type: 'backspace' })
  assert.equal(command.view().scope, 1)
  command.key({ type: 'backspace' })
  assert.equal(command.view().scope, 0)
  assert.equal(command.key({ type: 'backspace' }).changed, false)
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

test('leaving the argument pane via tab returns to a fresh object stage', () => {
  const command = harness()
  command.key({ type: 'query', text: 'term' })
  command.key({ type: 'next' })
  command.key({ type: 'query', text: 'with' })
  command.key({ type: 'next' })
  command.key({ type: 'next' })
  const view = command.view()
  assert.equal(view.stage, 0)
  assert.deepEqual(
    view.panes.map((pane) => pane.active),
    [true, false, false],
  )
  assert.equal(view.panes[1].chosen, '')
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

test('object rows carry the default action as their trailing hint', () => {
  const command = harness()
  command.key({ type: 'query', text: 'term' })
  assert.equal(command.view().panes[0].rows[0].hint, 'Open')
  command.key({ type: 'query', text: 'host1' })
  assert.equal(command.view().panes[0].rows[0].hint, 'SSH')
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
