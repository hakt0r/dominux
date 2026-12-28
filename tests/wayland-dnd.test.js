// wayland-dnd — start_drag state machine and the XDND both-way bridge.

import { assert, test } from 'test:runner'
import { client_message_event, selection_request_event } from 'rt:x11/server/protocol/events.js'
import { change_property, get_property } from 'rt:x11/server/properties.js'
import { root_window } from 'rt:x11/server/windows.js'
import { create_state } from '../src/server/state.js'
import { DND_ACTIONS, EVENT_TYPES } from '../src/wayland/events.js'
import { create_dnd_bridge } from '../src/wayland/dnd.js'
import { TEXT_UTF8 } from '../src/wayland/mimes.js'
import {
  apply_xdnd_aware,
  decode_client_message,
  enter_data,
  pack_position,
  types_from_message,
} from '../src/wayland/xdnd.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

const fake_io = (chunks = []) => {
  const memory = new Map()
  let next = 1
  let index = 0
  return {
    memory,
    alloc: async (size) => {
      const pointer = next++
      memory.set(pointer, new Uint8Array(size))
      return pointer
    },
    free: async (pointer) => memory.delete(pointer),
    write_bytes: async (pointer, bytes) => memory.set(pointer, bytes.slice()),
    read_bytes: async (pointer, size) => (memory.get(pointer) ?? new Uint8Array(size)).slice(0, size),
    read: async (_fd, pointer) => {
      if (index >= chunks.length) return 0
      const chunk = chunks[index++]
      memory.set(pointer, chunk.slice())
      return chunk.length
    },
    close: async () => 0,
    set_nonblock: async () => 0,
  }
}

const fake_host = () => {
  const calls = []
  const answers = new Map()
  return {
    calls,
    answer: (name, handler) => answers.set(name, handler),
    has: () => false,
    call: (name, ...args) => {
      calls.push([name, ...args])
      const handler = answers.get(name)
      return Promise.resolve(handler === undefined ? 0 : handler(...args))
    },
  }
}

const add_client = (state, id) => {
  const client = { id, sequence: 0, little: true, out: [], outFds: [], closed: false }
  state.clients.push(client)
  return client
}

const add_window = (state, id, owner, { x = 0, y = 0, width = 200, height = 200 } = {}) => {
  const root = root_window(state)
  const window = {
    type: 'window',
    id,
    parent: root.id,
    children: [],
    owner,
    x,
    y,
    width,
    height,
    borderWidth: 0,
    mapped: true,
    depth: 24,
    class: 1,
    visual: state.screen.rootVisual,
    properties: new Map(),
    attributes: { overrideRedirect: false, eventMasks: new Map(), dontPropagate: 0 },
  }
  state.resources.set(id, window)
  root.children.push(id)
  return window
}

const setup = (chunks = []) => {
  const state = create_state({ width: 800, height: 600 })
  if (state.input.pointer === undefined) state.input.pointer = { x: 10, y: 10 }
  state.input.pointer.x = 10
  state.input.pointer.y = 10
  const host = fake_host()
  const io = fake_io(chunks)
  const bridge = create_dnd_bridge(state, host, { io })
  return { state, host, io, bridge }
}

const drag_start = (a, { icon = 8, mimes = [TEXT_UTF8, 'text/uri-list'] } = {}) => ({
  type: EVENT_TYPES.DRAG_START,
  a,
  b: 20,
  c: icon,
  d: 99,
  width: DND_ACTIONS.COPY | DND_ACTIONS.MOVE,
  height: DND_ACTIONS.COPY,
  text: mimes.join('\n'),
})

const messages_of = (client) =>
  client.out.map((packet) => decode_client_message(packet)).filter((item) => item !== null)

