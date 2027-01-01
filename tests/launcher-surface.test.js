// launcher-surface — the launcher's steady-state frame must go through the
// shared DRI3/Present canvas. A fake connection and a fake canvas record the
// order of the GPU upload, the Present and the map request; no PutImage packet
// may be produced.

import { assert, test } from 'test:runner'
import { open_surface } from '../src/launcher/surface.js'

const MAP_WINDOW = 8
const PUT_IMAGE = 72

const fake_connection = (order, sent, screen = { width: 1920, height: 1080 }) => ({
  root: 0x100,
  id_base: 0x200000,
  depth: 24,
  screen,
  max_request: 65535,
  async send(packet) {
    order.push('x11')
    sent.push(packet)
    return packet.length
  },
  async roundtrip() {
    const reply = new Uint8Array(32)
    reply[1] = 1
    return reply
  },
  async pump() {
    return []
  },
  async close() {
    order.push('close')
  },
  alive: () => true,
})

const fake_frames = (order, painted) => ({
  async warm() {
    return null
  },
  async present(frame) {
    order.push('gpu')
    painted.push(frame)
    return true
  },
  async close() {
    order.push('canvas-close')
  },
})

const open = async ({ visible = false } = {}) => {
  const order = []
  const sent = []
  const painted = []
  const connection = fake_connection(order, sent)
  const surface = await open_surface({
    socket: ':1',
    width: 760,
    height: 400,
    visible,
    shim: {},
    connect_of: async () => connection,
    frames: fake_frames(order, painted),
  })
  return { surface, order, sent, painted, connection }
}

test('a presented frame uploads through the GPU canvas and then maps', async () => {
  const { surface, order, sent, painted } = await open()
  order.length = 0
  sent.length = 0
  const frame = new Uint8Array(760 * 400 * 4)
  assert.equal(await surface.present(frame, { map: true }), true)
  assert.deepEqual(order, ['gpu', 'x11'])
  assert.equal(painted.length, 1)
  assert.equal(painted[0].bytes, frame)
  assert.equal(painted[0].window, 0x200001)
  assert.equal(painted[0].depth, 24)
  assert.equal(painted[0].width, 760)
  assert.equal(painted[0].height, 400)
  assert.equal(painted[0].stride, 760 * 4)
  assert.equal(sent.length, 1)
  assert.equal(sent[0][0], MAP_WINDOW)
  assert.equal(sent[0].length, 24, 'the map is followed by a raise')
  assert.equal(sent[0][8], 12, 'ConfigureWindow follows the MapWindow packet')
  const view = new DataView(sent[0].buffer, sent[0].byteOffset)
  assert.equal(view.getUint16(16, true) & 64, 64, 'stack mode is set')
  assert.equal(view.getUint32(20, true), 0, 'above the top of the stack')
})

test('the steady-state path never emits a PutImage request', async () => {
  const { surface, sent } = await open()
  sent.length = 0
  await surface.present(new Uint8Array(760 * 400 * 4))
  await surface.present(new Uint8Array(760 * 400 * 4), { unmap: true })
  assert.equal(sent.some((packet) => packet[0] === PUT_IMAGE), false)
  assert.equal(sent.length, 1)
  assert.equal(sent[0][0], 10)
})

test('a hidden resident surface is not mapped at creation', async () => {
  const { sent } = await open()
  assert.equal(sent[0][0], 1)
  assert.equal(sent.some((packet) => packet[0] === MAP_WINDOW), false)
})

test('closing closes the canvas before the X connection', async () => {
  const { surface, order } = await open()
  order.length = 0
  await surface.close()
  assert.deepEqual(order, ['x11', 'canvas-close', 'close'], 'the open-time cursor is freed before teardown')
})

const ARGB_DEPTHS = [
  { depth: 24, visuals: [{ id: 0x21, class: 4, bitsPerPixel: 32 }] },
  { depth: 32, visuals: [{ id: 0x23, class: 4, bitsPerPixel: 32 }] },
]

const open_with_screen = async (depths, visible = false) => {
  const order = [], sent = [], painted = []
  const connection = fake_connection(order, sent, { width: 1920, height: 1080, depths })
  const surface = await open_surface({
    socket: ':1',
    width: 760,
    height: 400,
    visible,
    shim: {},
    connect_of: async () => connection,
    frames: fake_frames(order, painted),
  })
  return { surface, sent, painted, connection }
}

