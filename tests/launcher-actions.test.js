// launcher actions and catalog — the shared verbs, the per-application verbs a
// .desktop file declares, and the merge of several object sources.

import { assert, test } from 'test:runner'
import { actions_for_objects, desktop_actions, GENERIC_ACTIONS } from '../src/launcher/actions.js'
import { build_catalog, merge_objects } from '../src/launcher/catalog.js'
import { applies, valid_objects } from '../src/launcher/model.js'
import { actions_for } from '../src/launcher/results.js'

const app = (raw = {}) =>
  valid_objects([
    {
      id: 'app:term',
      type: 'application',
      label: 'Terminal',
      payload: {
        path: '/x/term.desktop',
        exec: 'gnome-terminal',
        actions: [
          { id: 'new-window', label: 'New Window', exec: 'gnome-terminal --window' },
          { id: 'server', label: 'Server', exec: 'gnome-terminal -- server' },
        ],
        ...raw,
      },
    },
  ])[0]

const media_object = (kind, mime) =>
  valid_objects([{
    id: `media:/x/file.${kind}`,
    type: 'media',
    label: 'file',
    payload: { path: `/x/file.${kind}`, mime, size: 1, media: kind },
  }])[0]

test('media verbs are chosen by the payload kind, not the object type', () => {
  const actions = actions_for_objects([media_object('video', 'video/mp4')])
  const ids = (kind, mime) => actions_for(media_object(kind, mime), '', actions).map((action) => action.id)
  assert.ok(ids('video', 'video/mp4').includes('play'))
  assert.ok(!ids('video', 'video/mp4').includes('view'))
  assert.ok(!ids('video', 'video/mp4').includes('edit'))
  assert.ok(ids('audio', 'audio/flac').includes('play'))
  assert.ok(ids('image', 'image/png').includes('view'))
  assert.ok(!ids('image', 'image/png').includes('play'))
  assert.ok(ids('document', 'application/pdf').includes('view'))
  assert.ok(ids('document', 'text/plain').includes('edit'))
  assert.ok(!ids('document', 'application/pdf').includes('edit'))
})

test('the generic verbs cover the object types the catalog produces', () => {
  const ids = GENERIC_ACTIONS.map((action) => action.id)
  assert.deepEqual(ids, [
    'open',
    'open-with',
    'run',
    'run-in-terminal',
    'ssh',
    'reveal',
    'play',
    'view',
    'edit',
    'copy',
    'move',
    'rename',
    'duplicate',
    'trash',
    'compress',
    'collection-run',
    'invoke',
    'encode-url',
    'uppercase-text',
    'lowercase-text',
    'append-text',
  ])
  const open = GENERIC_ACTIONS.find((action) => action.id === 'open')
  assert.ok(applies(open, 'application'))
  assert.ok(applies(open, 'folder'))
  assert.ok(!applies(open, 'host'))
  const with_arg = GENERIC_ACTIONS.find((action) => action.id === 'open-with')
  assert.equal(with_arg.indirect, 'application')
  assert.ok(applies(GENERIC_ACTIONS.find((action) => action.id === 'play'), 'media'))
  assert.ok(!applies(GENERIC_ACTIONS.find((action) => action.id === 'play'), 'file'))
})

test('copy and move take a folder argument and rename asks for a name field', () => {
  const copy = GENERIC_ACTIONS.find((action) => action.id === 'copy')
  const move = GENERIC_ACTIONS.find((action) => action.id === 'move')
  const rename = GENERIC_ACTIONS.find((action) => action.id === 'rename')
  const run = GENERIC_ACTIONS.find((action) => action.id === 'collection-run')
  assert.equal(copy.indirect, 'folder')
  assert.equal(move.indirect, 'folder')
  assert.deepEqual(rename.fields, [{ name: 'name', label: 'New name', secret: false, value: null, default: null }])
  assert.equal(run.indirect, null)
  assert.deepEqual(run.types, ['collection'])
  const ssh = GENERIC_ACTIONS.find((action) => action.id === 'ssh')
  assert.deepEqual(ssh.indirect, ['command', 'text'])
  const append = GENERIC_ACTIONS.find((action) => action.id === 'append-text')
  assert.equal(append.indirect, 'file')
  assert.deepEqual(append.types, ['text'])
})

test('desktop actions are bound to their object and carry the file Exec', () => {
  const actions = desktop_actions(app())
  assert.deepEqual(actions.map((action) => action.label), ['New Window', 'Server'])
  assert.equal(actions[0].object, 'app:term')
  assert.equal(actions[0].exec, 'gnome-terminal --window')
  assert.deepEqual(actions[0].types, ['application'])
})

test('an object without declared actions adds none', () => {
  assert.deepEqual(desktop_actions(app({ actions: [] })), [])
  assert.deepEqual(desktop_actions(app({ actions: null })), [])
  assert.deepEqual(desktop_actions(null), [])
  assert.deepEqual(desktop_actions(valid_objects([{ id: 'h', type: 'host' }])[0]), [])
})

test('actions for objects is the generics plus one set per application', () => {
  const actions = actions_for_objects([app(), app({ actions: [] })])
  assert.equal(actions.length, GENERIC_ACTIONS.length + 2)
})

test('merge_objects keeps the first occurrence of an id', () => {
  const merged = merge_objects([
    valid_objects([{ id: 'a', label: 'A1' }, { id: 'b', label: 'B' }]),
    valid_objects([{ id: 'a', label: 'A2' }, { id: 'c', label: 'C' }]),
  ])
  assert.deepEqual(merged.map((object) => object.label), ['A1', 'B', 'C'])
})

test('build_catalog freezes the objects and derives the verbs', () => {
  const catalog = build_catalog([app()])
  assert.ok(Object.isFrozen(catalog))
  assert.ok(Object.isFrozen(catalog.objects))
  assert.equal(catalog.objects.length, 1)
  assert.ok(catalog.actions.some((action) => action.id === 'desktop:app:term:new-window'))
  assert.equal(build_catalog().objects.length, 0)
})
