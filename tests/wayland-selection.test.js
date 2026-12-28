// wayland-selection — primary selection both ways, full mime streams and
// bounded chunked supplies.

import { assert, test } from 'test:runner'
import { selection_request_event } from 'rt:x11/server/protocol/events.js'
import { change_property, get_property } from 'rt:x11/server/properties.js'
import { decode_local_event } from 'rt:x11/server/selections.js'
import { create_state } from '../src/server/state.js'
import { create_data_bridge, TEXT_PLAIN, TEXT_UTF8 } from '../src/wayland/data.js'
import { EVENT_TYPES } from '../src/wayland/events.js'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const LOCAL_WINDOW = 0x7ff0
const REQUESTOR = 0x7ff1
const OWNER_WINDOW = 0x5001
const OWNER_CLIENT = 5

const fake_selections = () => {
  const owners = new Map()
  const local = new Set()
  const installed = new Map()
  let window = null
  return {
    owners,
    local,
    installed,
    get_owner: (_state, selection) => owners.get(selection) ?? null,
    is_local_owner: (_state, selection) => local.has(selection),
    install_local_owner: (_state, selection, time, handler) => {
      local.add(selection)
      installed.set(selection, handler)
      owners.set(selection, { owner: LOCAL_WINDOW, time })
      return LOCAL_WINDOW
    },
    clear_local_owner: (_state, selection) => {
      local.delete(selection)
      owners.delete(selection)
    },
    requestor_window: (state) => {
      if (window === null) {
        window = { type: 'window', id: REQUESTOR, owner: 0x7ff2, properties: new Map(), children: [] }
        state.resources.set(window.id, window)
      }
      return window
    },
    decode_local_event,
  }
}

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
  const supplies = []
  const answers = new Map()
  const supported = new Set()
  return {
    calls,
    supplies,
    answers,
    supported,
    answer: (name, handler) => answers.set(name, handler),
    has: (name) => supported.has(name),
    call: (name, ...args) => {
      calls.push([name, ...args])
      const handler = answers.get(name)
      return Promise.resolve(handler === undefined ? 0 : handler(...args))
    },
  }
}

const setup = (chunks = []) => {
  const state = create_state({ width: 200, height: 200 })
  const selections = fake_selections()
  const host = fake_host()
  const io = fake_io(chunks)
  const bridge = create_data_bridge(state, host, { selections, io })
  return { state, selections, host, io, bridge }
}

const add_client = (state, id) => {
  const client = { id, sequence: 5, little: true, out: [], outFds: [], closed: false }
  state.clients.push(client)
  return client
}

const add_window = (state, id, owner) => {
  const window = { type: 'window', id, owner, properties: new Map(), children: [] }
  state.resources.set(id, window)
  return window
}

const request_bytes = (state, { selection, requestor, property, target }) =>
  selection_request_event(0, {
    time: 1,
    owner: LOCAL_WINDOW,
    requestor,
    selection: state.atoms.intern(selection),
    target: state.atoms.intern(target),
    property: state.atoms.intern(property),
  }, true)

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

const select_primary = (bridge, { offer = 21, mimes = [TEXT_UTF8, 'image/png'] } = {}) => {
  bridge.handle({ type: EVENT_TYPES.PRIMARY_OFFER, a: offer, b: 1, text: mimes.join('\n') })
  bridge.handle({ type: EVENT_TYPES.PRIMARY_OFFER_DONE, a: offer })
  bridge.handle({ type: EVENT_TYPES.PRIMARY_SELECTION, a: offer })
}

await test('PRIMARY selection becomes the X PRIMARY local owner without touching CLIPBOARD', () => {
  const { state, selections, bridge } = setup()
  select_primary(bridge, { mimes: [TEXT_UTF8, 'image/png'] })
  const primary = state.atoms.intern('PRIMARY')
  const clipboard = state.atoms.intern('CLIPBOARD')
  assert.ok(selections.local.has(primary))
  assert.equal(selections.local.has(clipboard), false)
  assert.deepEqual(bridge.state_of().waylandPrimarySelection.mimes, [TEXT_UTF8, 'image/png'])
  assert.equal(bridge.state_of().waylandSelection, null)
})

