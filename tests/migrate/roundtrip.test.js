// roundtrip — snapshot, frame, restore, and compare the migratable world.

import { assert, test } from 'test:runner'
import { create_state, ROOT_WINDOW } from '../../src/server/state.js'
import { install_extensions } from '../../src/server/extensions.js'
import { create_client, receive, take_output } from '../../src/server/connection.js'
import { create_window } from 'rt:x11/server/windows.js'
import { change_property, get_property } from 'rt:x11/server/properties.js'
import { set_owner } from 'rt:x11/server/selections.js'
import { ANY_MODIFIER, grab_button } from 'rt:x11/server/grabs.js'
import { CORE, EVENT_MASK, GRAB_MODE } from 'rt:x11/server/protocol/opcodes.js'
import { drawable_image } from '../../src/server/drawables.js'
import { renderer_of } from '../../src/server/render_ops.js'
import { snapshot_state } from '../../src/server/migrate/snapshot.js'
import { decode_snapshot, encode_snapshot } from '../../src/server/migrate/wire.js'
import { restore_state } from '../../src/server/migrate/restore.js'
import { LOST } from '../../src/server/migrate/plan.js'
import { request, setup_request } from '../wire.js'

const PIXEL_BYTES = new Uint8Array([
  0x01,
  0x02,
  0x03,
  0xff,
  0x04,
  0x05,
  0x06,
  0xff,
  0x07,
  0x08,
  0x09,
  0xff,
  0x0a,
  0x0b,
  0x0c,
  0xff,
])

const headless = (options) => {
  const state = create_state(options)
  state.backend = { headless: true, display: { poll_fds: [] } }
  return state
}

const open = () => {
  const state = headless({ width: 64, height: 32, config: { noauth: true } })
  install_extensions(state)
  const client = create_client(state, 0, 'alpha')
  receive(state, client, setup_request())
  take_output(client)
  for (let index = 0; index < 3; index++) receive(state, client, request(CORE.NoOperation, 0))
  return { state, client }
}

const add_colormap = (state, client, id) => {
  state.resources.set(id, {
    type: 'colormap',
    id,
    owner: client.id,
    screen: ROOT_WINDOW,
    visual: 0x21,
    entries: new Map([[0x112233, { red: 0x1111, green: 0x2222, blue: 0x3333 }]]),
  })
}

const add_pixmap = (state, client, id) => {
  const record = { type: 'pixmap', id, owner: client.id, depth: 24, width: 2, height: 2, drawable: true, backend: null }
  state.resources.set(id, record)
  const image = drawable_image(state, record)
  renderer_of(state).queue({
    kind: 'upload',
    image,
    x: 0,
    y: 0,
    width: 2,
    height: 2,
    stride: 8,
    bytes: PIXEL_BYTES,
  })
  return record
}

