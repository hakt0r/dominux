// wayland-data — mime mapping and the clipboard ownership state machine.

import { assert, test } from 'test:runner'
import { change_property, delete_property, get_property } from 'rt:x11/server/properties.js'
import { TEXT_UTF8 } from '../src/wayland/data.js'
import { EVENT_TYPES } from '../src/wayland/events.js'
import {
  add_client,
  add_window,
  decoder,
  encoder,
  finish_targets,
  offer_and_select,
  OWNER_CLIENT,
  OWNER_WINDOW,
  request_bytes,
  settle,
  setup,
} from './wayland-data-helpers.js'

await test('the fake default for the read path is a failure notification', async () => {
  const { state, selections, host, bridge } = setup()
  const client = add_client(state, 6)
  const requestor = add_window(state, 0x5100, 6)
  host.answer('data_read', () => -1)
  offer_and_select(bridge)
  selections.installed.get(state.atoms.intern('CLIPBOARD'))(
    state,
    request_bytes(state, {
      requestor: requestor.id,
      property: 'WL_PROP',
      target: 'UTF8_STRING',
    }),
  )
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
  selections.installed.get(state.atoms.intern('CLIPBOARD'))(
    state,
    request_bytes(state, {
      requestor: requestor.id,
      property: 'WL_PROP',
      target: 'UTF8_STRING',
    }),
  )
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
  assert.deepEqual(
    collecting.mimes,
    [TEXT_UTF8, 'image/png', 'text/html'],
    'later offers append instead of overwriting',
  )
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
  selections.installed.get(state.atoms.intern('CLIPBOARD'))(
    state,
    request_bytes(state, {
      requestor: requestor.id,
      property: 'WL_PROP',
      target: 'UTF8_STRING',
    }),
  )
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
