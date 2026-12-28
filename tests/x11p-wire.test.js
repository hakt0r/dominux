// x11p-wire — the client wire helpers mesh relies on: ConfigureWindow packing,
// Damage/GetImage/XI2/XTEST requests and the event/reply decoders.

import { assert, test } from 'test:runner'
import {
  change_property_bytes,
  change_property_string,
  change_property_u32,
  client_message,
  configure_window,
  damage_create,
  damage_destroy,
  damage_query_version,
  damage_query_version_reply,
  damage_select,
  damage_subtract,
  EVENT_MASK,
  get_image,
  get_property,
  i16,
  IMAGE_FORMAT,
  parse_event,
  parse_get_image,
  parse_property,
  parse_query_tree,
  parse_xi_devices,
  parse_xi_query_pointer,
  property_data,
  property_text,
  property_u32_values,
  query_tree,
  send_event,
  u16,
  u16_at,
  u32,
  u32_at,
  xi_add_master,
  xi_allow_events,
  xi_change_hierarchy,
  xi_grab_pointer,
  xi_query_device,
  xi_query_version,
  xi_set_focus,
  xi_ungrab_device,
  xi_warp_pointer,
  XTEST_FAKE_INPUT,
  xtest_fake_input,
  xtest_query_version,
} from 'rt:x11/wire.js'

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
const bytes_of = (array) => Uint8Array.from(array)

await test('ConfigureWindow packs every value as a 32-bit slot', async () => {
  const packet = configure_window(0x42, { x: -4, y: 6, width: 100, height: 24, border_width: 2 })
  assert.equal(packet[0], 12)
  assert.equal(u32_at(packet, 4), 0x42)
  assert.equal(u16_at(packet, 8), 1 | 2 | 4 | 8 | 16)
  assert.equal(view(packet).getInt32(12, true), -4)
  assert.equal(view(packet).getInt32(16, true), 6)
  assert.equal(u32_at(packet, 20), 100)
  assert.equal(u32_at(packet, 24), 24)
  assert.equal(u32_at(packet, 28), 2)
  assert.equal(packet.length, 32)
  const narrow = configure_window(0x42, { width: 32 })
  assert.equal(u16_at(narrow, 8), 4)
  assert.equal(u32_at(narrow, 12), 32)
  assert.equal(narrow.length, 16)
})

await test('Damage and GetImage requests carry the exact wire fields', () => {
  const created = damage_create(130, { damage: 0x41, drawable: 0x42, level: 1 })
  assert.equal(created[0], 130)
  assert.equal(created[1], 1)
  assert.equal(u32_at(created, 4), 0x41)
  assert.equal(u32_at(created, 8), 0x42)
  assert.equal(created[12], 1)
  assert.equal(u16_at(created, 2), 4)
  assert.deepEqual([...damage_select(130, { damage: 0x41, drawable: 0x42, level: 1 })], [...created])
  const destroyed = damage_destroy(130, 0x41)
  assert.equal(destroyed[0], 130)
  assert.equal(destroyed[1], 2)
  assert.equal(u32_at(destroyed, 4), 0x41)
  const subtracted = damage_subtract(130, { damage: 0x41, repair: 0x43, parts: 0x44 })
  assert.equal(subtracted[1], 3)
  assert.equal(u32_at(subtracted, 4), 0x41)
  assert.equal(u32_at(subtracted, 8), 0x43)
  assert.equal(u32_at(subtracted, 12), 0x44)
  const version = damage_query_version(130, 1, 1)
  assert.equal(version[1], 0)
  assert.equal(u32_at(version, 4), 1)
  const reply = new Uint8Array(32)
  reply[0] = 1
  reply.set(u32(1), 8)
  reply.set(u32(1), 12)
  assert.deepEqual(damage_query_version_reply(reply), { major: 1, minor: 1 })

  const image = get_image({ drawable: 0x42, x: -2, y: 3, width: 8, height: 4, plane_mask: 0xffffffff })
  assert.equal(image[0], 73)
  assert.equal(image[1], IMAGE_FORMAT.ZPixmap)
  assert.equal(u32_at(image, 4), 0x42)
  assert.equal(view(image).getInt16(8, true), -2)
  assert.equal(view(image).getInt16(10, true), 3)
  assert.equal(u16_at(image, 12), 8)
  assert.equal(u16_at(image, 14), 4)
  assert.equal(u32_at(image, 16), 0xffffffff)
  const header = new Uint8Array(32 + 8)
  header[0] = 1
  header[1] = 24
  header.set(u32(0x21), 8)
  header.set([1, 2, 3, 4, 5, 6, 7, 8], 32)
  const parsed = parse_get_image(header)
  assert.equal(parsed.depth, 24)
  assert.equal(parsed.visual, 0x21)
  assert.deepEqual([...parsed.data], [1, 2, 3, 4, 5, 6, 7, 8])
})