await test('an X PRIMARY request reads the Wayland primary offer through primary_read', async () => {
  const { state, selections, host, bridge } = setup([encoder.encode('primary-wayland')])
  const client = add_client(state, 6)
  const requestor = add_window(state, 0x5100, 6)
  host.answer('primary_read', () => 43)
  select_primary(bridge)
  selections.installed.get(state.atoms.intern('PRIMARY'))(
    state,
    request_bytes(state, {
      selection: 'PRIMARY',
      requestor: requestor.id,
      property: 'WL_PROP',
      target: 'UTF8_STRING',
    }),
  )
  await settle()
  await bridge.sync()
  await bridge.sync()
  const property = get_property(requestor, state.atoms.intern('WL_PROP'))
  assert.equal(decoder.decode(property.data), 'primary-wayland')
  assert.equal(client.out.length, 1, 'the requestor was notified')
  assert.equal(host.calls.some(([name]) => name === 'primary_read'), true)
  assert.equal(host.calls.some(([name]) => name === 'data_read'), false)
})

await test('an X PRIMARY owner creates a Wayland primary source, never a clipboard source', async () => {
  const { state, selections, host, bridge } = setup()
  const owner = add_client(state, OWNER_CLIENT)
  add_window(state, OWNER_WINDOW, OWNER_CLIENT)
  host.answer('primary_source', () => 31)
  selections.owners.set(state.atoms.intern('PRIMARY'), { owner: OWNER_WINDOW, time: 1 })
  host.calls.length = 0
  await bridge.sync()
  assert.equal(bridge.state_of().xPrimarySource.source, 0, 'it waits for TARGETS')
  assert.equal(host.calls.some(([name]) => name === 'data_source'), false)

  const request = owner.out.at(-1)
  const view = new DataView(request.buffer, request.byteOffset, request.byteLength)
  const propertyAtom = view.getUint32(24, true)
  const requestor = selections.requestor_window(state)
  const bytes = new Uint8Array(8)
  const ids = new DataView(bytes.buffer)
  ids.setUint32(0, state.atoms.intern('UTF8_STRING'), true)
  ids.setUint32(4, state.atoms.intern('image/png'), true)
  change_property(state, requestor, propertyAtom, state.atoms.intern('ATOM'), 32, bytes, 0)
  await bridge.sync()
  const created = host.calls.find(([name]) => name === 'primary_source')
  assert.ok(created !== undefined)
  assert.equal(created[1], 1)
  assert.equal(created[2], `${TEXT_UTF8}\nimage/png`)
  assert.equal(bridge.state_of().xPrimarySource.source, 31)

  selections.owners.delete(state.atoms.intern('PRIMARY'))
  await bridge.sync()
  assert.ok(host.calls.some(([name, id]) => name === 'primary_source_destroy' && id === 31))
  assert.equal(bridge.state_of().xPrimarySource, null)
})

await test('PRIMARY_SEND reads the X PRIMARY owner and answers with primary_supply', async () => {
  const { state, selections, host, io, bridge } = setup()
  const owner = add_client(state, OWNER_CLIENT)
  add_window(state, OWNER_WINDOW, OWNER_CLIENT)
  host.answer('primary_source', () => 41)
  selections.owners.set(state.atoms.intern('PRIMARY'), { owner: OWNER_WINDOW, time: 1 })
  await bridge.sync()
  const request = owner.out.at(-1)
  const view = new DataView(request.buffer, request.byteOffset, request.byteLength)
  const propertyAtom = view.getUint32(24, true)
  const requestor = selections.requestor_window(state)
  change_property(state, requestor, propertyAtom, state.atoms.intern('ATOM'), 32, new Uint8Array(4), 0)
  await bridge.sync()
  bridge.handle({ type: EVENT_TYPES.PRIMARY_SEND, a: 41, b: 88, text: TEXT_UTF8 })
  const selectionRequest = owner.out.at(-1)
  const selectionView = new DataView(selectionRequest.buffer, selectionRequest.byteOffset, selectionRequest.byteLength)
  const property = selectionView.getUint32(24, true)
  change_property(state, requestor, property, state.atoms.intern('UTF8_STRING'), 8, encoder.encode('from-x-primary'), 0)
  host.answer('primary_supply', (token, pointer, length) => {
    host.supplies.push([token, decoder.decode(io.memory.get(pointer).slice(0, length))])
    return 0
  })
  await bridge.sync()
  assert.deepEqual(host.supplies, [[88, 'from-x-primary']])
  assert.equal(host.calls.some(([name]) => name === 'data_supply'), false)
  assert.equal(host.calls.some(([name]) => name === 'primary_supply'), true)
})

