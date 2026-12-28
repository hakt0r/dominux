import { assert, test } from 'test:runner'
import { concat, parse_event, u32, u32_at } from 'rt:x11/wire.js'
import { create_x_clipboard } from '../src/mesh/clipboard-x.js'
import {
  CHANGE_PROPERTY,
  change_property_fields,
  CONVERT_SELECTION,
  decoder,
  DELETE_PROPERTY,
  encoder,
  fake_connection,
  GET_PROPERTY,
  property_reply,
  REQUESTOR,
  SELECT_INPUT,
  SELECTION_OWNER,
  selection_request,
  SEND_EVENT,
  u32_values,
  WINDOW,
} from './mesh-clipboard-x-helpers.js'
await test('incoming requests read direct and INCR data, cap bytes and delete properties', async () => {
  const connection = fake_connection()
  const clipboard = create_x_clipboard({ connection, window: WINDOW, max_bytes: 8, chunk_bytes: 3 })
  await clipboard.init()
  const events = []
  const errors = []
  clipboard.on('data', (value) => events.push(value))
  clipboard.on('error', (value) => errors.push(value))

  const requested = await clipboard.request({ selection: 'CLIPBOARD', target: 'UTF8_STRING' })
  assert.equal(requested.ok, true)
  const convert = connection.packets(CONVERT_SELECTION).at(-1)
  assert.equal(u32_at(convert, 4), WINDOW)
  assert.equal(u32_at(convert, 8), connection.atom_id('CLIPBOARD'))
  assert.equal(u32_at(convert, 12), connection.atom_id('UTF8_STRING'))
  assert.equal(u32_at(convert, 16), requested.property)

  const property = requested.property
  connection.property_reply = () =>
    property_reply({
      type: connection.atom_id('UTF8_STRING'),
      format: 8,
      data: encoder.encode('hi'),
    })
  const select_notify = {
    type: 31,
    time: 0,
    requestor: WINDOW,
    selection: connection.atom_id('CLIPBOARD'),
    target: connection.atom_id('UTF8_STRING'),
    property,
  }
  const direct = await clipboard.handle_event(select_notify)
  assert.equal(direct.ok, true)
  assert.equal(direct.text, 'hi')
  assert.equal(direct.bytes, 2)
  assert.equal(direct.incremental, false)
  assert.equal(events.at(-1).text, 'hi')
  assert.equal(connection.packets(DELETE_PROPERTY).length, 1)
  assert.equal(u32_at(connection.packets(DELETE_PROPERTY)[0], 4), WINDOW)
  assert.equal(u32_at(connection.packets(DELETE_PROPERTY)[0], 8), property)

  connection.property_reply = () =>
    property_reply({
      type: connection.atom_id('UTF8_STRING'),
      format: 8,
      data: encoder.encode('123456789'),
    })
  const too_big = await clipboard.handle_event(select_notify)
  assert.equal(too_big.ok, false)
  assert.ok(too_big.errors[0].includes('exceeds 8 bytes'))
  assert.equal(errors.length, 1)

  connection.property_reply = () =>
    property_reply({
      type: connection.atom_id('INCR'),
      format: 32,
      data: u32(3),
    })
  const started = await clipboard.handle_event(select_notify)
  assert.equal(started.ok, true)
  assert.equal(started.kind, 'incr-start')
  assert.deepEqual(clipboard.pending(), { outgoing: 0, incoming: 1 })
  const chunk_event = (bytes) => {
    connection.property_reply = () =>
      property_reply({
        type: connection.atom_id('UTF8_STRING'),
        format: 8,
        data: encoder.encode(bytes),
      })
    return clipboard.handle_event({ type: 28, window: WINDOW, atom: property, state: 0, deleted: false })
  }
  const first = await chunk_event('abc')
  assert.equal(first.ok, true)
  assert.equal(first.kind, 'incr-chunk')
  assert.equal(first.received, 3)
  const second = await chunk_event('de')
  assert.equal(second.received, 5)
  const finished = await chunk_event('')
  assert.equal(finished.ok, true)
  assert.equal(finished.text, 'abcde')
  assert.equal(finished.bytes, 5)
  assert.equal(finished.incremental, true)
  assert.deepEqual(clipboard.pending(), { outgoing: 0, incoming: 0 })
  assert.equal(events.at(-1).text, 'abcde')

  const capped = create_x_clipboard({ connection, window: WINDOW, max_bytes: 4, chunk_bytes: 3 })
  await capped.init()
  connection.property_reply = () => property_reply({ type: connection.atom_id('INCR'), format: 32, data: u32(3) })
  const cap_request = await capped.request({ selection: 'CLIPBOARD', target: 'UTF8_STRING' })
  await capped.handle_event({
    type: 31,
    time: 0,
    requestor: WINDOW,
    selection: connection.atom_id('CLIPBOARD'),
    target: connection.atom_id('UTF8_STRING'),
    property: cap_request.property,
  })
  connection.property_reply = () =>
    property_reply({
      type: connection.atom_id('UTF8_STRING'),
      format: 8,
      data: encoder.encode('abc'),
    })
  assert.equal(
    (await capped.handle_event({
      type: 28,
      window: WINDOW,
      atom: cap_request.property,
      state: 0,
      deleted: false,
    })).ok,
    true,
  )
  connection.property_reply = () =>
    property_reply({
      type: connection.atom_id('UTF8_STRING'),
      format: 8,
      data: encoder.encode('de'),
    })
  const overflow = await capped.handle_event({
    type: 28,
    window: WINDOW,
    atom: cap_request.property,
    state: 0,
    deleted: false,
  })
  assert.equal(overflow.ok, false)
  assert.ok(overflow.errors[0].includes('exceeds 4 bytes'))
  assert.deepEqual(capped.pending(), { outgoing: 0, incoming: 0 })
})
await test('clipboard relay honours opt-in, validation, selection clear and transport errors', async () => {
  const connection = fake_connection()
  const disabled = create_x_clipboard({ connection, window: WINDOW, allow: false })
  assert.equal((await disabled.publish({ text: 'hello' })).ok, false)
  assert.ok((await disabled.publish({ text: 'hello' })).errors[0].includes('disabled'))
  assert.equal((await disabled.request({ selection: 'CLIPBOARD' })).ok, false)
  assert.ok(disabled.set_enabled(true).ok)
  assert.equal((await disabled.publish({ text: 'hello' })).ok, true)

  const clipboard = create_x_clipboard({ connection, window: WINDOW, max_bytes: 8 })
  await clipboard.init()
  assert.equal((await clipboard.publish({ selection: 'CLIP', text: 'x' })).ok, false)
  assert.equal((await clipboard.publish({ mime: 'text/html', text: 'x' })).ok, false)
  assert.equal((await clipboard.publish({ text: 5 })).ok, false)
  assert.equal((await clipboard.publish({ text: '123456789' })).ok, false)
  assert.equal((await clipboard.request({ target: 'image/png' })).ok, false)
  assert.equal((await clipboard.request({ selection: 'CLIP' })).ok, false)

  const clear = await clipboard.handle_event({ type: 29, selection: connection.atom_id('CLIPBOARD') })
  assert.equal(clear.kind, 'clear')
  const refused = await clipboard.handle_event(selection_request(connection, {
    selection: 'CLIPBOARD',
    target: 'UTF8_STRING',
    property: 0x900020,
  }))
  assert.equal(refused.ok, false)
  assert.equal(connection.notifications().at(-1).property, 0)

  connection.fail_send = new Error('owner failed')
  const publish_failed = await clipboard.publish({ text: 'abc' })
  assert.equal(publish_failed.ok, false)
  assert.ok(publish_failed.errors[0].includes('owner failed'))
  connection.fail_send = null
  connection.fail_roundtrip = new Error('read failed')
  connection.property_reply = () =>
    property_reply({
      type: connection.atom_id('UTF8_STRING'),
      format: 8,
      data: encoder.encode('hi'),
    })
  const read_failed = await clipboard.handle_event({
    type: 31,
    time: 0,
    requestor: WINDOW,
    selection: connection.atom_id('CLIPBOARD'),
    target: connection.atom_id('UTF8_STRING'),
    property: connection.atom_id('DOMINUX_MESH_SELECTION'),
  })
  assert.equal(read_failed.ok, false)
  assert.ok(read_failed.errors[0].includes('read failed'))
  connection.fail_roundtrip = null

  assert.ok(create_x_clipboard({}) instanceof Error)
  assert.ok(create_x_clipboard({ connection, window: 0 }) instanceof Error)
})
