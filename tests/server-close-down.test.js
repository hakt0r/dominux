// server-close-down — a retained pixmap keeps its pixels across connection
// teardown, so a wallpaper setter that exits with RetainPermanent does not
// blank the root window.

import { assert, test } from 'test:runner'
import { get_owner, set_owner } from 'rt:x11/server/selections.js'
import { create_state } from '../src/server/state.js'
import { destroy_window } from '../src/server/loop/reap.js'
import { free_resources } from '../src/server/connection.js'

const fixture = (mode) => {
  const client = { id: 7, closeDownMode: mode, closed: true }
  const pixmap = { id: 0x700001, type: 'pixmap', owner: client.id, width: 8, height: 8 }
  const root = {
    id: 0x200001,
    type: 'window',
    owner: 0,
    attributes: { backgroundPixmap: pixmap.id },
    backgroundState: { pixmap: pixmap.id, pixel: 0 },
    backgroundSource: pixmap,
  }
  const state = {
    clients: [client],
    resources: new Map([[pixmap.id, pixmap], [root.id, root]]),
    xiSelections: new Map(),
  }
  return { client, pixmap, root, state }
}

await test('connection teardown keeps a RetainPermanent pixmap and its image', () => {
  const { client, pixmap, root, state } = fixture(1)
  free_resources(state, client, () => {})
  assert.equal(state.resources.get(pixmap.id), pixmap, 'the wallpaper pixmap survives')
  assert.equal(pixmap.owner, 0, 'the retained pixmap becomes unowned')
  assert.equal(root.attributes.backgroundPixmap, pixmap.id, 'the root keeps referencing it')
  assert.equal(root.backgroundSource, pixmap, 'the cached background source survives')
})

await test('DestroyAll still releases the pixmap and its background reference', () => {
  const { client, pixmap, root, state } = fixture(0)
  free_resources(state, client, () => {})
  assert.equal(state.resources.has(pixmap.id), false, 'the pixmap is freed')
  assert.equal(root.attributes.backgroundPixmap, 0, 'the root background reference is cleared')
  assert.equal(root.backgroundSource, null, 'the cached background source is dropped')
})

await test('tearing down a window releases the selections it owned', () => {
  const state = create_state({ width: 16, height: 8 })
  const root = state.resources.get(state.screen.root)
  const window = {
    id: 0x2a00001,
    type: 'window',
    owner: 0,
    parent: root.id,
    children: [],
    x: 0,
    y: 0,
    width: 16,
    height: 8,
    borderWidth: 0,
    mapped: false,
    attributes: {},
  }
  state.resources.set(window.id, window)
  root.children.push(window.id)
  const atom = state.atoms.intern('WM_Sn')
  set_owner(state, atom, window.id, 0)
  destroy_window(state, window, true)
  assert.equal(get_owner(state, atom), null, 'the WM selection is released with its owner window')
})