const build = () => {
  const { state, client } = open()
  const root = state.resources.get(ROOT_WINDOW)
  const atoms = {
    name: state.atoms.intern('WM_NAME'),
    string: state.atoms.intern('STRING'),
    custom: state.atoms.intern('DOMINUX_MIGRATION_TEST'),
    selection: state.atoms.intern('PRIMARY'),
  }
  const parent = create_window(state, client, root, client.base | 1, {
    x: 0,
    y: 0,
    width: 40,
    height: 30,
    borderWidth: 0,
    depth: 24,
    windowClass: 1,
    visual: 0x21,
    attributes: {},
  })
  const child = create_window(state, client, parent, client.base | 2, {
    x: 5,
    y: 6,
    width: 10,
    height: 8,
    borderWidth: 2,
    depth: 24,
    windowClass: 1,
    visual: 0x21,
    attributes: { backgroundPixel: 0x112233, eventMasks: new Map([[client.id, EVENT_MASK.Exposure]]) },
  })
  const sibling = create_window(state, client, root, client.base | 3, {
    x: 20,
    y: 2,
    width: 12,
    height: 9,
    borderWidth: 1,
    depth: 24,
    windowClass: 1,
    visual: 0x21,
    attributes: {},
  })
  parent.mapped = true
  child.mapped = true
  sibling.mapped = true
  root.children = [sibling.id, parent.id]
  change_property(state, child, atoms.name, atoms.string, 8, new TextEncoder().encode('migrate'), 0)
  add_colormap(state, client, client.base | 4)
  state.resources.set(client.base | 5, {
    type: 'gc',
    id: client.base | 5,
    owner: client.id,
    depth: 24,
    values: { foreground: 0xffffff, lineWidth: 2 },
  })
  add_pixmap(state, client, client.base | 6)
  state.resources.set(client.base | 7, {
    type: 'damage',
    id: client.base | 7,
    owner: client.id,
    drawable: child.id,
    rects: [{ x: 1, y: 2, width: 3, height: 4 }],
    level: 0,
    notify: true,
  })
  state.resources.set(client.base | 8, {
    type: 'fence',
    id: client.base | 8,
    owner: client.id,
    drawable: client.base | 6,
    triggered: true,
  })
  set_owner(state, atoms.selection, child.id, 1234)
  grab_button(state, {
    client,
    window: child.id,
    code: 1,
    modifiers: ANY_MODIFIER,
    eventMask: EVENT_MASK.ButtonPress,
    pointerMode: GRAB_MODE.Async,
    keyboardMode: GRAB_MODE.Async,
    confineTo: 0,
    cursor: 0,
    ownerEvents: 0,
  })
  state.focus = child.id
  state.freeClientIds = [7]
  state.input.keyboard.group = 2
  state.input.keyboard.lockedMods = 0x02
  state.randrPrimary = 0x99
  state.clientPointer = new Map([[client.id, 2]])
  state.installedColormaps = new Set([0x20])
  state.keymap = new Map([[9, ['a', 'A']]])
  state.fontPath = ['/usr/share/fonts']
  return { state, client, atoms, parent, child, sibling }
}

const restored_state = (snapshot) =>
  restore_state(snapshot, {
    create_state: (options) => headless(options),
  })

const pixels_of = async (state, id) => {
  const record = state.resources.get(id)
  const renderer = renderer_of(state)
  await renderer.flush({ wait: true })
  const bytes = await renderer.readback(drawable_image(state, record), { x: 0, y: 0, width: 2, height: 2 })
  return [...bytes]
}

