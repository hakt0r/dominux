// wayland-layer — config-gated zwlr_layer_shell_v1 geometry, struts, window
// types and input/stacking behavior.

import { assert, test } from 'test:runner'
import { get_property } from 'rt:x11/server/properties.js'
import { input_contains } from 'rt:x11/server/shapes.js'
import { root_window } from 'rt:x11/server/windows.js'
import { create_state } from '../src/server/state.js'
import { EVENT_TYPES, LAYER_ANCHORS, LAYER_NAMES } from '../src/wayland/events.js'
import {
  create_layer_bridge,
  layer_geometry,
  layer_interactive,
  layer_shell_enabled,
  layer_strut,
  layer_window_type,
} from '../src/wayland/layer.js'
import { create_surface_mapper } from '../src/wayland/surface.js'

const event = (fields) => ({
  type: 0,
  a: 0,
  b: 0,
  c: 0,
  d: 0,
  width: 0,
  height: 0,
  stride: 0,
  format: 0,
  fd: -1,
  text: '',
  ...fields,
})

const commands = () => ({
  configure: async () => 0,
  frame_done: async () => 0,
  release_buffer: async () => 0,
  close_surface: async () => 0,
  buffer_copy: async () => 0,
  buffer_fd: async () => -1,
  popup_done: async () => 0,
  decoration: async () => 0,
  surface_scale: async () => 0,
  output: async () => 0,
})

const fake_host = () => {
  const calls = []
  return {
    calls,
    has: () => false,
    call: (name, ...args) => {
      calls.push([name, ...args])
      return Promise.resolve(0)
    },
  }
}

const u32s = (property) => {
  const view = new DataView(property.data.buffer, property.data.byteOffset, property.data.byteLength)
  const values = []
  for (let offset = 0; offset + 4 <= property.data.byteLength; offset += 4) values.push(view.getUint32(offset, true))
  return values
}

const setup = ({ enabled = true } = {}) => {
  const state = create_state({ width: 1920, height: 1080 })
  state.screen.width = 1920
  state.screen.height = 1080
  const mapper = create_surface_mapper(state, commands())
  state.waylandSurfaces = mapper.surfaces
  const host = fake_host()
  const bridge = create_layer_bridge(state, host, { enabled })
  return { state, mapper, host, bridge }
}

const open_surface = async (mapper, id) => {
  await mapper.handle(event({ type: EVENT_TYPES.SURFACE_NEW, a: id }))
  return mapper.surfaces.get(id)
}

const apply_layer = (
  bridge,
  surface,
  { layer, size = [0, 40], anchors = 0, exclusive = 0, margins = [0, 0, 0, 0], keyboard = 0 },
) => {
  bridge.handle(event({ type: EVENT_TYPES.LAYER_CREATE, a: surface, b: 1, c: layer, d: 0 }))
  bridge.handle(event({ type: EVENT_TYPES.LAYER_SIZE, a: surface, b: size[0], c: size[1] }))
  bridge.handle(event({ type: EVENT_TYPES.LAYER_ANCHOR, a: surface, b: anchors }))
  bridge.handle(event({ type: EVENT_TYPES.LAYER_EXCLUSIVE, a: surface, b: exclusive }))
  bridge.handle(event({
    type: EVENT_TYPES.LAYER_MARGIN,
    a: surface,
    b: margins[0],
    c: margins[1],
    d: margins[2],
    width: margins[3],
  }))
  bridge.handle(event({ type: EVENT_TYPES.LAYER_KEYBOARD, a: surface, b: keyboard }))
  return bridge.handle(event({ type: EVENT_TYPES.LAYER_MAP, a: surface }))
}

await test('layer shell is config-gated off by default', () => {
  assert.equal(layer_shell_enabled({}), false)
  assert.equal(layer_shell_enabled({ layerShell: true }), true)
  assert.equal(layer_shell_enabled({ waylandLayerShell: true }), true)
})

