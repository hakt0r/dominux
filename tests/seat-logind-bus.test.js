// seat-logind-bus — the real src/dbus login1 client path: TakeDevice/ReleaseDevice
// over UNIX_FD, Pause/ResumeDevice signals, and the input device adapter.

import { assert, test } from 'test:runner'
import { connect } from '../src/dbus/bus.js'
import { build_message, parse_message } from '../src/dbus/message.js'
import {
  create_logind_client,
  create_logind_input,
  open_logind_input,
  open_logind_session,
  SYSTEM_BUS_ADDRESS,
} from '../src/seat/logind-bus.js'
import { LOGIND_SESSION, SESSION_PATH_PREFIX } from '../src/seat/logind.js'

const SESSION = 'c2'
const SESSION_PATH = `${SESSION_PATH_PREFIX}${SESSION}`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const create_link = (calls) => {
  const inbox = []
  const fdsQueue = []
  const sent = []
  const waiters = []
  let closed = false
  let serial = 200
  const wake = () => {
    while (waiters.length > 0) waiters.shift()()
  }
  const deliver = (bytes, fds = []) => {
    inbox.push(bytes)
    if (fds.length > 0) fdsQueue.push(...fds)
    wake()
  }
  const reply = (incoming, options = {}) => ({
    bytes: build_message({
      type: 'method_return',
      serial: serial += 1,
      replySerial: incoming.serial,
      destination: incoming.fields.sender,
      signature: options.signature ?? '',
      body: options.body ?? [],
      ...(options.unixFds === undefined ? {} : { unixFds: options.unixFds }),
    }),
    fds: options.fds ?? [],
  })
  const link = {
    sent,
    get closed() {
      return closed
    },
    async send(bytes, fds = []) {
      sent.push(bytes.slice())
      const message = parse_message(bytes)
      if (message instanceof Error) return undefined
      calls.push({ member: message.fields.member, body: message.body, fds: [...fds] })
      if (message.fields.member === 'Hello') {
        const response = reply(message, { signature: 's', body: [':1.9'] })
        deliver(response.bytes)
        return undefined
      }
      if (message.fields.member === 'TakeDevice') {
        const response = reply(message, { signature: 'hb', body: [0, true], unixFds: 1, fds: [55] })
        deliver(response.bytes, response.fds)
        return undefined
      }
      if (message.fields.member === 'AddMatch' || message.fields.member === 'RemoveMatch') return undefined
      const response = reply(message)
      deliver(response.bytes)
      return undefined
    },
    async pump_readable() {
      return inbox.length > 0
    },
    wait_readable(timeout_ms) {
      if (inbox.length > 0 || closed) return Promise.resolve(true)
      return new Promise((resolve) => {
        const timer = Number.isFinite(timeout_ms) && timeout_ms > 0
          ? setTimeout(() => finish(false), Math.ceil(timeout_ms))
          : null
        const finish = (ready) => {
          if (timer !== null) clearTimeout(timer)
          resolve(ready)
        }
        waiters.push(() => finish(true))
      })
    },
    take() {
      return inbox.length > 0 ? inbox.shift() : new Uint8Array(0)
    },
    take_fds() {
      return fdsQueue.splice(0)
    },
    unread(bytes) {
      if (bytes.length > 0) inbox.unshift(bytes)
    },
    push(bytes, fds = []) {
      inbox.push(bytes)
      if (fds.length > 0) fdsQueue.push(...fds)
      wake()
    },
    async close() {
      closed = true
      wake()
    },
    close_fd() {
      return null
    },
  }
  return link
}

await test('connect_logind negotiates unix fds and carries TakeDevice/ReleaseDevice', async () => {
  const calls = []
  const link = create_link(calls)
  const bus = await connect({ transport: link, unix_fd: true })
  assert.ok(!(bus instanceof Error), bus?.message)
  let options = null
  const controller = await (async () => {
    const { connect_logind } = await import('../src/seat/logind-bus.js')
    return connect_logind({
      connect: async (given) => {
        options = given
        return bus
      },
    })
  })()
  assert.ok(!(controller instanceof Error), controller?.message)
  assert.equal(options.unix_fd, true)
  assert.equal(options.address, SYSTEM_BUS_ADDRESS)
  assert.equal(controller.bus, bus)

  const taken = await controller.take_device(SESSION, 13, 64)
  assert.ok(taken.ok, taken.errors?.join('; '))
  assert.equal(taken.fd, 55)
  assert.equal(taken.paused, true)
  assert.deepEqual(taken.device, { major: 13, minor: 64 })
  const takeCall = calls.find((entry) => entry.member === 'TakeDevice')
  assert.deepEqual(takeCall.body, [13, 64])

  const released = await controller.release_device(SESSION, 13, 64)
  assert.ok(released.ok)
  assert.deepEqual(calls.filter((entry) => entry.member === 'ReleaseDevice').at(-1).body, [13, 64])

  const activated = await controller.activate_session(SESSION)
  assert.ok(activated.ok)
  const terminated = await controller.terminate_session(SESSION)
  assert.ok(terminated.ok)
  const control = await controller.take_control(SESSION, true)
  assert.ok(control.ok)
  assert.deepEqual(calls.find((entry) => entry.member === 'TakeControl').body, [true])
  await bus.close()
})