const push_message = (state, client, window, typeName, data) => {
  client.out.push(client_message_event(client.sequence, {
    window,
    type: state.atoms.intern(typeName),
    format: 32,
    data,
  }, client.little))
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

await test('a Wayland drag source sends XDND enter/position/drop and finishes with the target action', async () => {
  const { state, host, bridge } = setup([encoder.encode('drag-bytes')])
  const targetClient = add_client(state, 6)
  const targetWindow = add_window(state, 0x5001, 6)
  apply_xdnd_aware(state, targetWindow)
  host.answer('drag_read', () => 77)

  const drag = bridge.handle(drag_start(7))
  assert.equal(drag.icon, 8)
  assert.deepEqual(drag.mimes, [TEXT_UTF8, 'text/uri-list'])
  assert.deepEqual(host.calls.find(([name]) => name === 'dnd_icon'), ['dnd_icon', 7, 8])

  bridge.handle({ type: EVENT_TYPES.DRAG_MOTION, a: 7, b: -1, c: 10, d: 10 })
  const sent = messages_of(targetClient)
  assert.deepEqual(sent.map((message) => state.atoms.name(message.typeId)), ['XdndEnter', 'XdndPosition'])
  const sourceWindow = state.xdndWindow.id
  assert.equal(sent[0].data[0], sourceWindow)
  assert.equal((sent[0].data[1] >>> 24) & 0xff, 5)
  assert.equal(sent[0].data[2], state.atoms.intern('UTF8_STRING'))
  assert.equal(sent[1].data[0], sourceWindow)
  assert.equal(sent[1].data[2], pack_position(10, 10))
  assert.equal(sent[1].data[4], state.atoms.intern('XdndActionCopy'))

  targetClient.out.length = 0
  push_message(state, state.xdndClient, state.xdndWindow.id, 'XdndStatus', [
    targetWindow.id,
    1,
    0,
    0,
    state.atoms.intern('XdndActionCopy'),
  ])
  await bridge.sync()
  assert.equal(drag.accepted, true)
  assert.deepEqual(host.calls.find(([name]) => name === 'dnd_source_action'), [
    'dnd_source_action',
    7,
    DND_ACTIONS.COPY,
  ])

  bridge.handle({ type: EVENT_TYPES.DRAG_DROP, a: 7, b: -1, c: 10, d: 10 })
  assert.equal(drag.state, 'dropping')
  const dropped = messages_of(targetClient).at(-1)
  assert.equal(state.atoms.name(dropped.typeId), 'XdndDrop')
  assert.deepEqual(host.calls.find(([name]) => name === 'dnd_source_drop_performed'), ['dnd_source_drop_performed', 7])

  state.xdndClient.out.push(selection_request_event(0, {
    time: 1,
    owner: sourceWindow,
    requestor: targetWindow.id,
    selection: state.atoms.intern('XdndSelection'),
    target: state.atoms.intern('UTF8_STRING'),
    property: state.atoms.intern('XD_PROP'),
  }, true))
  await bridge.sync()
  await settle()
  await bridge.sync()
  await bridge.sync()
  const property = get_property(targetWindow, state.atoms.intern('XD_PROP'))
  assert.ok(property !== null, 'the drag source answered the XdndSelection request')
  assert.equal(decoder.decode(property.data), 'drag-bytes')
  assert.ok(targetClient.out.some((packet) => packet[0] === 31), 'the target got SelectionNotify')

  push_message(state, state.xdndClient, state.xdndWindow.id, 'XdndFinished', [
    targetWindow.id,
    1,
    state.atoms.intern('XdndActionCopy'),
    0,
    0,
  ])
  await bridge.sync()
  assert.deepEqual(host.calls.find(([name]) => name === 'dnd_finished'), ['dnd_finished', 7, DND_ACTIONS.COPY])
  assert.equal(drag.state, 'finished')
})

await test('a Wayland target surface drives enter/motion/drop for a Wayland drag', () => {
  const { state, host, bridge } = setup()
  state.waylandClient = { id: 9 }
  state.waylandSurfaces = new Map([[21, { id: 21, window: { id: 0x530 } }]])
  bridge.handle(drag_start(10))
  bridge.handle({ type: EVENT_TYPES.DRAG_MOTION, a: 10, b: 21, c: 3, d: 4 })
  assert.deepEqual(host.calls.find(([name]) => name === 'dnd_target_enter'), ['dnd_target_enter', 10, 21, 3, 4])
  bridge.handle({ type: EVENT_TYPES.DRAG_MOTION, a: 10, b: 21, c: 5, d: 6 })
  assert.deepEqual(host.calls.find(([name]) => name === 'dnd_target_motion'), ['dnd_target_motion', 10, 5, 6])
  const drag = bridge.handle({ type: EVENT_TYPES.DRAG_DROP, a: 10, b: 21, c: 5, d: 6 })
  assert.equal(drag.state, 'dropping')
  assert.deepEqual(host.calls.find(([name]) => name === 'dnd_target_drop'), ['dnd_target_drop', 10])
  assert.deepEqual(host.calls.find(([name]) => name === 'dnd_source_drop_performed'), ['dnd_source_drop_performed', 10])
  bridge.handle({ type: EVENT_TYPES.DRAG_CANCELLED, a: 10 })
  assert.deepEqual(host.calls.find(([name]) => name === 'dnd_cancelled'), ['dnd_cancelled', 10])
})

await test('an incoming X drag enters the Wayland target, negotiates actions and sends XdndFinished', async () => {
  const { state, host, bridge } = setup()
  const sourceClient = add_client(state, 7)
  add_window(state, 0x5000, 7)
  state.waylandClient = { id: 9, out: [] }
  state.waylandSurfaces = new Map([[21, { id: 21, window: { id: 0x520 } }]])

  push_message(state, state.waylandClient, 0x520, 'XdndEnter', [
    0x5000,
    5 << 24,
    state.atoms.intern('UTF8_STRING'),
    state.atoms.intern('image/png'),
    0,
  ])
  await bridge.sync()
  const drag = bridge.incoming_for(0x520)
  assert.ok(drag !== null)
  assert.deepEqual(drag.mimes, [TEXT_UTF8, 'image/png'])
  assert.deepEqual(host.calls.find(([name]) => name === 'dnd_target_begin'), [
    'dnd_target_begin',
    drag.id,
    21,
    `${TEXT_UTF8}\nimage/png`,
  ])

  sourceClient.out.length = 0
  push_message(state, state.waylandClient, 0x520, 'XdndPosition', [
    0x5000,
    0,
    pack_position(20, 30),
    0,
    state.atoms.intern('XdndActionCopy'),
  ])
  await bridge.sync()
  assert.deepEqual(host.calls.find(([name]) => name === 'dnd_target_motion'), ['dnd_target_motion', drag.id, 20, 30])
  const status = messages_of(sourceClient).at(-1)
  assert.equal(state.atoms.name(status.typeId), 'XdndStatus')
  assert.equal(status.data[0], 0x520)
  assert.equal(status.data[1], 2, 'not accepted yet, keep sending positions')

  bridge.handle({
    type: EVENT_TYPES.DRAG_ACCEPT,
    a: drag.id,
    b: 1,
    c: DND_ACTIONS.COPY | DND_ACTIONS.MOVE,
    text: TEXT_UTF8,
  })
  bridge.handle({
    type: EVENT_TYPES.DRAG_TARGET_ACTIONS,
    a: drag.id,
    b: DND_ACTIONS.COPY | DND_ACTIONS.MOVE,
    c: DND_ACTIONS.MOVE,
  })
  assert.equal(drag.accepted, true)
  push_message(state, state.waylandClient, 0x520, 'XdndPosition', [
    0x5000,
    0,
    pack_position(24, 34),
    0,
    state.atoms.intern('XdndActionMove'),
  ])
  await bridge.sync()
  const accepted = messages_of(sourceClient).at(-1)
  assert.equal(accepted.data[1], 3, 'accepted and position wanted')
  assert.equal(accepted.data[4], state.atoms.intern('XdndActionMove'))

  push_message(state, state.waylandClient, 0x520, 'XdndDrop', [0x5000, 0, 0, 0, 0])
  await bridge.sync()
  assert.deepEqual(host.calls.find(([name]) => name === 'dnd_target_drop'), ['dnd_target_drop', drag.id])
  assert.equal(drag.state, 'dropping')
  bridge.handle({ type: EVENT_TYPES.DRAG_TARGET_FINISH, a: drag.id, b: DND_ACTIONS.MOVE })
  const finished = messages_of(sourceClient).at(-1)
  assert.equal(state.atoms.name(finished.typeId), 'XdndFinished')
  assert.equal(finished.data[0], 0x520)
  assert.equal(finished.data[1], 1)
  assert.equal(finished.data[2], state.atoms.intern('XdndActionMove'))
  assert.equal(drag.state, 'finished')
})

await test('more than three XDND mime types travel through XdndTypeList', () => {
  const { state } = setup()
  const client = add_client(state, 6)
  const source = add_window(state, 0x5010, 6)
  const mimes = [TEXT_UTF8, 'text/plain', 'text/uri-list', 'image/png', 'application/octet-stream']
  const data = enter_data(state, source.id, mimes)
  assert.equal(data[1] & 1, 1)
  assert.equal(data[2], state.atoms.intern('XdndTypeList'))
  assert.deepEqual(types_from_message(state, { data }), mimes)
  assert.ok(get_property(source, state.atoms.intern('XdndTypeList')) !== null)
})

await test('an X target requesting XdndSelection after drop gets TARGETS and the drag bytes', async () => {
  const { state, host, bridge } = setup([encoder.encode('payload')])
  const targetClient = add_client(state, 6)
  const targetWindow = add_window(state, 0x5020, 6)
  apply_xdnd_aware(state, targetWindow)
  host.answer('drag_read', () => 88)
  bridge.handle(drag_start(12, { mimes: ['text/uri-list', TEXT_UTF8] }))
  bridge.handle({ type: EVENT_TYPES.DRAG_MOTION, a: 12, b: -1, c: 10, d: 10 })
  bridge.handle({ type: EVENT_TYPES.DRAG_DROP, a: 12, b: -1, c: 10, d: 10 })
  const sourceWindow = state.xdndWindow.id
  state.xdndClient.out.push(selection_request_event(0, {
    time: 1,
    owner: sourceWindow,
    requestor: targetWindow.id,
    selection: state.atoms.intern('XdndSelection'),
    target: state.atoms.intern('TARGETS'),
    property: state.atoms.intern('TARGETS_PROP'),
  }, true))
  await bridge.sync()
  await settle()
  await bridge.sync()
  await settle()
  await bridge.sync()
  const targets = get_property(targetWindow, state.atoms.intern('TARGETS_PROP'))
  assert.ok(targets !== null)
  const view = new DataView(targets.data.buffer, targets.data.byteOffset, targets.data.byteLength)
  const names = [0, 1, 2].map((index) => state.atoms.name(view.getUint32(index * 4, true)))
  assert.deepEqual(names, ['text/uri-list', 'UTF8_STRING', 'TARGETS'])
})
