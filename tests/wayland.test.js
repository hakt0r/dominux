// wayland — the pure half of waylandX: the dxwl_event wire record, socket
// naming, and the guarantee that a missing library degrades to null.

import { test, assert } from 'test:runner'
import { DXWL_TEXT, EVENT_BYTES, EVENT_OFFSETS, EVENT_TYPES, is_known_event, parse_event } from '../src/wayland/events.js'
import { open_wayland, wayland_socket_name } from '../src/wayland/index.js'
import { build_env, wayland_display } from '../tools/session/env.js'

const event_bytes = ({
  type = 0,
  a = 0,
  b = 0,
  c = 0,
  d = 0,
  width = 0,
  height = 0,
  stride = 0,
  format = 0,
  fd = -1,
  text = '',
} = {}) => {
  const bytes = new Uint8Array(EVENT_BYTES)
  const view = new DataView(bytes.buffer)
  const signed = (offset, value) => view.setInt32(offset, value, true)
  const unsigned = (offset, value) => view.setUint32(offset, value, true)
  signed(EVENT_OFFSETS.type, type)
  signed(EVENT_OFFSETS.a, a)
  signed(EVENT_OFFSETS.b, b)
  signed(EVENT_OFFSETS.c, c)
  signed(EVENT_OFFSETS.d, d)
  unsigned(EVENT_OFFSETS.width, width)
  unsigned(EVENT_OFFSETS.height, height)
  unsigned(EVENT_OFFSETS.stride, stride)
  unsigned(EVENT_OFFSETS.format, format)
  signed(EVENT_OFFSETS.fd, fd)
  bytes.set(new TextEncoder().encode(text).subarray(0, DXWL_TEXT), EVENT_OFFSETS.text)
  return bytes
}

await test('a dxwl_event decodes every field from its fixed layout', () => {
  const event = parse_event(event_bytes({
    type: EVENT_TYPES.TITLE,
    a: 12,
    b: -3,
    c: 4,
    d: 5,
    width: 640,
    height: 480,
    stride: 2560,
    format: 1,
    fd: 9,
    text: 'foot',
  }))
  assert.equal(event.type, EVENT_TYPES.TITLE)
  assert.equal(event.a, 12)
  assert.equal(event.b, -3)
  assert.equal(event.width, 640)
  assert.equal(event.height, 480)
  assert.equal(event.stride, 2560)
  assert.equal(event.format, 1)
  assert.equal(event.fd, 9)
  assert.equal(event.text, 'foot')
})

await test('the width family is unsigned while the a..d fields stay signed', () => {
  const event = parse_event(event_bytes({ a: -1, width: 0xffffffff, fd: -1 }))
  assert.equal(event.a, -1)
  assert.equal(event.width, 0xffffffff)
  assert.equal(event.fd, -1)
})

await test('text stops at the first NUL inside the 256-byte tail', () => {
  const bytes = event_bytes({ text: 'hello' })
  bytes[EVENT_OFFSETS.text + 5] = 0
  bytes[EVENT_OFFSETS.text + 6] = 0x58
  assert.equal(parse_event(bytes).text, 'hello')
})

await test('an unknown event type is recognized as unknown, not decoded', () => {
  assert.ok(is_known_event(EVENT_TYPES.ERROR))
  assert.ok(!is_known_event(0))
  assert.ok(!is_known_event(99))
  assert.equal(parse_event(event_bytes({ type: 99 })).type, 99)
})

await test('a truncated record is rejected rather than read past its end', () => {
  assert.equal(parse_event(new Uint8Array(EVENT_BYTES - 1)), null)
})

await test('the wayland socket name is deterministic per display', () => {
  assert.equal(wayland_socket_name(1), 'dominux-1-wayland')
  assert.equal(wayland_socket_name(42), 'dominux-42-wayland')
  assert.ok(!wayland_socket_name(7).includes('/'))
})

await test('wayland disabled means no library is opened', async () => {
  assert.equal(await open_wayland({ config: { display: 1 } }, { wayland: false }), null)
})

await test('a wayland session points clients at the server socket', () => {
  assert.equal(wayland_display(3), wayland_socket_name(3))
  const env = build_env({ display: 3, runtime: '/run/x', socket: '/run/x/i3/ipc-socket', wayland: 'dominux-3-wayland' })
  assert.equal(env.set.WAYLAND_DISPLAY, 'dominux-3-wayland')
  assert.equal(env.set.XDG_SESSION_TYPE, 'wayland')
  assert.equal(env.set.XDG_RUNTIME_DIR, '/run/x')
  assert.ok(!env.unset.includes('WAYLAND_DISPLAY'), 'the host display is replaced, not stripped')
})

await test('the default session still strips the host wayland display', () => {
  const env = build_env({ display: 3, runtime: '/run/x', socket: '/run/x/i3/ipc-socket' })
  assert.equal(env.set.WAYLAND_DISPLAY, undefined)
  assert.equal(env.set.XDG_SESSION_TYPE, 'x11')
  assert.ok(env.unset.includes('WAYLAND_DISPLAY'))
})

await test('a missing wayland library returns null instead of throwing', async () => {
  const handle = await open_wayland(
    { config: { display: 1 } },
    { wayland: true, wlLibrary: '/nonexistent/libdominux-wl.so.1' },
  )
  assert.equal(handle, null)
})
