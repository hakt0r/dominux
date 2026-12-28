// launcher catalog — merging the object sources and deriving the verbs, now
// including the file, media and collection sources.

import { assert, test } from 'test:runner'
import { build_catalog, merge_objects } from '../src/launcher/catalog.js'
import { applies, valid_objects } from '../src/launcher/model.js'

const objects = (entries) => valid_objects(entries)

test('merge_objects keeps the first occurrence of an id across sources', () => {
  const merged = merge_objects([
    objects([{ id: 'file:/a', label: 'A', type: 'file' }]),
    objects([{ id: 'media:/a.mp4', label: 'a.mp4', type: 'media' }, { id: 'file:/a', label: 'A2', type: 'file' }]),
  ])
  assert.deepEqual(merged.map((entry) => entry.label), ['A', 'a.mp4'])
})

test('build_catalog derives the verbs for every type it carries', () => {
  const catalog = build_catalog(
    objects([
      { id: 'file:/a.txt', type: 'file', label: 'a.txt' },
      { id: 'media:/b.mp4', type: 'media', label: 'b.mp4' },
      { id: 'collection:faves', type: 'collection', label: 'Faves' },
    ]),
  )
  assert.ok(Object.isFrozen(catalog.objects))
  assert.ok(catalog.actions.some((action) => action.id === 'play' && applies(action, 'media')))
  assert.ok(catalog.actions.some((action) => action.id === 'copy' && applies(action, 'file')))
  assert.ok(catalog.actions.some((action) => action.id === 'collection-run' && applies(action, 'collection')))
  assert.ok(!catalog.actions.some((action) => action.id === 'collection-run' && applies(action, 'file')))
})

test('an empty merge builds an empty but usable catalog', () => {
  const catalog = build_catalog(merge_objects([]))
  assert.deepEqual(catalog.objects, [])
  assert.ok(catalog.actions.length > 0)
})
