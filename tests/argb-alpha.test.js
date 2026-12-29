// argb-alpha — a depth-32 visual keeps its alpha from PutImage through to the
// composited scanout, while depth-24 pixels stay opaque.

import { assert, test } from 'test:runner'
import { create_state, PIXMAP_FORMATS, ROOT_VISUAL, ROOT_WINDOW, screen_setup } from '../src/server/state.js'
import { install_extensions } from '../src/server/extensions.js'
import { create_client, receive, take_output } from '../src/server/connection.js'
import { drawable_image } from '../src/server/drawables.js'
import { renderer_of } from '../src/server/render_ops.js'
import { get_owner } from 'rt:x11/server/selections.js'
import { compose } from '../src/backend/compositor.js'
import { picture_format } from 'rt:x11/server/pictures.js'
import { CORE, CW } from 'rt:x11/server/protocol/opcodes.js'
import { i16, named_body, request, send, setup_request, u16, u32 } from './wire.js'

const WIDTH = 8
const HEIGHT = 4
const ARGB_VISUAL = ROOT_VISUAL + 2
const WINDOW = 0x210001
const GC = 0x210002
const COLORMAP = 0x210003

const open = () => {
  const state = create_state({ width: WIDTH, height: HEIGHT, config: { noauth: true } })
  state.backend = { headless: true, display: { poll_fds: [] } }
  state.cursorVisible = false
  install_extensions(state)
  const client = create_client(state, 0, 'test')
  receive(state, client, setup_request())
  take_output(client)
  return { state, client }
}

const draw = (state, client, packet) => {
  receive(state, client, packet)
  assert.equal(take_output(client), null, 'the request is accepted')
}

const create_window = (state, client, visual) => {
  draw(
    state,
    client,
    request(CORE.CreateWindow, 0, [
      ...u32(WINDOW),
      ...u32(ROOT_WINDOW),
      ...u16(1),
      ...u16(1),
      ...u16(WIDTH),
      ...u16(HEIGHT),
      ...u16(0),
      ...u16(1),
      ...u32(visual),
      ...u32(0),
    ]),
  )
  draw(state, client, request(CORE.CreateGC, 0, [...u32(GC), ...u32(WINDOW), ...u32(0)]))
}

const put = (state, client, pixel) => {
  const bytes = []
  for (let index = 0; index < WIDTH * HEIGHT; index++) {
    bytes.push(pixel & 0xff, (pixel >>> 8) & 0xff, (pixel >>> 16) & 0xff, (pixel >>> 24) & 0xff)
  }
  draw(
    state,
    client,
    request(CORE.PutImage, 2, [
      ...u32(WINDOW),
      ...u32(GC),
      ...u16(WIDTH),
      ...u16(HEIGHT),
      ...i16(0),
      ...i16(0),
      0,
      0,
      0,
      0,
      ...bytes,
    ]),
  )
}

const uploaded = (state) => renderer_of(state).ops.find((op) => op.kind === 'upload')

await test('setup advertises the depth-32 ARGB visual', () => {
  const state = create_state({ width: WIDTH, height: HEIGHT })
  const depth = screen_setup(state).depths.find((entry) => entry.depth === 32)
  assert.ok(depth !== undefined, 'depth 32 is advertised')
  assert.equal(depth.visuals[0].id, ARGB_VISUAL, 'the ARGB visual id')
  assert.equal(depth.visuals[0].class, 4, 'TrueColor')
  assert.equal(depth.visuals[0].bitsPerPixel, 32, '32 bits per pixel')
  assert.ok(PIXMAP_FORMATS.some((format) => format.depth === 32), 'depth 32 is a pixmap format')
})

await test('the server owns _NET_WM_CM_S0 so GDK treats the screen as composited', () => {
  const state = create_state({ width: WIDTH, height: HEIGHT })
  const owner = get_owner(state, state.atoms.intern('_NET_WM_CM_S0'))
  assert.ok(owner !== null, 'the selection has an owner')
  assert.ok(state.resources.has(owner.owner), 'the owner is a server-side window')
})

await test('a depth-32 window and its matching colormap are accepted', () => {
  const { state, client } = open()
  create_window(state, client, ARGB_VISUAL)
  draw(
    state,
    client,
    request(CORE.CreateColormap, 0, [
      ...u32(COLORMAP),
      ...u32(ROOT_WINDOW),
      ...u32(ARGB_VISUAL),
    ]),
  )
  draw(
    state,
    client,
    request(CORE.ChangeWindowAttributes, 0, [
      ...u32(WINDOW),
      ...u32(CW.Colormap),
      ...u32(COLORMAP),
    ]),
  )
  const window = state.resources.get(WINDOW)
  assert.equal(window.depth, 32, 'the depth is derived from the visual')
  assert.equal(window.visual, ARGB_VISUAL, 'the visual is recorded')
  assert.equal(window.attributes.colormap, COLORMAP, 'the colormap is installed')
})

await test('PutImage keeps alpha for depth 32 and forces it opaque for depth 24', () => {
  const argb = open()
  create_window(argb.state, argb.client, ARGB_VISUAL)
  put(argb.state, argb.client, 0x7f112233)
  assert.deepEqual([...uploaded(argb.state).bytes.subarray(0, 4)], [0x33, 0x22, 0x11, 0x7f], 'source alpha survives')

  const xrgb = open()
  create_window(xrgb.state, xrgb.client, 0)
  put(xrgb.state, xrgb.client, 0x7f112233)
  assert.deepEqual([...uploaded(xrgb.state).bytes.subarray(0, 4)], [0x33, 0x22, 0x11, 0xff], 'depth 24 stays opaque')
})

