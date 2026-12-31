import { assert, test } from 'test:runner'
import { build_message, parse_message } from '../src/dbus/message.js'
import { create_framer } from '../src/dbusd/framing.js'
import { create_loopback_transport } from '../src/dbusd/loopback.js'
import { run_dbus } from '../src/subsystems/dbus/index.js'
import { open_bus_transport } from '../src/backend/dbusd.js'
import { DRIVER_INTERFACE, DRIVER_NAME, DRIVER_PATH } from '../src/dbusd/errors.js'

const ENCODER = new TextEncoder()
const DECODER = new TextDecoder()
const GUID = '0123456789abcdef0123456789abcdef'
const UID_HEX = '31303030'

const bytes_of = (text) => ENCODER.encode(text)
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const wait_text = async (client, predicate, timeout = 2000) => {
  const deadline = Date.now() + timeout
  let text = ''
  for (;;) {
    const bytes = client.take()
    if (bytes.length > 0) text += DECODER.decode(bytes, { stream: true })
    if (predicate(text)) return text
    if (Date.now() >= deadline) return text
    await sleep(2)
  }
}

const wait_messages = async (client, framer, predicate, timeout = 2000) => {
  const deadline = Date.now() + timeout
  const messages = []
  for (;;) {
    const bytes = client.take()
    if (bytes.length > 0) {
      const result = framer.push(bytes)
      if (result.error instanceof Error) return result.error
      for (const frame of result.frames) messages.push(parse_message(frame))
    }
    const found = predicate(messages)
    if (found) return found
    if (Date.now() >= deadline) return null
    await sleep(2)
  }
}

await test('run_dbus serves a client over an injected transport and reports ready after the driver answers', async () => {
  const transport = create_loopback_transport()
  const client = transport.connect({ peer: { pid: 77, uid: 1000, gid: 1000 } })
  const controller = new AbortController()
  let ready_count = 0
  let status_text = null
  let ready_resolve = null
  const ready_promise = new Promise((resolve) => {
    ready_resolve = resolve
  })
  const running = run_dbus({
    env: { DOMINUX_RUNTIME_DIR: '/tmp/dominux-dbusd-worker', DOMINUX_SCOPE: 'session' },
    guid: GUID,
    transport,
    ready: () => {
      ready_count += 1
      ready_resolve()
    },
    status: (text) => {
      status_text = text
    },
    signal: controller.signal,
    sleep: () => sleep(1),
  })
  await ready_promise
  for (let index = 0; index < 20 && status_text === null; index += 1) await sleep(1)
  assert.equal(ready_count, 1)
  assert.match(status_text, /ready/)
  client.send(bytes_of(`\0AUTH EXTERNAL ${UID_HEX}\r\nBEGIN\r\n`))
  const auth_text = await wait_text(client, (text) => text.includes('\r\n'))
  assert.equal(auth_text, `OK ${GUID}\r\n`)
  const framer = create_framer()
  client.send(build_message({
    type: 'method_call',
    serial: 1,
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: DRIVER_INTERFACE,
    member: 'Hello',
  }))
  const hello = await wait_messages(
    client,
    framer,
    (messages) =>
      messages.find((message) => message.type === 'method_return' && message.fields.replySerial === 1) ?? null,
  )
  assert.ok(hello !== null && !(hello instanceof Error), hello?.message)
  assert.equal(hello.body[0], ':1.2')
  client.send(build_message({
    type: 'method_call',
    serial: 2,
    destination: DRIVER_NAME,
    path: DRIVER_PATH,
    interface: DRIVER_INTERFACE,
    member: 'GetId',
  }))
  const id = await wait_messages(
    client,
    framer,
    (messages) =>
      messages.find((message) => message.type === 'method_return' && message.fields.replySerial === 2) ?? null,
  )
  assert.ok(id !== null && !(id instanceof Error), id?.message)
  assert.deepEqual(id.body, [GUID])
  controller.abort()
  await running
  assert.equal(transport.closed, true)
  assert.equal(client.closed, true)
})

await test('run_dbus validates scope, runtime and numeric limits', async () => {
  const base = { transport: create_loopback_transport(), sleep: () => Promise.resolve() }
  const bad_scope = await run_dbus({ ...base, env: { DOMINUX_RUNTIME_DIR: '/tmp', DOMINUX_SCOPE: 'weird' } }).then(
    () => null,
    (error) => error,
  )
  assert.ok(bad_scope instanceof Error)
  assert.equal(bad_scope.exitCode, 2)
  const no_runtime = await run_dbus({ ...base, env: { DOMINUX_SCOPE: 'session', DOMINUX_RUNTIME_DIR: '' } }).then(
    () => null,
    (error) => error,
  )
  assert.ok(no_runtime instanceof Error)
  assert.equal(no_runtime.exitCode, 2)
  const bad_limit = await run_dbus({
    ...base,
    env: { DOMINUX_RUNTIME_DIR: '/tmp', DOMINUX_SCOPE: 'session', DOMINUX_DBUS_MAX_QUEUE_BYTES: 'nope' },
  }).then(() => null, (error) => error)
  assert.ok(bad_limit instanceof Error)
  assert.equal(bad_limit.exitCode, 2)
  const activation = await run_dbus({
    transport: undefined,
    listen: () => null,
    sleep: () => Promise.resolve(),
    env: {
      DOMINUX_RUNTIME_DIR: '/tmp',
      DOMINUX_SCOPE: 'session',
      DOMINUX_ACTIVATION: '1',
      DOMINUX_LISTEN_FDS: '1',
      DOMINUX_LISTEN_NAMES: 'bus',
    },
  }).then(() => null, (error) => error)
  assert.ok(activation instanceof Error)
  assert.equal(activation.exitCode, 2)
  assert.match(activation.message, /missing activated socket bus/)
})

await test('run_dbus self-bind is skipped when the runtime directory is absent and still answers ready', async () => {
  const controller = new AbortController()
  let ready_called = false
  await run_dbus({
    env: {
      DOMINUX_RUNTIME_DIR: `/tmp/dominux-dbusd-missing-${Date.now()}`,
      DOMINUX_SCOPE: 'session',
    },
    ready: () => {
      ready_called = true
      controller.abort()
    },
    signal: controller.signal,
    sleep: () => sleep(1),
  })
  assert.equal(ready_called, true)
})

await test('open_bus_transport returns an Error when no fd or path is supplied', async () => {
  const result = await open_bus_transport({})
  assert.ok(result instanceof Error)
  assert.match(result.message, /listener fd or unix socket path/)
})
