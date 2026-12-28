// wayland-data — mime mapping and the clipboard ownership state machine.

import { assert, test } from 'test:runner'
import { change_property, get_property } from 'rt:x11/server/properties.js'
import { mime_list, TEXT_PLAIN, TEXT_UTF8, wayland_mime_for, x_target_for } from '../src/wayland/data.js'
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
  selections.installed.get(state.atoms.intern('CLIPBOARD'))(
    state,
    request_bytes(state, {
      requestor: requestor.id,
      property: 'WL_PROP',
      target: 'TARGETS',
    }),
  )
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