await test('QueryTree, properties and SendEvent encode and decode their fields', () => {
  const tree_request = query_tree(0x7b)
  assert.equal(tree_request[0], 15)
  assert.equal(u32_at(tree_request, 4), 0x7b)
  const tree_reply = new Uint8Array(32 + 8)
  tree_reply[0] = 1
  tree_reply.set(u32(0x7b), 8)
  tree_reply.set(u32(0), 12)
  tree_reply.set(u16(2), 16)
  tree_reply.set(u32(0x400001), 32)
  tree_reply.set(u32(0x400002), 36)
  assert.deepEqual(parse_query_tree(tree_reply), {
    root: 0x7b,
    parent: 0,
    children: [0x400001, 0x400002],
  })

  const request = get_property({ window: 0x42, property: 0x10, type: 0, offset: 2, length: 4, delete: true })
  assert.equal(request[0], 20)
  assert.equal(request[1], 1, 'delete flag')
  assert.equal(u32_at(request, 4), 0x42)
  assert.equal(u32_at(request, 8), 0x10)
  assert.equal(u32_at(request, 12), 0)
  assert.equal(u32_at(request, 16), 2)
  assert.equal(u32_at(request, 20), 4)

  const string = change_property_string(0x42, 0x10, 0x11, 'bar')
  assert.equal(string[16], 8)
  assert.equal(u32_at(string, 20), 3)
  assert.equal(new TextDecoder().decode(string.subarray(24, 27)), 'bar')
  assert.equal(string.length, 28)
  const u32_property = change_property_u32(0x42, 0x10, 0x11, [0, 5, 9])
  assert.equal(u32_property[16], 32)
  assert.equal(u32_at(u32_property, 20), 3)
  assert.equal(u32_at(u32_property, 32), 9)
  const bytes = change_property_bytes({
    window: 0x42,
    property: 0x10,
    type: 0x11,
    format: 8,
    data: bytes_of([1, 2, 3, 4, 5]),
  })
  assert.equal(u32_at(bytes, 20), 5)
  assert.equal(bytes.length, 4 + 20 + 8)

  const reply = new Uint8Array(32 + 8)
  reply[0] = 1
  reply[1] = 32
  reply.set(u32(0x10), 8)
  reply.set(u32(4), 12)
  reply.set(u32(2), 16)
  reply.set(u32(7), 32)
  reply.set(u32(9), 36)
  const property = parse_property(reply)
  assert.equal(property.format, 32)
  assert.equal(property.type, 0x10)
  assert.equal(property.bytes_after, 4)
  assert.deepEqual(property.values, [7, 9])
  assert.deepEqual([...property_data(reply)], [...u32(7), ...u32(9)])
  assert.deepEqual(property_u32_values(reply), [7, 9])
  const text_reply = new Uint8Array(32 + 4)
  text_reply[0] = 1
  text_reply[1] = 8
  text_reply.set(u32(0x11), 8)
  text_reply.set(u32(3), 16)
  text_reply.set([0x61, 0x62, 0], 32)
  assert.equal(property_text(text_reply), 'ab')

  const message = client_message({ window: 0x7b, type: 0x123, data: [1, 2, 3, 4, 5] })
  const sent = send_event({ destination: 0x7b, event_mask: EVENT_MASK.STRUCTURE_NOTIFY, event: message })
  assert.equal(sent[0], 25)
  assert.equal(sent.length, 44)
  assert.equal(u32_at(sent, 4), 0x7b)
  assert.equal(u32_at(sent, 8), EVENT_MASK.STRUCTURE_NOTIFY)
  assert.equal(sent[12], 33)
})