await test('a mime list split across 255-byte offer chunks is streamed without truncation', () => {
  const { state, bridge } = setup()
  const mimes = [
    TEXT_UTF8,
    'application/vnd.example.super-long-mime-type-with-a-very-long-parameter-name;param=value-0123456789',
    'text/uri-list',
    'application/x-wayland-drag-and-drop-long-descriptor;charset=utf-8;extra=abcdefghijklmnopqrstuvwxyz0123456789',
    'application/vnd.example.another-very-long-mime-type-for-streaming-coverage;token=0123456789abcdef',
    'application/vnd.example.third-long-mime-type;param=abcdefghijklmnopqrstuvwxyz0123456789',
    'image/png',
  ]
  const text = mimes.join('\n')
  assert.ok(text.length > 255, 'the fixture is longer than one event tail')
  const chunks = []
  for (let at = 0; at < text.length; at += 255) chunks.push(text.slice(at, at + 255))
  chunks.forEach((chunk, index) => {
    bridge.handle({ type: EVENT_TYPES.DATA_OFFER, a: 55, b: 1, text: chunk })
    if (index === 0) assert.ok(bridge.offers.get(55).mimes.length <= mimes.length)
  })
  bridge.handle({ type: EVENT_TYPES.DATA_OFFER_DONE, a: 55 })
  assert.deepEqual(bridge.offers.get(55).mimes, mimes)
  bridge.handle({ type: EVENT_TYPES.SELECTION, a: 55 })
  assert.deepEqual(bridge.state_of().waylandSelection.mimes, mimes)
  assert.equal(state.atoms.intern('CLIPBOARD') > 0, true)
})

await test('a large supply uses begin/chunk/end with a bounded number of chunks per tick', async () => {
  const payload = new Uint8Array(65536 * 5).fill(66)
  const { state, selections, host, io, bridge } = setup()
  const owner = add_client(state, OWNER_CLIENT)
  add_window(state, OWNER_WINDOW, OWNER_CLIENT)
  host.supported.add('data_supply_chunk')
  host.answer('data_source', () => 51)
  host.answer('data_supply_begin', () => 0)
  host.answer('data_supply_chunk', (token, pointer, length) => {
    host.supplies.push([token, length, decoder.decode(io.memory.get(pointer).slice(0, 4))])
    return 0
  })
  host.answer('data_supply_end', () => 0)
  selections.owners.set(state.atoms.intern('CLIPBOARD'), { owner: OWNER_WINDOW, time: 1 })
  await bridge.sync()
  const request = owner.out.at(-1)
  const view = new DataView(request.buffer, request.byteOffset, request.byteLength)
  const propertyAtom = view.getUint32(24, true)
  const requestor = selections.requestor_window(state)
  change_property(state, requestor, propertyAtom, state.atoms.intern('ATOM'), 32, new Uint8Array(4), 0)
  await bridge.sync()
  bridge.handle({ type: EVENT_TYPES.DATA_SEND, a: 51, b: 90, text: TEXT_UTF8 })
  const selectionRequest = owner.out.at(-1)
  const selectionView = new DataView(selectionRequest.buffer, selectionRequest.byteOffset, selectionRequest.byteLength)
  const property = selectionView.getUint32(24, true)
  change_property(state, requestor, property, state.atoms.intern('UTF8_STRING'), 8, payload, 0)

  await bridge.sync()
  const afterFirst = host.calls.filter(([name]) => name === 'data_supply_chunk').length
  assert.equal(afterFirst, 4, 'the first tick writes only the chunk budget')
  assert.equal(host.calls.some(([name]) => name === 'data_supply_end'), false)
  await bridge.sync()
  const chunks = host.calls.filter(([name]) => name === 'data_supply_chunk')
  assert.equal(chunks.length, 5)
  assert.equal(host.calls.some(([name]) => name === 'data_supply_end'), true)
  assert.equal(host.supplies.reduce((sum, [, length]) => sum + length, 0), payload.length)
  assert.equal(host.supplies.every(([, length]) => length === 65536), true)
  assert.equal(host.supplies.every(([, , head]) => head === 'BBBB'), true)
})
