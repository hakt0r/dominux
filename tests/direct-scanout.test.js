// scanout — the direct-scanout predicate must reject anything the compositor
// still owes pixels to: borders, siblings, children, geometry and cursors.

import { assert, test } from 'test:runner'
import { create_state } from '../src/server/state.js'
import { direct_scanout_eligible, software_cursor_visible } from '../src/backend/scanout.js'
import { flush_direct_queue, present_direct } from '../src/backend/direct.js'
import { change_property } from 'rt:x11/server/properties.js'

const WIDTH = 16
const HEIGHT = 8

const state_for = (overrides = {}) => {
  const state = create_state({ width: WIDTH, height: HEIGHT })
  state.cursorVisible = false
  state.backend = { directEnabled: true, presentDirect: () => true, cursorInHardware: false, ...overrides }
  return state
}

const add_window = (state, id, options = {}) => {
  const parent = options.parent ?? state.screen.root
  const record = {
    type: 'window',
    id,
    parent,
    children: options.children ?? [],
    x: options.x ?? 0,
    y: options.y ?? 0,
    width: options.width ?? WIDTH,
    height: options.height ?? HEIGHT,
    borderWidth: options.borderWidth ?? 0,
    depth: options.depth ?? 24,
    class: options.class ?? 1,
    mapped: options.mapped ?? true,
    attributes: { backgroundPixel: 0 },
  }
  state.resources.set(id, record)
  const parent_record = state.resources.get(parent)
  if (parent_record !== undefined) parent_record.children.push(id)
  return record
}

const pixmap_for = (options = {}) => ({
  type: 'pixmap',
  id: 0x500001,
  width: options.width ?? WIDTH,
  height: options.height ?? HEIGHT,
  depth: options.depth ?? 24,
  bpp: options.bpp ?? 32,
  stride: options.stride ?? WIDTH * 4,
  fd: options.fd ?? 7,
  offsets: options.offsets ?? [0],
})

const fullscreen = (state, options) => add_window(state, 0x400001, options)

await test('a lone borderless fullscreen window is scannable', () => {
  const state = state_for()
  const window = fullscreen(state)
  assert.equal(direct_scanout_eligible(state, window, pixmap_for()), true, 'the simple case qualifies')
})

await test('the switch turns direct scanout off', () => {
  const state = state_for({ directEnabled: false })
  const window = fullscreen(state)
  assert.equal(direct_scanout_eligible(state, window, pixmap_for()), false, 'disabled means composed')
})

await test('a missing presentDirect hook disables the path', () => {
  const state = state_for({ presentDirect: undefined })
  const window = fullscreen(state)
  assert.equal(direct_scanout_eligible(state, window, pixmap_for()), false, 'no backend support')
})

await test('a border forces composition', () => {
  const state = state_for()
  const window = fullscreen(state, { borderWidth: 1 })
  assert.equal(direct_scanout_eligible(state, window, pixmap_for()), false, 'the border would be lost')
})

await test('geometry that does not cover the screen is rejected', () => {
  const state = state_for()
  const smaller = fullscreen(state, { width: WIDTH - 1 })
  assert.equal(direct_scanout_eligible(state, smaller, pixmap_for({ width: WIDTH - 1 })), false, 'not fullscreen')
  const offset = add_window(state, 0x400002, { x: 1 })
  state.resources.get(state.screen.root).children = [0x400002]
  assert.equal(direct_scanout_eligible(state, offset, pixmap_for()), false, 'an offset window is not fullscreen')
})

await test('another mapped top-level window occludes the client', () => {
  const state = state_for()
  const window = fullscreen(state)
  add_window(state, 0x400002, { x: 0 })
  assert.equal(direct_scanout_eligible(state, window, pixmap_for()), false, 'a sibling must be composited')
})

await test('a dock below the fullscreen window does not occlude', () => {
  const state = state_for()
  add_window(state, 0x400002, { height: 2 })
  const window = fullscreen(state)
  assert.equal(direct_scanout_eligible(state, window, pixmap_for()), true, 'the opaque fullscreen layer covers it')
})

await test('a window stacked above the fullscreen window occludes', () => {
  const state = state_for()
  const window = fullscreen(state)
  add_window(state, 0x400002, { height: 2 })
  assert.equal(direct_scanout_eligible(state, window, pixmap_for()), false, 'the upper window must be composed')
})