await test('Damage, Configure, Map, Unmap and Property events decode as needed', () => {
  const damage = new Uint8Array(32)
  damage[0] = 80
  damage[1] = 2
  damage.set(u32(0x400001), 4)
  damage.set(u32(0x4d0001), 8)
  damage.set(u32(1234), 12)
  damage.set(i16(4), 16)
  damage.set(i16(5), 18)
  damage.set(u16(6), 20)
  damage.set(u16(7), 22)
  damage.set(i16(1), 24)
  damage.set(i16(2), 26)
  damage.set(u16(30), 28)
  damage.set(u16(40), 30)
  const parsed_damage = parse_event(damage, { damage_first_event: 80 })
  assert.equal(parsed_damage.kind, 'damage')
  assert.equal(parsed_damage.damage, 0x4d0001)
  assert.equal(parsed_damage.drawable, 0x400001)
  assert.deepEqual(parsed_damage.rect, { x: 4, y: 5, w: 6, h: 7 })
  assert.deepEqual(parsed_damage.geometry, { x: 1, y: 2, width: 30, height: 40 })

  const configure = new Uint8Array(32)
  configure[0] = 22
  configure.set(u32(0x7b), 4)
  configure.set(u32(0x400001), 8)
  configure.set(i16(-2), 16)
  configure.set(i16(3), 18)
  configure.set(u16(100), 20)
  configure.set(u16(80), 22)
  configure.set(u16(1), 24)
  configure[26] = 1
  const parsed_configure = parse_event(configure)
  assert.equal(parsed_configure.window, 0x400001)
  assert.equal(parsed_configure.x, -2)
  assert.equal(parsed_configure.y, 3)
  assert.equal(parsed_configure.width, 100)
  assert.equal(parsed_configure.height, 80)
  assert.equal(parsed_configure.border_width, 1)
  assert.equal(parsed_configure.override_redirect, true)

  const map = new Uint8Array(32)
  map[0] = 19
  map.set(u32(0x7b), 4)
  map.set(u32(0x400001), 8)
  map[12] = 1
  assert.equal(parse_event(map).override_redirect, true)

  const unmap = new Uint8Array(32)
  unmap[0] = 18
  unmap.set(u32(0x7b), 4)
  unmap.set(u32(0x400001), 8)
  unmap[12] = 1
  const parsed_unmap = parse_event(unmap)
  assert.equal(parsed_unmap.window, 0x400001)
  assert.equal(parsed_unmap.from_configure, 1)

  const property = new Uint8Array(32)
  property[0] = 28
  property.set(u32(0x400001), 4)
  property.set(u32(0x99), 8)
  property.set(u32(456), 12)
  property[16] = 1
  const parsed_property = parse_event(property)
  assert.equal(parsed_property.window, 0x400001)
  assert.equal(parsed_property.atom, 0x99)
  assert.equal(parsed_property.time, 456)
  assert.equal(parsed_property.deleted, true)
})