test('a depth-32 visual opens an ARGB window over a matching colormap and presents depth 32', async () => {
  const { surface, sent, painted, connection } = await open_with_screen(ARGB_DEPTHS)
  const packet = sent[0], view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength)
  assert.equal(packet[0], 78, 'CreateColormap comes first')
  assert.equal(view.getUint32(4, true), connection.id_base | 2, 'colormap id')
  assert.equal(view.getUint32(8, true), connection.root, 'colormap belongs to the root window')
  assert.equal(view.getUint32(12, true), 0x23, 'colormap matches the depth-32 visual')
  const created = 16
  assert.equal(packet[created], 1, 'CreateWindow follows the colormap')
  assert.equal(packet[created + 1], 32, 'the window depth is 32')
  assert.equal(view.getUint32(created + 24, true), 0x23, 'the window visual is the depth-32 visual')
  assert.equal(view.getUint32(created + 28, true) & 0x2000, 0x2000, 'CW.Colormap is set')
  assert.equal(view.getUint32(created + 32, true), 0, 'the transparent background pixel is zero')
  assert.equal(view.getUint32(created + 36, true), connection.id_base | 2, 'the window uses the ARGB colormap')
  await surface.present(new Uint8Array(760 * 400 * 4))
  assert.equal(painted[0].depth, 32, 'the presenter receives the depth-32 window depth')
})

test('without a depth-32 visual the launcher keeps the default depth and colormap', async () => {
  const { surface, sent, painted } = await open_with_screen([ARGB_DEPTHS[0]])
  assert.equal(sent[0][0], 1, 'no colormap is created')
  assert.equal(sent[0][1], 24, 'CreateWindow keeps the default depth')
  assert.equal(sent[0][24], 0, 'the visual stays zero (inherit from parent)')
  await surface.present(new Uint8Array(760 * 400 * 4))
  assert.equal(painted[0].depth, 24)
})

const mapping_reply = (rows) => {
  const per = 2, bytes = new Uint8Array(32 + rows.length * per * 4), view = new DataView(bytes.buffer)
  bytes[0] = 1
  bytes[1] = per
  rows.forEach((row, index) => row.forEach((sym, column) => view.setUint32(32 + (index * per + column) * 4, sym, true)))
  return bytes
}

const hotkey_open = async ({ fail = false, events = [] } = {}) => {
  const order = [], sent = [], painted = []
  const base = fake_connection(order, sent)
  const connection = {
    ...base,
    async pump() {
      return events.splice(0, events.length)
    },
    async roundtrip(packet) {
      if (packet[0] === 101) return mapping_reply([[0x61, 0x41], [0x64, 0x44], [0x65, 0x45]])
      if (packet[0] === 43 && fail) throw new Error('x11: X error code=10')
      const reply = new Uint8Array(32)
      reply[0] = 1
      reply[1] = 1
      return reply
    },
  }
  const surface = await open_surface({
    socket: ':1',
    width: 760,
    height: 400,
    visible: false,
    shim: {},
    connect_of: async () => connection,
    frames: fake_frames(order, painted),
  })
  return { surface, sent }
}

test('grab_hotkey grabs Super+d on the root window for every lock combination', async () => {
  const { surface, sent } = await hotkey_open()
  assert.equal(await surface.grab_hotkey(), true)
  const grabs = sent[1]
  assert.equal(grabs.length, 4 * 16)
  const combos = []
  for (let index = 0; index < 4; index += 1) {
    const packet = grabs.subarray(index * 16, (index + 1) * 16)
    const view = new DataView(packet.buffer, packet.byteOffset, 16)
    assert.equal(packet[0], 33)
    assert.equal(view.getUint32(4, true), 0x100)
    assert.equal(packet[10], 9)
    assert.equal(packet[11], 1)
    assert.equal(packet[12], 1)
    combos.push(view.getUint16(8, true))
  }
  assert.deepEqual(combos, [0x40, 0x42, 0x50, 0x52])
  assert.equal(await surface.grab_hotkey(), true, 'a second grab is a no-op')
  await surface.ungrab_hotkey()
  const undos = sent[sent.length - 1]
  assert.equal(undos.length, 4 * 12)
  assert.equal(undos[0], 34)
  assert.equal(undos[1], 9)
})

