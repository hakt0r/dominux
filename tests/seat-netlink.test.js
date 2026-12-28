import { assert, test } from 'test:runner'
import {
  AF_NETLINK,
  create_uevent_listener,
  decode_sockaddr_nl,
  encode_sockaddr_nl,
  is_device_uevent,
  NETLINK_KOBJECT_UEVENT,
  UEVENT_GROUP,
} from '../src/seat/netlink.js'

const encoder = new TextEncoder()

const uevent = (action, devpath, extra = []) =>
  encoder.encode(
    [
      `${action}@${devpath}`,
      `ACTION=${action}`,
      `DEVPATH=${devpath}`,
      ...extra,
    ].join('\0') + '\0',
  )

const fake_transport = (messages = []) => {
  const state = {
    opened: false,
    bound: false,
    fd: 11,
    closed: [],
    queue: [...messages],
    fail_open: null,
    fail_recv: null,
  }
  return {
    state,
    open: async () => {
      if (state.fail_open instanceof Error) throw state.fail_open
      state.opened = true
      return state.fd
    },
    bind: async () => {
      state.bound = true
      return null
    },
    recv: async () => {
      if (state.fail_recv instanceof Error) return state.fail_recv
      return state.queue.length === 0 ? null : state.queue.shift()
    },
    close: async (fd) => {
      state.closed.push(fd)
      return null
    },
  }
}

await test('sockaddr_nl encodes the netlink family, pid and group mask', () => {
  const bytes = encode_sockaddr_nl({ pid: 7, groups: UEVENT_GROUP })
  assert.equal(bytes.length, 12)
  assert.deepEqual(decode_sockaddr_nl(bytes), { family: AF_NETLINK, pid: 7, groups: UEVENT_GROUP })
  assert.equal(NETLINK_KOBJECT_UEVENT, 15)
  assert.equal(decode_sockaddr_nl(new Uint8Array(4)), null)
})

await test('device uevents match input and drm subsystems only', () => {
  assert.equal(is_device_uevent({ subsystem: 'input', action: 'add' }), true)
  assert.equal(is_device_uevent({ subsystem: 'drm', action: 'change' }), true)
  assert.equal(is_device_uevent({ devname: '/dev/input/event3' }), true)
  assert.equal(is_device_uevent({ devpath: '/devices/.../drm/card0' }), true)
  assert.equal(is_device_uevent({ subsystem: 'usb', devpath: '/devices/usb/1-1' }), false)
  assert.equal(is_device_uevent(null), false)
})

await test('the listener decodes, debounces and flushes relevant uevents on tick', async () => {
  const transport = fake_transport([
    uevent('add', '/devices/virtual/input/input0', ['SUBSYSTEM=input', 'DEVNAME=input/event0', 'SEQNUM=1']),
    uevent('add', '/devices/virtual/mem/null', ['SUBSYSTEM=mem']),
    uevent('add', '/devices/pci/drm/card0', ['SUBSYSTEM=drm', 'DEVNAME=dri/card0', 'SEQNUM=2']),
  ])
  let clock = 1000
  const batches = []
  const errors = []
  const listener = create_uevent_listener({
    transport,
    now: () => clock,
    window_ms: 200,
    on_events: (events) => batches.push(events),
    on_error: (error) => errors.push(error.message),
  })
  const started = await listener.start()
  assert.equal(started.ok, true)
  assert.equal(started.fd, 11)
  assert.equal(transport.state.bound, true)
  const first = await listener.pump()
  assert.equal(first.ok, true)
  assert.equal(first.received, 3)
  assert.equal(first.events.length, 0, 'events wait for the debounce window')
  assert.equal(first.pending, 2, 'the non-device uevent is dropped before pending')
  assert.equal(listener.wait_ms(), 200)
  clock = 1200
  const second = await listener.pump()
  assert.equal(second.ok, true)
  assert.equal(second.events.length, 2)
  assert.equal(batches.length, 1)
  assert.deepEqual(batches[0].map((event) => event.action), ['add', 'add'])
  assert.deepEqual(batches[0].map((event) => event.seqnum).sort(), [1, 2])
  assert.equal(listener.wait_ms(), null)
  assert.equal(listener.fd(), 11)
  await listener.stop()
  assert.deepEqual(transport.state.closed, [11])
  assert.equal(listener.fd(), -1)
  const stopped = await listener.pump()
  assert.equal(stopped.ok, false)
  assert.ok(errors.length === 0)
})

await test('the listener reports malformed messages and transport failures as values', async () => {
  const transport = fake_transport([encoder.encode(''), 'not bytes'])
  const errors = []
  const listener = create_uevent_listener({
    transport,
    window_ms: 0,
    on_error: (error) => errors.push(error.message),
  })
  await listener.start()
  const bad = await listener.pump(10)
  assert.equal(bad.ok, false)
  assert.ok(bad.errors.some((message) => message.includes('uevent')))
  assert.equal(bad.received, 2)
  assert.ok(errors.length >= 1)

  transport.state.fail_recv = new Error('netlink down')
  const failed = await listener.pump(20)
  assert.equal(failed.ok, false)
  assert.ok(failed.errors.includes('netlink down'))
  await listener.stop()

  const unavailable = create_uevent_listener({ transport: null })
  const start = await unavailable.start()
  assert.equal(start.ok, false)
  assert.ok(start.errors[0].includes('transport'))
})