const read_window = async (state, id, width, height) => {
  const renderer = renderer_of(state)
  await renderer.flush({ wait: true })
  return renderer.readback(drawable_image(state, state.resources.get(id)), { x: 0, y: 0, width, height })
}

await test('depth-32 fills keep zero alpha while depth-24 fills stay opaque', async () => {
  const argb = open()
  create_window(argb.state, argb.client, ARGB_VISUAL)
  draw(argb.state, argb.client, request(CORE.ChangeWindowAttributes, 0, [
    ...u32(WINDOW), ...u32(CW.BackPixel), ...u32(0),
  ]))
  const argb_pixels = await read_window(argb.state, WINDOW, 1, 1)
  assert.deepEqual([...argb_pixels.subarray(0, 4)], [0, 0, 0, 0], 'the depth-32 zero pixel is transparent')

  const xrgb = open()
  create_window(xrgb.state, xrgb.client, 0)
  draw(xrgb.state, xrgb.client, request(CORE.ChangeWindowAttributes, 0, [
    ...u32(WINDOW), ...u32(CW.BackPixel), ...u32(0),
  ]))
  const xrgb_pixels = await read_window(xrgb.state, WINDOW, 1, 1)
  assert.deepEqual([...xrgb_pixels.subarray(0, 4)], [0, 0, 0, 0xff], 'the depth-24 zero pixel stays opaque')
})

await test('XRender FillRectangles with zero alpha leaves the destination untouched', async () => {
  const { state, client } = open()
  create_window(state, client, ARGB_VISUAL)
  const render = send(state, client, request(CORE.QueryExtension, 0, named_body('RENDER'))).bytes[9]
  const picture = 0x210010
  draw(state, client, request(render, 4, [...u32(picture), ...u32(WINDOW), ...u32(picture_format(32).id), ...u32(0)]))
  const fill_rect = (op, rgb, alpha) => draw(state, client, request(render, 26, [
    op, 0, 0, 0, ...u32(picture),
    ...u16(rgb[0]), ...u16(rgb[1]), ...u16(rgb[2]), ...u16(alpha),
    ...u16(0), ...u16(0), ...u16(1), ...u16(1),
  ]))
  fill_rect(3, [0xffff, 0xffff, 0xffff], 0xffff)
  fill_rect(3, [0, 0, 0], 0)
  const pixels = await read_window(state, WINDOW, 1, 1)
  assert.deepEqual([...pixels.subarray(0, 4)], [0xff, 0xff, 0xff, 0xff], 'the transparent fill is a no-op')
})

await test('a depth-32 pixmap keeps alpha and a depth-24 pixmap does not', () => {
  const { state, client } = open()
  const argb = 0x210004
  const xrgb = 0x210005
  draw(
    state,
    client,
    request(CORE.CreatePixmap, 32, [
      ...u32(argb),
      ...u32(ROOT_WINDOW),
      ...u16(2),
      ...u16(1),
    ]),
  )
  draw(
    state,
    client,
    request(CORE.CreatePixmap, 24, [
      ...u32(xrgb),
      ...u32(ROOT_WINDOW),
      ...u16(2),
      ...u16(1),
    ]),
  )
  assert.equal(drawable_image(state, state.resources.get(argb)).opaque, false, 'depth 32 is not opaque')
  assert.equal(drawable_image(state, state.resources.get(xrgb)).opaque, true, 'depth 24 is opaque')
})

const attach = (state, id, depth) => {
  const record = {
    type: 'window',
    id,
    width: 4,
    height: 2,
    depth,
    visual: depth === 32 ? ARGB_VISUAL : ROOT_VISUAL,
    parent: state.screen.root,
    mapped: true,
    class: 1,
    x: 0,
    y: 0,
    borderWidth: 0,
    children: [],
    painted: true,
    attributes: { backgroundPixel: 0, borderPixel: 0 },
  }
  state.resources.set(id, record)
  state.resources.get(state.screen.root).children.push(id)
  return record
}

const fill_half_red = (renderer, image) => {
  const bytes = new Uint8Array(4 * 2 * 4)
  for (let index = 0; index < 4 * 2; index++) bytes.set([0x00, 0x00, 0x80, 0x80], index * 4)
  renderer.queue({ kind: 'upload', image, x: 0, y: 0, width: 4, height: 2, stride: 16, bytes })
}

const first_pixel = async (state) => {
  const renderer = renderer_of(state)
  assert.equal(compose(state), true, 'composition runs')
  await renderer.flush({ wait: true })
  const pixels = await renderer.readback(state.backend.scanoutImage, { x: 0, y: 0, width: 1, height: 1 })
  return [...pixels.subarray(0, 4)]
}

await test('the compositor blends a semi-transparent depth-32 child over the backdrop', async () => {
  const state = create_state({ width: WIDTH, height: HEIGHT })
  state.backend = { headless: true, display: { poll_fds: [] } }
  state.resources.get(state.screen.root).attributes.backgroundPixel = 0x00ffffff
  const child = attach(state, 0x400001, 32)
  fill_half_red(renderer_of(state), drawable_image(state, child))
  assert.deepEqual(await first_pixel(state), [0x7f, 0x7f, 0xff, 0xff], 'half red over white')
})

await test('an opaque depth-24 child replaces the backdrop despite a translucent byte', async () => {
  const state = create_state({ width: WIDTH, height: HEIGHT })
  state.backend = { headless: true, display: { poll_fds: [] } }
  state.resources.get(state.screen.root).attributes.backgroundPixel = 0x00ffffff
  const child = attach(state, 0x400002, 24)
  fill_half_red(renderer_of(state), drawable_image(state, child))
  assert.deepEqual(await first_pixel(state), [0x00, 0x00, 0x80, 0xff], 'depth 24 is forced opaque')
})