await test('an InputOnly sibling does not occlude', () => {
  const state = state_for()
  const window = fullscreen(state)
  add_window(state, 0x400002, { class: 2 })
  assert.equal(direct_scanout_eligible(state, window, pixmap_for()), true, 'InputOnly draws nothing')
})

await test('a mapped child forces composition', () => {
  const state = state_for()
  const child = add_window(state, 0x400003)
  const window = fullscreen(state, { children: [child.id] })
  assert.equal(direct_scanout_eligible(state, window, pixmap_for()), false, 'the child is above the client buffer')
})

await test('an unmapped child is harmless', () => {
  const state = state_for()
  const child = add_window(state, 0x400003, { mapped: false })
  const window = fullscreen(state, { children: [child.id] })
  assert.equal(direct_scanout_eligible(state, window, pixmap_for()), true, 'hidden children draw nothing')
})

const declare_opaque = (state, window, x, y, width, height) => {
  const atom = state.atoms.intern('_NET_WM_OPAQUE_REGION')
  const data = new Uint8Array(16)
  const view = new DataView(data.buffer)
  view.setUint32(0, x, true)
  view.setUint32(4, y, true)
  view.setUint32(8, width, true)
  view.setUint32(12, height, true)
  change_property(state, window, atom, 6, 32, data, 0)
}

await test('an opaque depth-32 fullscreen window is scanned out directly', () => {
  const state = state_for()
  const window = fullscreen(state, { depth: 32 })
  const pixmap = pixmap_for({ depth: 32 })
  assert.equal(direct_scanout_eligible(state, window, pixmap), false, 'alpha semantics are unknown yet')
  declare_opaque(state, window, 0, 0, WIDTH, HEIGHT)
  assert.equal(direct_scanout_eligible(state, window, pixmap), true, 'the whole window is declared opaque')
  declare_opaque(state, window, 0, 0, WIDTH - 1, HEIGHT)
  assert.equal(direct_scanout_eligible(state, window, pixmap), false, 'a partial region still needs composition')
})

await test('the pixmap must match the window and the scanout format', () => {
  const state = state_for()
  const window = fullscreen(state)
  assert.equal(direct_scanout_eligible(state, window, pixmap_for({ width: WIDTH - 1 })), false, 'size mismatch')
  assert.equal(
    direct_scanout_eligible(state, window, pixmap_for({ depth: 32 })),
    false,
    '32-bit depth without an opaque region is composed',
  )
  assert.equal(direct_scanout_eligible(state, window, pixmap_for({ bpp: 16 })), false, 'bpp must be 32')
  assert.equal(direct_scanout_eligible(state, window, pixmap_for({ stride: 4 })), false, 'short stride')
  assert.equal(direct_scanout_eligible(state, window, pixmap_for({ fd: -1 })), false, 'no dma-buf fd')
  assert.equal(
    direct_scanout_eligible(state, window, pixmap_for({ offsets: [4] })),
    true,
    'a plane offset is carried by the framebuffer',
  )
  assert.equal(direct_scanout_eligible(state, window, null), false, 'no pixmap')
})

await test('a software cursor blocks direct scanout', () => {
  const state = state_for()
  const window = fullscreen(state)
  state.cursorVisible = true
  state.cursor = { width: 24, height: 24 }
  assert.equal(software_cursor_visible(state), true, 'the cursor needs composition')
  assert.equal(direct_scanout_eligible(state, window, pixmap_for()), false, 'a stale cursor is worse than a frame')
})

await test('a fully transparent cursor does not block direct scanout', () => {
  const state = state_for()
  const window = fullscreen(state)
  state.cursorVisible = true
  state.cursor = { width: 1, height: 1 }
  state.cursorPixels = new Uint8Array([0, 0, 0, 0])
  assert.equal(software_cursor_visible(state), false, 'nothing would be drawn')
  assert.equal(direct_scanout_eligible(state, window, pixmap_for()), true, 'a blank cursor is harmless')
})

await test('an opaque cursor still blocks direct scanout', () => {
  const state = state_for()
  const window = fullscreen(state)
  state.cursorVisible = true
  state.cursor = { width: 1, height: 1 }
  state.cursorPixels = new Uint8Array([0, 0, 0, 255])
  assert.equal(software_cursor_visible(state), true, 'the compositor owes the pointer')
  assert.equal(direct_scanout_eligible(state, window, pixmap_for()), false, 'a visible cursor is composited')
})