test('a BadAccess grab failure reports false and leaves no partial grab', async () => {
  const { surface, sent } = await hotkey_open({ fail: true })
  assert.equal(await surface.grab_hotkey(), false)
  const undos = sent[sent.length - 1]
  assert.equal(undos.length, 4 * 12)
  assert.equal(undos[0], 34)
  assert.equal(undos[1], 9)
})

test('auto-repeat release/press pairs for Super+d collapse to one toggle', async () => {
  const events = [
    { type: 2, keycode: 9, state: 0x40, time: 100 },
    { type: 3, keycode: 9, state: 0x40, time: 100 },
    { type: 2, keycode: 9, state: 0x40, time: 100 },
    { type: 3, keycode: 9, state: 0x40, time: 200 },
    { type: 2, keycode: 9, state: 0x40, time: 300 },
  ]
  const { surface } = await hotkey_open({ events })
  const messages = await surface.pump()
  assert.equal(messages.length, 2)
  assert.deepEqual(messages.map((message) => [message.keyval, message.state]), [[0x64, 0x40], [0x64, 0x40]])
})

test('a later Super+d press is not dropped because an earlier release shared its timestamp', async () => {
  const events = [{ type: 3, keycode: 9, state: 0x40, time: 100 }]
  const { surface } = await hotkey_open({ events })
  assert.deepEqual(await surface.pump(), [])
  events.push({ type: 2, keycode: 9, state: 0x40, time: 100 })
  const messages = await surface.pump()
  assert.equal(messages.length, 1)
  assert.equal(messages[0].keyval, 0x64)
})

const grab_open = async ({ keyboard = 0, pointer = 0 } = {}) => {
  const order = [], sent = [], requests = []
  const base = fake_connection(order, sent)
  const connection = {
    ...base,
    async send(packet) {
      order.push('x11')
      sent.push(packet)
      return packet.length
    },
    async roundtrip(packet) {
      requests.push(packet)
      if (packet[0] === 101) return mapping_reply([[0x61, 0x41], [0x64, 0x44]])
      const reply = new Uint8Array(32)
      reply[0] = 1
      if (packet[0] === 31) reply[1] = keyboard
      else if (packet[0] === 26) reply[1] = pointer
      return reply
    },
  }
  const surface = await open_surface({
    socket: ':1',
    width: 760,
    height: 400,
    visible: false,
    shim: {},
    connect_of: async () => connection,
    frames: fake_frames(order, []),
  })
  return { surface, sent, requests, order }
}

const grab_requests = (requests) => requests.filter((packet) => packet[0] === 31 || packet[0] === 26)
const packets_in = (bytes) => {
  const out = []
  let at = 0
  while (at + 4 <= bytes.length) {
    const words = bytes[at + 2] | (bytes[at + 3] << 8), length = words * 4
    if (words === 0 || at + length > bytes.length) break
    out.push(bytes.subarray(at, at + length))
    at += length
  }
  return out
}
const sent_packets = (sent) => sent.flatMap(packets_in)

test('grab takes the keyboard and the pointer so no other window stays interactive', async () => {
  const { surface, requests } = await grab_open()
  assert.equal(await surface.grab(), true)
  const grabbed = grab_requests(requests)
  assert.deepEqual(grabbed.map((packet) => packet[0]), [31, 26])
  const keyboard = grabbed[0], pointer = grabbed[1]
  const kv = new DataView(keyboard.buffer, keyboard.byteOffset, keyboard.byteLength)
  const pv = new DataView(pointer.buffer, pointer.byteOffset, pointer.byteLength)
  assert.equal(kv.getUint32(4, true), 0x200001, 'the keyboard grab is on the launcher window')
  assert.equal(keyboard[1], 0, 'the grab is not owner-events')
  assert.equal(pv.getUint32(4, true), 0x200001, 'the pointer grab is on the launcher window')
  assert.equal(pv.getUint16(8, true), 4 | 8 | 64, 'the pointer grab watches buttons and motion')
})

test('a refused pointer grab releases the keyboard grab instead of staying half-modal', async () => {
  const { surface, sent, requests } = await grab_open({ pointer: 1 })
  assert.equal(await surface.grab(), false)
  assert.deepEqual(grab_requests(requests).map((packet) => packet[0]), [31, 26])
  assert.equal(sent[sent.length - 1][0], 32, 'the keyboard grab is rolled back')
})

