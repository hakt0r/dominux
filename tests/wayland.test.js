// wayland — the pure half of waylandX: the dxwl_event wire record, socket
// naming, and the guarantee that a missing library degrades to null.

import { assert, test } from 'test:runner'
import {
  DXWL_TEXT,
  EVENT_BYTES,
  EVENT_OFFSETS,
  EVENT_TYPES,
  is_known_event,
  parse_event,
} from '../src/wayland/events.js'
import { create_host } from '../src/wayland/host.js'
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
  assert.ok(is_known_event(EVENT_TYPES.CURSOR))
  assert.ok(!is_known_event(0))
  assert.ok(!is_known_event(999))
  assert.equal(parse_event(event_bytes({ type: 999 })).type, 999)
})

await test('an error record carries the client and object context beside the code', () => {
  const event = parse_event(event_bytes({
    type: EVENT_TYPES.ERROR,
    a: 4,
    b: 12,
    c: 7,
    text: 'client 12 object 7: unsupported format',
  }))
  assert.equal(event.a, 4)
  assert.equal(event.b, 12)
  assert.equal(event.c, 7)
  assert.match(event.text, /client 12 object 7/)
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
  const env = build_env({
    display: 3,
    runtime: '/run/x',
    socket: '/run/x/i3/ipc-socket',
    runtime_dir: '/run/x',
    wayland: 'dominux-3-wayland',
  })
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

await test('host dispatch checks the event drop counter and reports overflow once', async () => {
  let dropped = 0
  const wl = {
    call: async (name) => {
      if (name === 'dispatch') return 0
      if (name === 'events_dropped') return dropped
      if (name === 'fd') return 7
      return name === 'start' || name === 'subscribe' ? 0 : 0
    },
    has: (name) => name === 'events_dropped',
    subscribe: async () => 0,
    socket_path: async () => '/run/x/dominux-1-wayland',
    attach_sink: async () => ({ sink: 1, flush: async () => {} }),
    close: async () => {},
  }
  const reports = []
  const host = await create_host(wl, 'dominux-1-wayland', () => null, {
    report: (error) => reports.push(error.message),
  })
  await host.dispatch()
  assert.equal(reports.length, 0, 'nothing is reported when no events were dropped')
  dropped = 3
  await host.dispatch()
  assert.equal(reports.length, 1, 'the first drop is reported')
  assert.match(reports[0], /dropped 3 event/)
  dropped = 9
  await host.dispatch()
  assert.equal(reports.length, 1, 'later drops do not spam the log')
  await host.stop()
})

await test('host dispatch checks the return code and reports a failure streak once', async () => {
  const results = [-1, -1, 0, -1]
  let flushes = 0
  let closes = 0
  const wl = {
    call: async (name) => {
      if (name === 'dispatch') return results.shift()
      if (name === 'fd') return 7
      return name === 'start' || name === 'subscribe' ? 0 : 0
    },
    has: () => false,
    subscribe: async () => 0,
    socket_path: async () => '/run/x/dominux-1-wayland',
    attach_sink: async () => ({
      sink: 1,
      flush: async () => {
        flushes += 1
      },
    }),
    close: async () => {
      closes += 1
    },
  }
  const reports = []
  const host = await create_host(wl, 'dominux-1-wayland', () => null, {
    report: (error) => reports.push(error.message),
  })
  assert.ok(host !== null)
  assert.equal(host.fd, 7)
  assert.equal(host.socket, '/run/x/dominux-1-wayland')
  await host.dispatch()
  await host.dispatch()
  assert.equal(reports.length, 1, 'a repeated dispatch failure is reported once')
  assert.equal(flushes, 0, 'no events are drained after a failed dispatch')
  await host.dispatch()
  assert.equal(flushes, 1, 'a successful dispatch drains the queue')
  await host.dispatch()
  assert.equal(reports.length, 2, 'a new failure after recovery is reported again')
  await host.stop()
  await host.stop()
  assert.equal(closes, 1, 'stop is idempotent')
})