await test('layer geometry honors anchors, margins and zero sizes', () => {
  const output = { x: 0, y: 0, width: 1920, height: 1080 }
  const top = layer_geometry({
    output,
    anchors: LAYER_ANCHORS.TOP | LAYER_ANCHORS.LEFT | LAYER_ANCHORS.RIGHT,
    size: { width: 0, height: 32 },
    margins: { top: 4, left: 10, right: 10, bottom: 0 },
  })
  assert.deepEqual(top, { x: 10, y: 4, width: 1900, height: 32 })
  const corner = layer_geometry({
    output,
    anchors: LAYER_ANCHORS.BOTTOM | LAYER_ANCHORS.RIGHT,
    size: { width: 200, height: 40 },
    margins: { right: 5, bottom: 8 },
  })
  assert.deepEqual(corner, { x: 1715, y: 1032, width: 200, height: 40 })
  const centered = layer_geometry({ output, anchors: 0, size: { width: 100, height: 50 }, margins: {} })
  assert.deepEqual(centered, { x: 910, y: 515, width: 100, height: 50 })
})

await test('struts reserve only positive zones on panel layers and span the surface', () => {
  const output = { x: 0, y: 0, width: 1920, height: 1080 }
  const geometry = { x: 10, y: 4, width: 1900, height: 32 }
  const top = layer_strut({
    geometry,
    output,
    screen: { width: 1920, height: 1080 },
    anchors: LAYER_ANCHORS.TOP | LAYER_ANCHORS.LEFT | LAYER_ANCHORS.RIGHT,
    exclusiveZone: 32,
    margins: { top: 4 },
    layer: LAYER_NAMES.TOP,
  })
  assert.deepEqual(top.edges, [0, 0, 36, 0])
  assert.equal(top.partial[2], 36)
  assert.equal(top.partial[8], 10)
  assert.equal(top.partial[9], 1909)
  const bottom = layer_strut({
    geometry: { x: 0, y: 1040, width: 1920, height: 24 },
    output,
    screen: { width: 1920, height: 1080 },
    anchors: LAYER_ANCHORS.BOTTOM | LAYER_ANCHORS.LEFT | LAYER_ANCHORS.RIGHT,
    exclusiveZone: 24,
    margins: { bottom: 16 },
    layer: LAYER_NAMES.TOP,
  })
  assert.equal(bottom.edges[3], 40)
  assert.equal(
    layer_strut({
      geometry,
      output,
      screen: { width: 1920, height: 1080 },
      anchors: LAYER_ANCHORS.TOP,
      exclusiveZone: 32,
      margins: {},
      layer: LAYER_NAMES.OVERLAY,
    }),
    null,
  )
  assert.equal(
    layer_strut({
      geometry,
      output,
      screen: { width: 1920, height: 1080 },
      anchors: LAYER_ANCHORS.TOP,
      exclusiveZone: -1,
      margins: {},
      layer: LAYER_NAMES.TOP,
    }),
    null,
  )
  assert.equal(
    layer_strut({
      geometry,
      output,
      screen: { width: 1920, height: 1080 },
      anchors: LAYER_ANCHORS.TOP,
      exclusiveZone: 0,
      margins: {},
      layer: LAYER_NAMES.BACKGROUND,
    }),
    null,
  )
})

