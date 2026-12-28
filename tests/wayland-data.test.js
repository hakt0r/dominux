// wayland-data — mime mapping and the clipboard ownership state machine.

import { test, assert } from 'test:runner'
import { selection_request_event } from 'rt:x11/server/protocol/events.js'
import { create_state } from '../src/server/state.js'
import { get_property, change_property, delete_property } from 'rt:x11/server/properties.js'
import { decode_local_event } from 'rt:x11/server/selections.js'
import {
  TEXT_PLAIN,
  TEXT_UTF8,
  create_data_bridge,
  mime_list,
  wayland_mime_for,
  x_target_for,
} from '../src/wayland/data.js'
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
  return {
    calls,
    supplies,
    answer: (name, handler) => answers.set(name, handler),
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

const offer_and_select = (bridge, { offer = 7, mimes = [TEXT_UTF8, 'image/png'] } = {}) => {
  bridge.handle({ type: EVENT_TYPES.DATA_OFFER, a: offer, b: 1, text: mimes.join('\n') })
  bridge.handle({ type: EVENT_TYPES.DATA_OFFER_DONE, a: offer })
  bridge.handle({ type: EVENT_TYPES.SELECTION, a: offer })
}

const request_bytes = (state, { requestor, property, target }) =>
  selection_request_event(0, {
    time: 1,
    owner: LOCAL_WINDOW,
    requestor,
    selection: state.atoms.intern('CLIPBOARD'),
    target: state.atoms.intern(target),
    property: state.atoms.intern(property),
  }, true)

const atoms_bytes = (ids) => {
  const bytes = new Uint8Array(ids.length * 4)
  const view = new DataView(bytes.buffer)
  ids.forEach((id, index) => view.setUint32(index * 4, id, true))
  return bytes
}

const finish_targets = async (state, selections, bridge, owner, names) => {
  const request = owner.out.at(-1)
  const view = new DataView(request.buffer, request.byteOffset, request.byteLength)
  const property = view.getUint32(24, true)
  const requestor = selections.requestor_window(state)
  const ids = names.map((name) => state.atoms.intern(name))
  change_property(state, requestor, property, state.atoms.intern('ATOM'), 32, atoms_bytes(ids), 0)
  await bridge.sync()
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

await test('mime types map onto X targets and back', () => {
  assert.equal(x_target_for(TEXT_UTF8), 'UTF8_STRING')
  assert.equal(x_target_for(TEXT_PLAIN), 'STRING')
  assert.equal(x_target_for('image/png'), 'image/png')
  assert.equal(wayland_mime_for('UTF8_STRING'), TEXT_UTF8)
  assert.equal(wayland_mime_for('STRING'), TEXT_PLAIN)
  assert.equal(wayland_mime_for('TEXT'), TEXT_PLAIN)
  assert.equal(wayland_mime_for('image/png'), 'image/png')
  assert.deepEqual(mime_list('text/plain;charset=utf-8\nimage/png\n\n'), [TEXT_UTF8, 'image/png'])
})

await test('no selection owns nothing and calls no host command', async () => {
  const { bridge, host } = setup()
  await bridge.sync()
  assert.deepEqual(host.calls, [])
})

await test('pump calls dxwl_data_pump for queued non-blocking transfers', async () => {
  const { bridge, host } = setup()
  host.calls.length = 0
  await bridge.pump()
  assert.deepEqual(host.calls, [['data_pump']])
  host.calls.length = 0
  host.answer('data_pump', () => -1)
  assert.equal(await bridge.pump(), -1, 'a host error is returned to the caller')
  assert.deepEqual(host.calls, [['data_pump']])
})

await test('SELECTION makes the server the local owner and remembers the mimes', () => {
  const { state, selections, bridge } = setup()
  offer_and_select(bridge)
  const clipboard = state.atoms.intern('CLIPBOARD')
  assert.ok(selections.local.has(clipboard), 'the server owns CLIPBOARD')
  assert.ok(selections.installed.has(clipboard), 'requests are routed to the bridge')
  assert.deepEqual(bridge.state_of().waylandSelection.mimes, [TEXT_UTF8, 'image/png'])
})

await test('a TARGETS request answers with the advertised X targets', () => {
  const { state, selections, bridge } = setup()
  const client = add_client(state, 6)
  const requestor = add_window(state, 0x5100, 6)
  offer_and_select(bridge)
  selections.installed.get(state.atoms.intern('CLIPBOARD'))(state, request_bytes(state, {
    requestor: requestor.id,
    property: 'WL_PROP',
    target: 'TARGETS',
  }))
  const property = get_property(requestor, state.atoms.intern('WL_PROP'))
  assert.ok(property !== null, 'the property was written')
  assert.equal(property.type, state.atoms.intern('ATOM'))
  assert.equal(property.format, 32)
  const view = new DataView(property.data.buffer, property.data.byteOffset, property.data.byteLength)
  const targets = [0, 1, 2].map((index) => state.atoms.name(view.getUint32(index * 4, true)))
  assert.deepEqual(targets, ['UTF8_STRING', 'image/png', 'TARGETS'])
  assert.equal(client.out.length, 1, 'the requestor was notified')
  assert.equal(client.out[0][0], 31, 'SelectionNotify')
})

await test('a text request streams the Wayland offer into the X property', async () => {
  const { state, selections, host, bridge } = setup([encoder.encode('from-wayland')])
  const client = add_client(state, 6)
  const requestor = add_window(state, 0x5100, 6)
  host.answer('data_read', () => 42)
  offer_and_select(bridge)
  const bytes = request_bytes(state, { requestor: requestor.id, property: 'WL_PROP', target: 'UTF8_STRING' })
  selections.installed.get(state.atoms.intern('CLIPBOARD'))(state, bytes)
  await settle()
  await bridge.sync()
  await bridge.sync()
  const property = get_property(requestor, state.atoms.intern('WL_PROP'))
  assert.ok(property !== null, 'the property was written')
  assert.equal(decoder.decode(property.data), 'from-wayland')
  assert.equal(client.out.length, 1, 'exactly one SelectionNotify')
})

await test('an X owner becomes a Wayland data source, and its loss destroys it', async () => {
  const { state, selections, host, bridge } = setup()
  const owner = add_client(state, OWNER_CLIENT)
  add_window(state, OWNER_WINDOW, OWNER_CLIENT)
  host.answer('data_source', () => 9)
  selections.owners.set(state.atoms.intern('CLIPBOARD'), { owner: OWNER_WINDOW, time: 1 })
  await bridge.sync()
  assert.equal(bridge.state_of().xSource.source, 0, 'the source waits for TARGETS')
  await finish_targets(state, selections, bridge, owner, ['UTF8_STRING', 'STRING'])
  const created = host.calls.find(([name]) => name === 'data_source')
  assert.ok(created !== undefined, 'a data source was announced')
  assert.equal(created[1], 1, 'on the seat')
  assert.equal(created[2], `${TEXT_UTF8}\n${TEXT_PLAIN}`)
  assert.equal(bridge.state_of().xSource.source, 9)

  selections.owners.delete(state.atoms.intern('CLIPBOARD'))
  await bridge.sync()
  assert.ok(host.calls.some(([name, id]) => name === 'data_source_destroy' && id === 9))
  assert.equal(bridge.state_of().xSource, null)
})

await test('an owner without TARGETS falls back to the text mimes', async () => {
  const { state, selections, host, bridge } = setup()
  const owner = add_client(state, OWNER_CLIENT)
  add_window(state, OWNER_WINDOW, OWNER_CLIENT)
  host.answer('data_source', () => 9)
  selections.owners.set(state.atoms.intern('CLIPBOARD'), { owner: OWNER_WINDOW, time: 1 })
  await bridge.sync()
  await finish_targets(state, selections, bridge, owner, [])
  const created = host.calls.find(([name]) => name === 'data_source')
  assert.equal(created[2], `${TEXT_UTF8}\n${TEXT_PLAIN}`)
})

await test('DATA_SEND reads the X owner and supplies the token', async () => {
  const { state, selections, host, io, bridge } = setup()
  const owner = add_client(state, OWNER_CLIENT)
  add_window(state, OWNER_WINDOW, OWNER_CLIENT)
  host.answer('data_source', () => 9)
  selections.owners.set(state.atoms.intern('CLIPBOARD'), { owner: OWNER_WINDOW, time: 1 })
  await bridge.sync()
  await finish_targets(state, selections, bridge, owner, ['UTF8_STRING', 'STRING'])

  bridge.handle({ type: EVENT_TYPES.DATA_SEND, a: 9, b: 77, text: TEXT_UTF8 })
  const request = owner.out.at(-1)
  assert.ok(request !== undefined, 'the X owner got a SelectionRequest')
  assert.equal(request[0], 30, 'SelectionRequest')
  const view = new DataView(request.buffer, request.byteOffset, request.byteLength)
  const property = view.getUint32(24, true)
  assert.equal(state.atoms.name(property).startsWith('_DOMINUX_SELECTION_'), true)

  const requestor = selections.requestor_window(state)
  change_property(state, requestor, property, state.atoms.intern('UTF8_STRING'), 8, encoder.encode('from-x'), 0)
  host.answer('data_supply', (token, pointer, length) => {
    host.supplies.push([token, decoder.decode(io.memory.get(pointer).slice(0, length))])
    return 0
  })
  await bridge.sync()
  assert.deepEqual(host.supplies, [[77, 'from-x']])
})

await test('the fake default for the read path is a failure notification', async () => {
  const { state, selections, host, bridge } = setup()
  const client = add_client(state, 6)
  const requestor = add_window(state, 0x5100, 6)
  host.answer('data_read', () => -1)
  offer_and_select(bridge)
  selections.installed.get(state.atoms.intern('CLIPBOARD'))(state, request_bytes(state, {
    requestor: requestor.id,
    property: 'WL_PROP',
    target: 'UTF8_STRING',
  }))
  await settle()
  assert.equal(client.out.length, 1)
  const view = new DataView(client.out[0].buffer, client.out[0].byteOffset, client.out[0].byteLength)
  assert.equal(view.getUint32(24, true), 0, 'property None means the target failed')
})

await test('a large Wayland answer is written with INCR chunks', async () => {
  const payload = new Uint8Array(70000).fill(65)
  const { state, selections, host, bridge } = setup([payload])
  const client = add_client(state, 6)
  const requestor = add_window(state, 0x5100, 6)
  host.answer('data_read', () => 42)
  offer_and_select(bridge)
  selections.installed.get(state.atoms.intern('CLIPBOARD'))(state, request_bytes(state, {
    requestor: requestor.id, property: 'WL_PROP', target: 'UTF8_STRING',
  }))
  await settle()
  await bridge.sync()
  await bridge.sync()
  const property = state.atoms.intern('WL_PROP')
  const marker = get_property(requestor, property)
  assert.equal(marker.type, state.atoms.intern('INCR'), 'the first value is the INCR marker')
  assert.equal(marker.format, 32)

  delete_property(requestor, property)
  await bridge.sync()
  assert.equal(get_property(requestor, property).data.length, 65536, 'first chunk')
  delete_property(requestor, property)
  await bridge.sync()
  assert.equal(get_property(requestor, property).data.length, 70000 - 65536, 'tail chunk')
  delete_property(requestor, property)
  await bridge.sync()
  assert.equal(get_property(requestor, property).data.length, 0, 'zero-length terminator')
  assert.equal(client.out.length, 1, 'one SelectionNotify for the whole transfer')
})

await test('DATA_OFFER events append mimes and DATA_OFFER_DONE completes the list', () => {
  const { state, bridge } = setup()
  bridge.handle({ type: EVENT_TYPES.DATA_OFFER, a: 11, b: 1, text: `${TEXT_UTF8}\n` })
  bridge.handle({ type: EVENT_TYPES.DATA_OFFER, a: 11, b: 1, text: `image/png\n${TEXT_UTF8}\ntext/html` })
  const collecting = bridge.offers.get(11)
  assert.deepEqual(collecting.mimes, [TEXT_UTF8, 'image/png', 'text/html'], 'later offers append instead of overwriting')
  assert.equal(collecting.done, false, 'the offer stays open until DONE')
  bridge.handle({ type: EVENT_TYPES.DATA_OFFER_DONE, a: 11 })
  assert.equal(bridge.offers.get(11).done, true)
  bridge.handle({ type: EVENT_TYPES.SELECTION, a: 11 })
  assert.deepEqual(bridge.state_of().waylandSelection.mimes, [TEXT_UTF8, 'image/png', 'text/html'])
  const clipboard = state.atoms.intern('CLIPBOARD')
  assert.ok(bridge.state_of().waylandSelection.mimes.includes('text/html'))
  assert.ok(clipboard > 0)
})

await test('DATA_CANCELLED clears the offer and selection or the X data source', async () => {
  const { state, selections, host, bridge } = setup()
  offer_and_select(bridge, { offer: 7 })
  bridge.handle({ type: EVENT_TYPES.DATA_CANCELLED, a: 7 })
  assert.equal(bridge.offers.has(7), false, 'the cancelled offer is forgotten')
  assert.equal(bridge.state_of().waylandSelection, null, 'the selection is gone')
  assert.equal(selections.local.has(state.atoms.intern('CLIPBOARD')), false)

  const owner = add_client(state, OWNER_CLIENT)
  add_window(state, OWNER_WINDOW, OWNER_CLIENT)
  host.answer('data_source', () => 9)
  selections.owners.set(state.atoms.intern('CLIPBOARD'), { owner: OWNER_WINDOW, time: 1 })
  await bridge.sync()
  await finish_targets(state, selections, bridge, owner, ['UTF8_STRING', 'STRING'])
  assert.equal(bridge.state_of().xSource.source, 9)
  host.calls.length = 0
  bridge.handle({ type: EVENT_TYPES.DATA_CANCELLED, a: 9 })
  assert.equal(bridge.state_of().xSource, null, 'the host already dropped the source')
  await bridge.sync()
  assert.equal(host.calls.some(([name]) => name === 'data_source_destroy'), false)
})

await test('one tick pumps a bounded number of chunks, then finishes on the next', async () => {
  const chunks = ['ab', 'cd', 'ef', 'gh', 'ij'].map((text) => encoder.encode(text))
  const { state, selections, host, bridge } = setup(chunks)
  const client = add_client(state, 6)
  const requestor = add_window(state, 0x5100, 6)
  host.answer('data_read', () => 42)
  offer_and_select(bridge)
  selections.installed.get(state.atoms.intern('CLIPBOARD'))(state, request_bytes(state, {
    requestor: requestor.id, property: 'WL_PROP', target: 'UTF8_STRING',
  }))
  await settle()
  await bridge.sync()
  assert.equal(get_property(requestor, state.atoms.intern('WL_PROP')), null, 'the first tick is bounded')
  assert.equal(client.out.length, 0)
  await bridge.sync()
  const property = get_property(requestor, state.atoms.intern('WL_PROP'))
  assert.equal(decoder.decode(property.data), 'abcdefghij', 'the remaining chunks arrive next tick')
  assert.equal(client.out.length, 1, 'one SelectionNotify for the whole transfer')
})

await test('an INCR reply from the X owner is reassembled before supply', async () => {
  const { state, selections, host, io, bridge } = setup()
  const owner = add_client(state, OWNER_CLIENT)
  add_window(state, OWNER_WINDOW, OWNER_CLIENT)
  host.answer('data_source', () => 9)
  selections.owners.set(state.atoms.intern('CLIPBOARD'), { owner: OWNER_WINDOW, time: 1 })
  await bridge.sync()
  await finish_targets(state, selections, bridge, owner, ['UTF8_STRING'])
  bridge.handle({ type: EVENT_TYPES.DATA_SEND, a: 9, b: 88, text: TEXT_UTF8 })
  const request = owner.out.at(-1)
  const view = new DataView(request.buffer, request.byteOffset, request.byteLength)
  const property = view.getUint32(24, true)
  const requestor = selections.requestor_window(state)

  const marker = new Uint8Array(4)
  new DataView(marker.buffer).setUint32(0, 9, true)
  change_property(state, requestor, property, state.atoms.intern('INCR'), 32, marker, 0)
  await bridge.sync()
  change_property(state, requestor, property, state.atoms.intern('UTF8_STRING'), 8, encoder.encode('part1'), 0)
  await bridge.sync()
  change_property(state, requestor, property, state.atoms.intern('UTF8_STRING'), 8, encoder.encode('part2'), 0)
  await bridge.sync()
  change_property(state, requestor, property, state.atoms.intern('UTF8_STRING'), 8, new Uint8Array(0), 0)
  host.answer('data_supply', (token, pointer, length) => {
    host.supplies.push([token, decoder.decode(io.memory.get(pointer).slice(0, length))])
    return 0
  })
  await bridge.sync()
  assert.deepEqual(host.supplies, [[88, 'part1part2']])
})