await test('XTest and XI2 injection helpers encode request bodies', () => {
  const fake = xtest_fake_input(2, {
    type: XTEST_FAKE_INPUT.ButtonPress,
    detail: 1,
    time: 5,
    root: 0x7b,
    x: 10,
    y: -4,
    deviceid: 9,
  })
  assert.equal(fake[0], 2)
  assert.equal(fake[1], 2, 'FakeInput')
  assert.equal(fake[4], XTEST_FAKE_INPUT.ButtonPress)
  assert.equal(fake[5], 1)
  assert.equal(u32_at(fake, 8), 5)
  assert.equal(u32_at(fake, 12), 0x7b)
  assert.equal(view(fake).getInt16(24, true), 10)
  assert.equal(view(fake).getInt16(26, true), -4)
  assert.equal(fake[35], 9, 'deviceid')
  const version = xtest_query_version(2, 2, 2)
  assert.equal(version[1], 0)
  assert.equal(version[4], 2)
  assert.equal(u16_at(version, 6), 2)

  const warp = xi_warp_pointer(2, { dst: 0x42, dst_x: 1.5, dst_y: -2, deviceid: 10 })
  assert.equal(warp[0], 2)
  assert.equal(warp[1], 41)
  assert.equal(u32_at(warp, 8), 0x42)
  assert.equal(view(warp).getInt32(24, true), 98304)
  assert.equal(view(warp).getInt32(28, true), -131072)
  assert.equal(u16_at(warp, 32), 10)

  const focus = xi_set_focus(2, { window: 0x42, deviceid: 11 })
  assert.equal(focus[1], 49)
  assert.equal(u32_at(focus, 4), 0x42)
  assert.equal(u16_at(focus, 12), 11)

  const grab = xi_grab_pointer(2, { window: 0x42, deviceid: 10, mask: [1, 2] })
  assert.equal(grab[1], 51)
  assert.equal(u32_at(grab, 4), 0x42)
  assert.equal(u16_at(grab, 16), 10)
  assert.equal(u16_at(grab, 22), 2)
  assert.equal(u32_at(grab, 24), 1)
  assert.equal(u32_at(grab, 28), 2)
  assert.equal(xi_ungrab_device(2, { deviceid: 10 })[1], 52)
  assert.equal(xi_allow_events(2, { deviceid: 10, mode: 1 })[1], 53)

  const add = xi_add_master('mesh master')
  assert.equal(u16_at(add, 0), 1)
  assert.equal(u16_at(add, 2), (8 + 11 + 1) / 4)
  assert.equal(u16_at(add, 4), 11)
  const hierarchy = xi_change_hierarchy(2, [add])
  assert.equal(hierarchy[1], 43)
  assert.equal(u16_at(hierarchy, 4), 1)
  assert.equal(xi_query_version(2, 2, 4)[1], 47)
  assert.equal(xi_query_device(2, 0)[1], 48)
})

await test('XI2 queries parse devices and signed pointer coordinates', () => {
  const pointer = new Uint8Array(60)
  pointer[0] = 1
  pointer.set(u32(0x7b), 8)
  pointer.set(u32(0), 12)
  pointer.set(u32(1.5 * 65536), 16)
  pointer.set(u32(-2 * 65536), 20)
  pointer.set(u32(0.25 * 65536), 24)
  pointer.set(u32(-0.5 * 65536), 28)
  pointer[32] = 1
  pointer.set(u32(0b101), 56)
  const parsed_pointer = parse_xi_query_pointer(pointer)
  assert.equal(parsed_pointer.root, 0x7b)
  assert.equal(parsed_pointer.root_x, 1.5)
  assert.equal(parsed_pointer.root_y, -2)
  assert.equal(parsed_pointer.win_x, 0.25)
  assert.equal(parsed_pointer.win_y, -0.5)
  assert.equal(parsed_pointer.same_screen, true)
  assert.equal(parsed_pointer.buttons, 0b101)

  const reply = new Uint8Array(32)
  reply[0] = 1
  reply.set(u16(1), 8)
  assert.deepEqual(parse_xi_devices(reply), { count: 1, devices: [] })
})