await test('a top layer surface becomes an override-redirect dock with struts and configures', async () => {
  const { state, mapper, host, bridge } = setup()
  const entry = await open_surface(mapper, 7)
  apply_layer(bridge, 7, {
    layer: LAYER_NAMES.TOP,
    size: [0, 40],
    anchors: LAYER_ANCHORS.TOP | LAYER_ANCHORS.LEFT | LAYER_ANCHORS.RIGHT,
    exclusive: 40,
    margins: [2, 0, 0, 0],
    keyboard: 2,
  })
  const window = entry.window
  assert.equal(window.attributes.overrideRedirect, true)
  assert.equal(window.mapped, true)
  assert.deepEqual([window.x, window.y, window.width, window.height], [0, 2, 1920, 40])
  assert.deepEqual(u32s(get_property(window, state.atoms.intern('_NET_WM_WINDOW_TYPE'))), [
    state.atoms.intern('_NET_WM_WINDOW_TYPE_DOCK'),
  ])
  const partial = u32s(get_property(window, state.atoms.intern('_NET_WM_STRUT_PARTIAL')))
  assert.equal(partial.length, 12)
  assert.equal(partial[2], 42)
  assert.equal(partial[8], 0)
  assert.equal(partial[9], 1919)
  assert.deepEqual(u32s(get_property(window, state.atoms.intern('_NET_WM_STRUT'))), [0, 0, 42, 0])
  assert.deepEqual(window.layer, { layer: LAYER_NAMES.TOP, keyboard: true, pointer: true })
  assert.deepEqual(host.calls.find(([name]) => name === 'layer_configure'), ['layer_configure', 7, 1920, 40])
  assert.equal(root_window(state).children.at(-1), window.id, 'top layer surfaces stack above normal windows')

  bridge.handle(event({ type: EVENT_TYPES.LAYER_UNMAP, a: 7 }))
  assert.equal(window.mapped, false)
})

await test('background and overlay layers skip struts and background input', async () => {
  const { state, mapper, bridge } = setup()
  const background = await open_surface(mapper, 8)
  apply_layer(bridge, 8, {
    layer: LAYER_NAMES.BACKGROUND,
    size: [120, 80],
    anchors: LAYER_ANCHORS.LEFT | LAYER_ANCHORS.TOP,
    exclusive: 50,
    margins: [0, 0, 0, 0],
  })
  assert.deepEqual(u32s(get_property(background.window, state.atoms.intern('_NET_WM_WINDOW_TYPE'))), [
    state.atoms.intern('_NET_WM_WINDOW_TYPE_DESKTOP'),
  ])
  assert.equal(get_property(background.window, state.atoms.intern('_NET_WM_STRUT_PARTIAL')), null)
  assert.equal(input_contains(background.window, 5, 5), false, 'background surfaces do not steal pointer input')
  assert.equal(background.window.layer.pointer, false)
  assert.equal(layer_interactive(LAYER_NAMES.BACKGROUND, 0).pointer, false)
  assert.equal(layer_interactive(LAYER_NAMES.TOP, 1).keyboard, true)
  assert.equal(layer_window_type(LAYER_NAMES.OVERLAY), '_NET_WM_WINDOW_TYPE_NOTIFICATION')

  const overlay = await open_surface(mapper, 9)
  apply_layer(bridge, 9, {
    layer: LAYER_NAMES.OVERLAY,
    size: [200, 60],
    anchors: LAYER_ANCHORS.TOP | LAYER_ANCHORS.LEFT,
    exclusive: 60,
    margins: [0, 0, 0, 0],
  })
  assert.equal(get_property(overlay.window, state.atoms.intern('_NET_WM_STRUT')), null)
  assert.deepEqual(u32s(get_property(overlay.window, state.atoms.intern('_NET_WM_WINDOW_TYPE'))), [
    state.atoms.intern('_NET_WM_WINDOW_TYPE_NOTIFICATION'),
  ])
})

await test('a disabled layer bridge ignores every layer request', async () => {
  const { state, mapper, bridge } = setup({ enabled: false })
  const entry = await open_surface(mapper, 10)
  apply_layer(bridge, 10, {
    layer: LAYER_NAMES.TOP,
    size: [0, 32],
    anchors: LAYER_ANCHORS.TOP | LAYER_ANCHORS.LEFT | LAYER_ANCHORS.RIGHT,
    exclusive: 32,
  })
  assert.equal(bridge.layers.size, 0)
  assert.equal(entry.window.attributes.overrideRedirect, false)
  assert.equal(entry.window.mapped, false)
  assert.equal(get_property(entry.window, state.atoms.intern('_NET_WM_STRUT_PARTIAL')), null)
})
