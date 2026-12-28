// mesh-clipboard-x — X selection relay: direct text, INCR chunks in both
// directions, size caps, opt-in and error paths.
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
await test('publish claims the selection and answers TARGETS and direct text requests', async () => {
  const connection = fake_connection()
  const clipboard = create_x_clipboard({ connection, window: WINDOW, max_bytes: 32, chunk_bytes: 16 })
  assert.ok(!(clipboard instanceof Error))
  const events = []
  clipboard.on('local', (value) => events.push(['local', value]))
  assert.ok((await clipboard.init()).ok)
  const selected = connection.packets(SELECT_INPUT)
  assert.equal(selected.length, 1)
  assert.equal(u32_at(selected[0], 4), WINDOW)
  assert.equal(u32_at(selected[0], 12), 1 << 22, 'PropertyChange is selected')

  const published = await clipboard.set_local_text({ selection: 'CLIPBOARD', mime: 'UTF8_STRING', text: 'hello' })
  assert.equal(published.ok, true)
  assert.equal(published.bytes, 5)
  assert.equal(published.chunked, false)
  assert.equal(clipboard.local('CLIPBOARD').text, 'hello')
  assert.equal(events.length, 1)
  const owner = connection.packets(SELECTION_OWNER)[0]
  assert.equal(u32_at(owner, 4), WINDOW)
  assert.equal(u32_at(owner, 8), connection.atom_id('CLIPBOARD'))
  assert.equal(u32_at(owner, 12), 0)

  const targets_request = selection_request(connection, {
    selection: 'CLIPBOARD',
    target: 'TARGETS',
    property: 0x900001,
  })
  const targets = await clipboard.handle_event(targets_request)
  assert.equal(targets.ok, true)
  assert.equal(targets.kind, 'targets')
  const targets_property = change_property_fields(connection.packets(CHANGE_PROPERTY).at(-1))
  assert.equal(targets_property.window, REQUESTOR)
  assert.equal(targets_property.property, 0x900001)
  assert.equal(targets_property.type, connection.atom_id('ATOM'))
  assert.equal(targets_property.format, 32)
  const target_atoms = u32_values(targets_property.data)
  assert.equal(target_atoms.includes(connection.atom_id('UTF8_STRING')), true)
  assert.equal(target_atoms.includes(connection.atom_id('TARGETS')), true)
  const notify = connection.notifications().at(-1)
  assert.equal(notify.type, 31)
  assert.equal(notify.destination, REQUESTOR)
  assert.equal(notify.property, 0x900001)
  assert.equal(notify.target, connection.atom_id('TARGETS'))

  const direct_request = selection_request(connection, {
    selection: 'CLIPBOARD',
    target: 'UTF8_STRING',
    property: 0x900002,
  })
  const direct = await clipboard.handle_event(direct_request)
  assert.equal(direct.ok, true)
  assert.equal(direct.kind, 'data')
  assert.equal(direct.bytes, 5)
  const written = change_property_fields(connection.packets(CHANGE_PROPERTY).at(-1))
  assert.equal(written.window, REQUESTOR)
  assert.equal(written.property, 0x900002)
  assert.equal(written.type, connection.atom_id('UTF8_STRING'))
  assert.equal(written.format, 8)
  assert.equal(decoder.decode(written.data), 'hello')
  assert.equal(connection.notifications().at(-1).property, 0x900002)

  const unsupported = await clipboard.handle_event(selection_request(connection, {
    selection: 'CLIPBOARD',
    target: 'ATOM',
    property: 0x900003,
  }))
  assert.equal(unsupported.ok, false)
  assert.equal(connection.notifications().at(-1).property, 0)
})
await test('outgoing text larger than a chunk uses INCR and advances on property deletes', async () => {
  const connection = fake_connection()
  const clipboard = create_x_clipboard({ connection, window: WINDOW, max_bytes: 64, chunk_bytes: 4 })
  await clipboard.init()
  const published = await clipboard.publish({ selection: 'CLIPBOARD', mime: 'UTF8_STRING', text: 'abcdefgh' })
  assert.equal(published.ok, true)
  assert.equal(published.chunked, true)
  const property = 0x900010
  const started = await clipboard.handle_event(selection_request(connection, {
    requestor: REQUESTOR,
    selection: 'CLIPBOARD',
    target: 'UTF8_STRING',
    property,
  }))
  assert.equal(started.ok, true)
  assert.equal(started.kind, 'incr-start')
  assert.equal(started.chunks, 2)
  const marker = change_property_fields(connection.packets(CHANGE_PROPERTY).at(-1))
  assert.equal(marker.window, REQUESTOR)
  assert.equal(marker.property, property)
  assert.equal(marker.type, connection.atom_id('INCR'))
  assert.equal(marker.format, 32)
  assert.deepEqual(u32_values(marker.data), [4])
  assert.equal(connection.packets(SELECT_INPUT).some((packet) => u32_at(packet, 4) === REQUESTOR), true)
  assert.equal(connection.notifications().at(-1).property, property)
  assert.deepEqual(clipboard.pending(), { outgoing: 1, incoming: 0 })

  const deleted = () => ({ type: 28, window: REQUESTOR, atom: property, state: 1, deleted: true })
  const first = await clipboard.handle_event(deleted())
  assert.equal(first.ok, true)
  assert.equal(first.kind, 'incr-chunk')
  assert.equal(first.index, 0)
  assert.equal(decoder.decode(change_property_fields(connection.packets(CHANGE_PROPERTY).at(-1)).data), 'abcd')
  const second = await clipboard.handle_event(deleted())
  assert.equal(second.index, 1)
  assert.equal(decoder.decode(change_property_fields(connection.packets(CHANGE_PROPERTY).at(-1)).data), 'efgh')
  const end = await clipboard.handle_event(deleted())
  assert.equal(end.ok, true)
  assert.equal(end.kind, 'incr-end')
  const terminator = change_property_fields(connection.packets(CHANGE_PROPERTY).at(-1))
  assert.equal(terminator.count, 0)
  assert.equal(terminator.data.length, 0)
  assert.deepEqual(clipboard.pending(), { outgoing: 0, incoming: 0 })
  assert.equal(await clipboard.handle_event(deleted()), null)
})