test('a refused keyboard grab never attempts the pointer grab', async () => {
  const { surface, requests } = await grab_open({ keyboard: 1 })
  assert.equal(await surface.grab(), false)
  assert.deepEqual(grab_requests(requests).map((packet) => packet[0]), [31])
})

test('ungrab releases both the keyboard and the pointer', async () => {
  const { surface, sent } = await grab_open()
  sent.length = 0
  await surface.ungrab()
  assert.equal(sent.length, 1)
  assert.equal(sent[0][0], 32, 'UngrabKeyboard comes first')
  assert.equal(sent[0].length, 16)
  assert.equal(sent[0][8], 27, 'UngrabPointer follows it')
})

test('the keyboard map is fetched during open so grab and first key need no extra roundtrip', async () => {
  const { surface, requests } = await grab_open()
  assert.equal(requests.filter((packet) => packet[0] === 101).length, 1, 'one mapping request during open')
  requests.length = 0
  assert.equal(await surface.grab(), true)
  assert.equal(requests.some((packet) => packet[0] === 101), false, 'grab reuses the cached map')
  assert.deepEqual(grab_requests(requests).map((packet) => packet[0]), [31, 26])
})

test('the blank grab cursor is created with the window, not on show', async () => {
  const { surface, sent } = await grab_open()
  assert.ok(sent_packets(sent).some((packet) => packet[0] === 93), 'CreateCursor is sent during open')
  assert.equal(await surface.grab(), true)
  assert.equal(sent_packets(sent).filter((packet) => packet[0] === 93).length, 1, 'grab reuses it')
})

test('grab creates and installs a blank cursor for the pointer grab', async () => {
  const { surface, sent, requests } = await grab_open()
  assert.equal(await surface.grab(), true)
  const packets = sent_packets(sent)
  const created = packets.find((packet) => packet[0] === 93)
  assert.ok(created !== null && created !== undefined, 'CreateCursor is sent')
  const cursor = new DataView(created.buffer, created.byteOffset, created.byteLength).getUint32(4, true)
  assert.notEqual(cursor, 0, 'the blank cursor has a resource id')
  const pixmap = packets.find((packet) => packet[0] === 53)
  assert.ok(pixmap !== undefined, 'the blank cursor source pixmap is created')
  assert.equal(pixmap[1], 1, 'the source pixmap has depth 1')
  const image = packets.find((packet) => packet[0] === 72)
  assert.ok(image !== undefined, 'the blank source is cleared')
  assert.equal(image[21], 1, 'PutImage targets the depth-1 pixmap')
  assert.equal(image[24], 0, 'the single source bit is transparent')
  const pointer = requests.find((packet) => packet[0] === 26)
  const pv = new DataView(pointer.buffer, pointer.byteOffset, pointer.byteLength)
  assert.equal(pv.getUint32(16, true), cursor, 'GrabPointer uses the blank cursor')
})

test('a later grab reuses the blank cursor instead of leaking cursors', async () => {
  const { surface, sent, requests } = await grab_open()
  await surface.grab()
  await surface.ungrab()
  sent.length = 0
  requests.length = 0
  assert.equal(await surface.grab(), true)
  assert.equal(sent_packets(sent).some((packet) => packet[0] === 93), false, 'no second cursor is created')
  const pointers = requests.filter((packet) => packet[0] === 26)
  assert.equal(pointers.length, 1)
  const cursor = new DataView(pointers[0].buffer, pointers[0].byteOffset, pointers[0].byteLength)
    .getUint32(16, true)
  assert.notEqual(cursor, 0)
})

test('closing a visible launcher releases the grab and frees the blank cursor', async () => {
  const { surface, sent, order } = await grab_open()
  await surface.grab()
  sent.length = 0
  order.length = 0
  await surface.close()
  const types = sent_packets(sent).map((packet) => packet[0])
  assert.ok(types.includes(32), 'UngrabKeyboard is sent')
  assert.ok(types.includes(27), 'UngrabPointer restores the previous cursor')
  assert.ok(types.includes(95), 'FreeCursor releases the blank cursor')
  assert.deepEqual(order, ['x11', 'x11', 'canvas-close', 'close'], 'grabs release before teardown')
})
