// mesh-clipboard-x — X selection relay: direct text, INCR chunks in both
// directions, size caps, opt-in and error paths.

import { test, assert } from 'test:runner'
import { concat, parse_event, u32, u32_at } from 'rt:x11/wire.js'
import { create_x_clipboard } from '../src/mesh/clipboard-x.js'

const WINDOW = 0x500001
const REQUESTOR = 0x600001
const SELECTION_OWNER = 22
const CONVERT_SELECTION = 24
const CHANGE_PROPERTY = 18
const DELETE_PROPERTY = 19
const SEND_EVENT = 25
const SELECT_INPUT = 2
const GET_PROPERTY = 20

const decoder = new TextDecoder()
const encoder = new TextEncoder()
const u32_values = (bytes) => Array.from({ length: Math.floor(bytes.length / 4) }, (_, index) => u32_at(bytes, index * 4))

const property_reply = ({ type = 0, format = 0, data = new Uint8Array(0), count = null } = {}) => {
  const unit = format === 32 ? 4 : format === 16 ? 2 : 1
  const items = count ?? Math.floor(data.length / unit)
  const padded = data.length + ((4 - (data.length & 3)) & 3)
  const header = new Uint8Array(32)
  header[0] = 1
  header[1] = format
  header.set(u32(type), 8)
  header.set(u32(items), 16)
  const out = new Uint8Array(32 + padded)
  out.set(header, 0)
  out.set(data, 32)
  return out
}

const fake_connection = () => {
  const atoms = new Map()
  let next_atom = 0x100
  const sent = []
  const roundtrips = []
  const connection = {
    sent,
    roundtrips,
    property_reply: () => property_reply(),
    fail_send: null,
    fail_roundtrip: null,
    atom_of(name) {
      if (!atoms.has(name)) atoms.set(name, next_atom++)
      return atoms.get(name)
    },
    atom_id(name) {
      return atoms.get(name) ?? 0
    },
    async intern_atoms(names) {
      const out = {}
      for (const name of names) out[name] = connection.atom_of(name)
      return out
    },
    async send(packet) {
      if (connection.fail_send !== null) throw connection.fail_send
      sent.push(packet)
      return packet.length
    },
    async roundtrip(packet) {
      roundtrips.push(packet)
      if (connection.fail_roundtrip !== null) throw connection.fail_roundtrip
      if (packet[0] === GET_PROPERTY) return connection.property_reply(packet)
      const reply = new Uint8Array(32)
      reply[0] = 1
      return reply
    },
    packets(opcode) {
      return sent.filter((packet) => packet[0] === opcode)
    },
    notifications() {
      return sent.filter((packet) => packet[0] === SEND_EVENT).map((packet) => {
        const event = parse_event(packet.subarray(12, 44))
        return { destination: u32_at(packet, 4), ...event }
      })
    },
  }
  return connection
}

const change_property_fields = (packet) => {
  const format = packet[16]
  const count = u32_at(packet, 20)
  const unit = format === 32 ? 4 : format === 16 ? 2 : 1
  return {
    window: u32_at(packet, 4),
    property: u32_at(packet, 8),
    type: u32_at(packet, 12),
    format,
    count,
    data: packet.subarray(24, 24 + count * unit),
  }
}

const selection_request = (connection, { requestor = REQUESTOR, selection, target, property, time = 7 }) => ({
  type: 30,
  time,
  owner: WINDOW,
  requestor,
  selection: connection.atom_id(selection),
  target: connection.atom_id(target),
  property,
})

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
    selection: 'CLIPBOARD', target: 'TARGETS', property: 0x900001,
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
    selection: 'CLIPBOARD', target: 'UTF8_STRING', property: 0x900002,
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
    selection: 'CLIPBOARD', target: 'ATOM', property: 0x900003,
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
    requestor: REQUESTOR, selection: 'CLIPBOARD', target: 'UTF8_STRING', property,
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
  connection.property_reply = () => property_reply({
    type: connection.atom_id('UTF8_STRING'), format: 8, data: encoder.encode('hi'),
  })
  const select_notify = {
    type: 31, time: 0, requestor: WINDOW,
    selection: connection.atom_id('CLIPBOARD'), target: connection.atom_id('UTF8_STRING'), property,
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

  connection.property_reply = () => property_reply({
    type: connection.atom_id('UTF8_STRING'), format: 8, data: encoder.encode('123456789'),
  })
  const too_big = await clipboard.handle_event(select_notify)
  assert.equal(too_big.ok, false)
  assert.ok(too_big.errors[0].includes('exceeds 8 bytes'))
  assert.equal(errors.length, 1)

  connection.property_reply = () => property_reply({
    type: connection.atom_id('INCR'), format: 32, data: u32(3),
  })
  const started = await clipboard.handle_event(select_notify)
  assert.equal(started.ok, true)
  assert.equal(started.kind, 'incr-start')
  assert.deepEqual(clipboard.pending(), { outgoing: 0, incoming: 1 })
  const chunk_event = (bytes) => {
    connection.property_reply = () => property_reply({
      type: connection.atom_id('UTF8_STRING'), format: 8, data: encoder.encode(bytes),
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
    type: 31, time: 0, requestor: WINDOW,
    selection: connection.atom_id('CLIPBOARD'), target: connection.atom_id('UTF8_STRING'),
    property: cap_request.property,
  })
  connection.property_reply = () => property_reply({
    type: connection.atom_id('UTF8_STRING'), format: 8, data: encoder.encode('abc'),
  })
  assert.equal((await capped.handle_event({
    type: 28, window: WINDOW, atom: cap_request.property, state: 0, deleted: false,
  })).ok, true)
  connection.property_reply = () => property_reply({
    type: connection.atom_id('UTF8_STRING'), format: 8, data: encoder.encode('de'),
  })
  const overflow = await capped.handle_event({
    type: 28, window: WINDOW, atom: cap_request.property, state: 0, deleted: false,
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
    selection: 'CLIPBOARD', target: 'UTF8_STRING', property: 0x900020,
  }))
  assert.equal(refused.ok, false)
  assert.equal(connection.notifications().at(-1).property, 0)

  connection.fail_send = new Error('owner failed')
  const publish_failed = await clipboard.publish({ text: 'abc' })
  assert.equal(publish_failed.ok, false)
  assert.ok(publish_failed.errors[0].includes('owner failed'))
  connection.fail_send = null
  connection.fail_roundtrip = new Error('read failed')
  connection.property_reply = () => property_reply({
    type: connection.atom_id('UTF8_STRING'), format: 8, data: encoder.encode('hi'),
  })
  const read_failed = await clipboard.handle_event({
    type: 31, time: 0, requestor: WINDOW,
    selection: connection.atom_id('CLIPBOARD'), target: connection.atom_id('UTF8_STRING'),
    property: connection.atom_id('DOMINUX_MESH_SELECTION'),
  })
  assert.equal(read_failed.ok, false)
  assert.ok(read_failed.errors[0].includes('read failed'))
  connection.fail_roundtrip = null

  assert.ok(create_x_clipboard({}) instanceof Error)
  assert.ok(create_x_clipboard({ connection, window: 0 }) instanceof Error)
})
