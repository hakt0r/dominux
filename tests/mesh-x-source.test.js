// mesh-x-source — window metadata extraction through x-windows and the
// DAMAGE/GetImage frame path through source-x, over an injectable X server.

import { assert, test } from 'test:runner'
import { create_window_reader } from '../src/mesh/x-windows.js'
import {
  CLIENT_LIST,
  EXTRA,
  GET_WINDOW_ATTRIBUTES,
  INTERN_ATOM,
  make_fake_x,
  setup_window_meta,
} from './mesh-x-source-helpers.js'

await test('window reader lists top levels with title, class, type, hints and transient parent', async () => {
  const connection = make_fake_x()
  setup_window_meta(connection)
  const reader = create_window_reader({ connection, host: 'desktop-a', display: ':1' })
  const windows = await reader.list()
  assert.deepEqual(windows.map((item) => item.window), [
    'desktop-a/1/0x400001',
    'desktop-a/1/0x400002',
    'desktop-a/1/0x400004',
  ])
  const normal = windows[0]
  assert.equal(normal.title, 'Terminal')
  assert.deepEqual(normal.class, ['xterm', 'XTerm'])
  assert.deepEqual(normal.geometry, { x: 10, y: 20, width: 100, height: 80, border: 0 })
  assert.equal(normal.override_redirect, false)
  assert.equal(normal.wm_type, 'normal')
  assert.equal(normal.transient_for, null)
  assert.deepEqual(normal.size_hints, { min_w: 40, min_h: 30, max_w: 800, max_h: 600 })

  const popup = windows[1]
  assert.equal(popup.title, 'Menu')
  assert.equal(popup.override_redirect, true)
  assert.equal(popup.wm_type, 'menu')
  assert.equal(popup.transient_for, 'desktop-a/1/0x400001')
  assert.equal(popup.parent, 'desktop-a/1/0x400001')

  const extra = windows[2]
  assert.equal(extra.title, 'Extra')
  assert.equal(extra.wm_type, 'normal')

  const only_normal = create_window_reader({
    connection,
    host: 'desktop-a',
    display: ':1',
    include_override_redirect: false,
  })
  const filtered = await only_normal.list()
  assert.equal(filtered.some((item) => item.override_redirect), false)

  assert.equal(reader.xid_of('desktop-a/1/0x400001'), CLIENT_LIST)
  assert.equal(reader.xid_of('desktop-b/1/0x400001'), null)
  assert.equal(await reader.meta('desktop-b/1/0x400001'), null)
  assert.equal((await reader.meta('desktop-a/1/0x400004')).title, 'Extra')
})

await test('window reader falls back to InternAtom round trips and reports unreadable windows as null', async () => {
  const connection = make_fake_x({ with_intern_atoms: false })
  setup_window_meta(connection)
  const reader = create_window_reader({ connection, host: 'desktop-a', display: ':1' })
  const windows = await reader.list()
  assert.equal(windows.length, 3)
  assert.equal(connection.roundtrips.some((packet) => packet[0] === INTERN_ATOM), true)

  const failing = make_fake_x({ with_intern_atoms: false, fail_opcode: GET_WINDOW_ATTRIBUTES })
  failing.set_text(EXTRA, 'WM_NAME', 'STRING', 'x')
  const broken = create_window_reader({ connection: failing, host: 'desktop-a', display: ':1' })
  const listed = await broken.list()
  assert.deepEqual(listed, [])
  assert.equal(await broken.meta('desktop-a/1/0x400004'), null)
})