await test('a hardware cursor makes the software cursor unnecessary', () => {
  const state = state_for({ cursorInHardware: true })
  const window = fullscreen(state)
  state.cursorVisible = true
  state.cursor = { width: 24, height: 24 }
  assert.equal(software_cursor_visible(state), false, 'the plane owns the pointer')
  assert.equal(direct_scanout_eligible(state, window, pixmap_for()), true, 'direct scanout can proceed')
})

await test('a fullscreen WM frame may stand between the client and the root', () => {
  const state = state_for()
  const frame = add_window(state, 0x400010)
  const client = add_window(state, 0x400011, { parent: frame.id })
  assert.equal(
    direct_scanout_eligible(state, client, pixmap_for()),
    true,
    'an undecorated fullscreen frame is transparent to the rule',
  )
  frame.borderWidth = 1
  assert.equal(direct_scanout_eligible(state, client, pixmap_for()), false, 'a decorated frame is not')
})

await test('a WM frame with a sibling below stays eligible', () => {
  const state = state_for()
  const frame = add_window(state, 0x400010)
  add_window(state, 0x400012, { parent: frame.id })
  const client = add_window(state, 0x400011, { parent: frame.id })
  assert.equal(direct_scanout_eligible(state, client, pixmap_for()), true, 'the client is the topmost fullscreen layer')
})

await test('a WM frame with a sibling above loses eligibility', () => {
  const state = state_for()
  const frame = add_window(state, 0x400010)
  const client = add_window(state, 0x400011, { parent: frame.id })
  add_window(state, 0x400012, { parent: frame.id })
  assert.equal(direct_scanout_eligible(state, client, pixmap_for()), false, 'the sibling may overlap the client')
})

await test('an opaque fullscreen child inherits its top-level declaration', () => {
  const state = state_for()
  const toplevel = fullscreen(state, { depth: 32 })
  const child = add_window(state, 0x400011, { parent: toplevel.id, depth: 32 })
  declare_opaque(state, toplevel, 0, 0, WIDTH, HEIGHT)
  assert.equal(
    direct_scanout_eligible(state, child, pixmap_for({ depth: 32 })),
    true,
    'the client declared the whole displayed surface opaque',
  )
})

await test('a partial top-level declaration does not cover the child', () => {
  const state = state_for()
  const toplevel = fullscreen(state, { depth: 32 })
  const child = add_window(state, 0x400011, { parent: toplevel.id, depth: 32 })
  declare_opaque(state, toplevel, 0, 0, WIDTH - 1, HEIGHT)
  assert.equal(
    direct_scanout_eligible(state, child, pixmap_for({ depth: 32 })),
    false,
    'the alpha channel is still unknown',
  )
})

await test('the reject reason is reported once per window and guard', () => {
  const state = state_for()
  const window = fullscreen(state, { depth: 32 })
  const lines = []
  const original = console.log
  console.log = (...args) => lines.push(args.join(' '))
  try {
    direct_scanout_eligible(state, window, pixmap_for({ depth: 32 }))
    direct_scanout_eligible(state, window, pixmap_for({ depth: 32 }))
  } finally {
    console.log = original
  }
  assert.equal(
    lines.filter((line) => line.includes('scanout:reject alpha')).length,
    1,
    'the repeating present is not logged at the panel rate',
  )
})

await test('direct stays off while a composed frame owns the CRTC', async () => {
  const state = state_for()
  state.backend.modeSet = true
  state.backend.primeAwait = { index: 0, first: false }
  const window = fullscreen(state)
  assert.equal(await present_direct(state, window, pixmap_for()), false, 'the render fence is still pending')
  state.backend.primeAwait = null
  state.backend.primeStaged = 1
  assert.equal(await present_direct(state, window, pixmap_for()), false, 'a prepared frame must flip first')
})

await test('a queued direct flip is dropped if the stack changed before it applies', async () => {
  const state = state_for({ direct: null, directQueue: [], directPending: false, flipPending: false })
  state.backend.primeAwait = null
  state.backend.primeStaged = null
  const window = fullscreen(state)
  add_window(state, 0x400002, { height: 2 })
  const pixmap = pixmap_for()
  state.backend.directQueue.push({ entry: { retired: false }, window, pixmap, record: null })
  await flush_direct_queue(state)
  assert.equal(state.backend.direct, null, 'the occluded fullscreen window was not scanned out')
  assert.equal(state.backend.lastDirectError, undefined, 'no KMS flip was attempted')
})

await test('an unmapped client is never scannable', () => {
  const state = state_for()
  const window = fullscreen(state, { mapped: false })
  assert.equal(direct_scanout_eligible(state, window, pixmap_for()), false, 'no mapped window')
})
