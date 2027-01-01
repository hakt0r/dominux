// launcher model — object and action records, type rules and the default verb.

import { assert, test } from 'test:runner'
import {
  ANY,
  applies,
  create_action,
  create_object,
  default_action,
  find_action,
  TYPES,
  valid_actions,
  valid_objects,
} from '../src/launcher/model.js'

test('an object needs an id and falls back to it for the label', () => {
  assert.equal(create_object({}), null)
  assert.equal(create_object({ id: '   ' }), null)
  const object = create_object({ id: '  term  ' })
  assert.equal(object.id, 'term')
  assert.equal(object.label, 'term')
  assert.equal(object.type, 'file')
  assert.equal(object.detail, '')
  assert.equal(object.source, '')
  assert.deepEqual(object.keywords, [])
})

test('keywords are trimmed, deduped case-insensitively and frozen', () => {
  const object = create_object({ id: 'a', keywords: [' Shell ', 'shell', '', 'Term', null] })
  assert.deepEqual(object.keywords, ['Shell', 'Term'])
  assert.ok(Object.isFrozen(object.keywords))
  assert.ok(Object.isFrozen(object))
})

test('unknown object types become files and labels are kept verbatim otherwise', () => {
  assert.equal(create_object({ id: 'a', type: 'nope' }).type, 'file')
  assert.equal(create_object({ id: 'a', type: 'host' }).type, 'host')
  assert.equal(create_object({ id: 'a', label: '  Firefox  ' }).label, 'Firefox')
})

test('an action applies to its declared types or to everything', () => {
  const broad = create_action({ id: 'open', label: 'Open', types: ['application', 'file'] })
  const narrow = create_action({ id: 'run', label: 'Run' })
  assert.equal(narrow.types.length, 1)
  assert.equal(narrow.types[0], ANY)
  assert.ok(applies(broad, 'application'))
  assert.ok(!applies(broad, 'host'))
  assert.ok(applies(narrow, 'host'))
})

test('indirect types are validated, deduped and the wildcard survives', () => {
  assert.equal(create_action({ id: 'a', indirect: 'application' }).indirect, 'application')
  assert.equal(create_action({ id: 'a', indirect: ANY }).indirect, ANY)
  assert.equal(create_action({ id: 'a', indirect: 'nope' }).indirect, 'file')
  assert.deepEqual(create_action({ id: 'a', indirect: ['folder', 'application', 'folder'] }).indirect, [
    'folder',
    'application',
  ])
  assert.equal(create_action({ id: 'a', indirect: [] }).indirect, null)
  assert.equal(create_action({ id: 'a' }).indirect, null)
  assert.equal(create_action({ id: 'a', indirect: '' }).indirect, null)
})

test('the default verb follows the type and falls back to open', () => {
  assert.equal(default_action('application'), 'open')
  assert.equal(default_action('command'), 'run')
  assert.equal(default_action('host'), 'ssh')
  assert.equal(default_action('media'), 'play')
  assert.equal(default_action('collection'), 'collection-run')
  assert.equal(default_action('action'), 'invoke')
  assert.equal(default_action('text'), 'encode-url')
  assert.equal(default_action('nope'), 'open')
})

test('media, collection and launcher actions are first-class object types', () => {
  assert.deepEqual(TYPES, [
    'application',
    'command',
    'file',
    'folder',
    'host',
    'media',
    'collection',
    'action',
    'text',
  ])
  assert.equal(create_object({ id: 'm', type: 'media' }).type, 'media')
  assert.equal(create_object({ id: 'c', type: 'collection' }).type, 'collection')
  assert.equal(create_object({ id: 'a', type: 'action' }).type, 'action')
  assert.equal(create_object({ id: 't', type: 'text' }).type, 'text')
})

test('action fields are normalised, deduped by name and frozen', () => {
  const action = create_action({
    id: 'rename',
    fields: [
      { name: 'name', label: 'New name' },
      { name: '', label: 'broken' },
      { name: 'secret', label: 'PIN', secret: true, value: '0000' },
    ],
  })
  assert.deepEqual(action.fields, [
    { name: 'name', label: 'New name', secret: false, value: null, default: null },
    { name: 'secret', label: 'PIN', secret: true, value: '0000', default: '0000' },
  ])
  assert.ok(Object.isFrozen(action.fields))
  assert.ok(Object.isFrozen(action.fields[0]))
  assert.deepEqual(create_action({ id: 'a' }).fields, [])
})

test('actions are found by id and missing ids are null', () => {
  const actions = valid_actions([{ id: 'open', label: 'Open' }, { id: '', label: 'bad' }])
  assert.equal(actions.length, 1)
  assert.equal(find_action(actions, 'open').id, 'open')
  assert.equal(find_action(actions, 'nope'), null)
  assert.equal(valid_objects([{ id: 'a' }, null, { id: '' }]).length, 1)
})

test('action runs are kept only when callable', () => {
  const run = () => true
  assert.equal(create_action({ id: 'a', run }).run, run)
  assert.equal(create_action({ id: 'a', run: 'nope' }).run, null)
})

test('an action may be bound to a single object', () => {
  assert.equal(create_action({ id: 'a', object: 'app:term' }).object, 'app:term')
  assert.equal(create_action({ id: 'a' }).object, null)
  assert.equal(create_action({ id: 'a', object: '   ' }).object, null)
})

test('an action may carry its own Exec string', () => {
  assert.equal(create_action({ id: 'a', exec: 'term --window' }).exec, 'term --window')
  assert.equal(create_action({ id: 'a' }).exec, null)
  assert.equal(create_action({ id: 'a', exec: '  ' }).exec, null)
})

test('an action may carry a command argv template', () => {
  assert.deepEqual(create_action({ id: 'a', command: ['echo', '{path}'] }).command, ['echo', '{path}'])
  assert.deepEqual(create_action({ id: 'a', command: 'echo {path}' }).command, ['echo', '{path}'])
  assert.equal(create_action({ id: 'a', command: [] }).command, null)
  assert.equal(create_action({ id: 'a' }).command, null)
})