await test('snapshot → wire → restore preserves the migratable server state', async () => {
  const live = build()
  const snapshot = await snapshot_state(live.state)
  const bytes = encode_snapshot(snapshot)
  assert.ok(bytes instanceof Uint8Array, 'the snapshot encodes')
  const decoded = decode_snapshot(bytes)
  assert.equal(decoded.ok, true, decoded.error?.message)
  const restored = restored_state(decoded.snapshot)
  assert.equal(restored.ok, true, restored.error?.message)
  const state = restored.state

  assert.equal(state.screen.width, 64, 'the screen geometry moves')
  assert.equal(state.screen.depths.length, live.state.screen.depths.length, 'the depth table moves')
  assert.equal(decoded.snapshot.pixmapFormats.length, 3, 'the pixmap format table is captured')

  const client = state.clients.find((candidate) => candidate.id === live.client.id)
  assert.equal(client.base, live.client.base, 'the resource base is unchanged')
  assert.equal(client.mask, live.client.mask, 'the resource mask is unchanged')
  assert.equal(client.next, live.client.next, 'the next id counter is unchanged')
  assert.equal(client.sequence, live.client.sequence, 'the sequence number survives')
  assert.equal(state.nextClientId, live.state.nextClientId, 'the client id counter survives')
  assert.deepEqual(state.freeClientIds, [7], 'released client ids survive')

  const root = state.resources.get(ROOT_WINDOW)
  assert.deepEqual(root.children, [live.sibling.id, live.parent.id], 'stacking order survives')

  const child = state.resources.get(live.child.id)
  assert.equal(child.parent, live.parent.id, 'the tree parent survives')
  assert.deepEqual(child.children, [], 'children arrays survive')
  assert.equal(child.x, 5, 'x survives')
  assert.equal(child.y, 6, 'y survives')
  assert.equal(child.width, 10, 'width survives')
  assert.equal(child.height, 8, 'height survives')
  assert.equal(child.borderWidth, 2, 'borderWidth survives')
  assert.equal(child.class, 1, 'window class survives')
  assert.equal(child.visual, 0x21, 'visual survives')
  assert.equal(child.mapped, true, 'the map state survives')
  assert.equal(child.attributes.backgroundPixel, 0x112233, 'attributes survive')
  assert.equal(child.attributes.eventMasks.get(live.client.id), EVENT_MASK.Exposure, 'event masks survive')

  const property = get_property(child, live.atoms.name)
  assert.equal(property.format, 8, 'the property format survives')
  assert.equal(new TextDecoder().decode(property.data), 'migrate', 'the property bytes survive')
  assert.equal(state.atoms.intern('DOMINUX_MIGRATION_TEST'), live.atoms.custom, 'custom atom ids survive')
  assert.equal(state.atoms.name(live.atoms.custom), 'DOMINUX_MIGRATION_TEST', 'atom names survive')

  const colormap = state.resources.get(live.client.base | 4)
  assert.deepEqual(
    colormap.entries.get(0x112233),
    { red: 0x1111, green: 0x2222, blue: 0x3333 },
    'colormap entries survive',
  )
  assert.equal(state.resources.get(live.client.base | 5).values.foreground, 0xffffff, 'GC values survive')
  assert.deepEqual(await pixels_of(state, live.client.base | 6), [...PIXEL_BYTES], 'pixmap pixels are re-uploaded')

  const owner = state.selections.get(live.atoms.selection)
  assert.equal(owner.owner, live.child.id, 'selection ownership survives')
  assert.equal(owner.time, 1234, 'selection time survives')
  assert.equal(state.focus, live.child.id, 'input focus survives')
  assert.equal(state.input.keyboard.group, 2, 'the XKB group survives')
  assert.equal(state.input.keyboard.lockedMods, 0x02, 'the XKB locked modifiers survive')

  assert.equal(state.input.grabs.buttons.length, 1, 'the passive grab survives')
  assert.equal(state.input.grabs.buttons[0].window, live.child.id, 'the grab window survives')
  assert.equal(state.input.grabs.buttons[0].client.id, live.client.id, 'the grab owner survives')

  assert.equal(state.randrPrimary, 0x99, 'RANDR primary moves')
  assert.equal(state.clientPointer.get(live.client.id), 2, 'XI2 client pointers move')
  assert.equal(state.installedColormaps.has(0x20), true, 'installed colormaps move')
  assert.deepEqual(state.keymap.get(9), ['a', 'A'], 'keymap overrides move')
  assert.deepEqual(state.fontPath, ['/usr/share/fonts'], 'the font path moves')
  assert.equal(state.time, live.state.time, 'the X time base moves')
})

await test('a fence is reported lost and omitted rather than restored half-alive', async () => {
  const live = build()
  const snapshot = await snapshot_state(live.state)
  const restored = restored_state(snapshot)
  const fenceId = live.client.base | 8
  assert.equal(restored.state.resources.has(fenceId), false, 'the fd-backed fence is not recreated')
  const lost = restored.plan.entries.filter((entry) => entry.status === LOST).map((entry) => entry.id)
  assert.ok(lost.includes(fenceId), 'the plan names the lost fence')
  assert.match(restored.report, /fence/, 'the report is human-readable')
})

await test('the damaged damage object is attached to the destination damage map', async () => {
  const live = build()
  const snapshot = await snapshot_state(live.state)
  const restored = restored_state(snapshot)
  const damage = restored.state.resources.get(live.client.base | 7)
  assert.equal(damage.drawable, live.child.id, 'the damage target survives')
  assert.deepEqual(damage.rects, [{ x: 1, y: 2, width: 3, height: 4 }], 'pending damage survives')
  assert.equal(typeof damage.add, 'function', 'the destination can accumulate new damage')
  assert.equal(restored.state.damage.get(damage.id), damage, 'the damage map is rebuilt')
})

await test('an invalid snapshot is rejected without a state', () => {
  const result = restore_state({ format: 'dominux-seat', version: 99, clients: [], resources: [], screen: {} })
  assert.equal(result.ok, false)
  assert.match(result.error.message, /version/)
  assert.equal(result.state, null)
})

await test('a malformed resource fails the restore instead of throwing', () => {
  const result = restore_state({
    format: 'dominux-seat',
    version: 1,
    screen: { width: 8, height: 8 },
    clients: [],
    resources: [{ id: 0x10, type: 'window', owner: 1, payload: null }],
  })
  assert.equal(result.ok, false, 'the failure is a value')
  assert.ok(result.error instanceof Error, 'the cause is preserved')
  assert.equal(result.state, null, 'no half-built state escapes')
})