await test('PauseDevice releases the device and ResumeDevice delivers the passed fd', async () => {
  const calls = []
  const link = create_link(calls)
  const bus = await connect({ transport: link, unix_fd: true })
  const controller = create_logind_client(bus)
  const seen = []
  const watched = controller.watch(SESSION, {
    on_pause: (pause, decision) => seen.push(['pause', pause, decision.action]),
    on_resume: (resume, decision) => seen.push(['resume', resume.fd, decision.action]),
  })
  assert.ok(watched.ok, watched.errors?.join('; '))
  await sleep(5)
  link.push(build_message({
    type: 'signal',
    serial: 700,
    path: SESSION_PATH,
    interface: LOGIND_SESSION,
    member: 'PauseDevice',
    signature: 'uus',
    body: [13, 64, 'pause'],
  }))
  await controller.pump({ timeout: 0 })
  await sleep(5)
  assert.deepEqual(seen[0], ['pause', { major: 13, minor: 64, type: 'pause' }, 'release'])
  assert.deepEqual(calls.filter((entry) => entry.member === 'ReleaseDevice').at(-1).body, [13, 64])

  link.push(
    build_message({
      type: 'signal',
      serial: 701,
      path: SESSION_PATH,
      interface: LOGIND_SESSION,
      member: 'ResumeDevice',
      signature: 'uuh',
      body: [13, 64, 0],
      unixFds: 1,
    }),
    [91],
  )
  await controller.pump({ timeout: 0 })
  assert.deepEqual(seen[1], ['resume', 91, 'resume'])
  watched.close()
  await bus.close()
})

const fake_controller = (overrides = {}) => {
  const calls = []
  const controller = {
    calls,
    async read_session() {
      return {
        ok: true,
        session: {
          id: SESSION,
          path: SESSION_PATH,
          seat: { id: 'seat1', path: '/org/freedesktop/login1/seat/seat1' },
          active: true,
          remote: false,
        },
      }
    },
    async take_control(session, force) {
      calls.push(['take_control', session.id, force])
      return { ok: true }
    },
    async release_control(session) {
      calls.push(['release_control', session.id])
      return { ok: true }
    },
    async take_device(session, major, minor) {
      calls.push(['take_device', session.id, major, minor])
      return { ok: true, fd: 61, paused: false }
    },
    async release_device(session, major, minor) {
      calls.push(['release_device', session.id, major, minor])
      return { ok: true }
    },
    watch(session, handlers) {
      calls.push(['watch', session.id])
      return { ok: true, close: () => calls.push(['watch_close']) }
    },
    async pump() {
      calls.push(['pump'])
      return 0
    },
    ...overrides,
  }
  return controller
}

await test('open_logind_session checks the seat, takes control and releases it on close', async () => {
  const controller = fake_controller()
  const opened = await open_logind_session({ controller, session: SESSION, seat: 'seat1' })
  assert.ok(opened.ok, opened.errors?.join('; '))
  assert.equal(opened.sessionId, SESSION)
  assert.deepEqual(controller.calls, [['take_control', SESSION, false]])
  await opened.close()
  assert.deepEqual(controller.calls.at(-1), ['release_control', SESSION])

  const wrong = await open_logind_session({ controller, session: SESSION, seat: 'seat9' })
  assert.equal(wrong.ok, false)
  const remote = await open_logind_session({
    controller: fake_controller({
      async read_session() {
        return {
          ok: true,
          session: {
            id: SESSION,
            path: SESSION_PATH,
            seat: { id: 'seat1' },
            active: true,
            remote: true,
          },
        }
      },
    }),
    session: SESSION,
    seat: 'seat1',
  })
  assert.equal(remote.ok, false)
})

await test('the logind input adapter takes/releases devices, watches signals and ticks the bus', async () => {
  const controller = fake_controller()
  const adapter = create_logind_input(controller, { id: SESSION, path: SESSION_PATH }, {
    on_close: async () => controller.calls.push(['session_close']),
  })
  assert.deepEqual((await adapter.take_device({ devnum: { major: 13, minor: 64 } })).fd, 61)
  assert.equal((await adapter.take_device({})).ok, false)
  assert.ok((await adapter.release_device({ devnum: { major: 13, minor: 64 } })).ok)
  const watched = adapter.watch({})
  assert.ok(watched.ok)
  await adapter.tick()
  await adapter.close()
  assert.deepEqual(controller.calls.at(-2), ['watch_close'])
  assert.deepEqual(controller.calls.at(-1), ['session_close'])

  const opened = await open_logind_input({ seat: 'seat1' }, null, { controller, session: SESSION })
  assert.ok(opened !== null)
  assert.equal(typeof opened.take_device, 'function')
  await opened.close()
  assert.deepEqual(controller.calls.at(-1), ['release_control', SESSION])
})
