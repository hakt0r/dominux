import { assert, test } from 'test:runner'
import { closeFd, mkdir, readFile, remove } from 'rt:io'
import { unix } from 'rt:net'
import { uid, waitAny } from 'rt:os'
import { create_shim_transport } from '../src/audio/shim_transport.js'
import { run_audio } from '../src/subsystems/audio/index.js'

const COOKIE = Uint8Array.from({ length: 256 }, (_, index) => index)
const encoder = new TextEncoder()
const decoder = new TextDecoder()

const wait_for = async (predicate, timeout = 1000) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await predicate()) return true
    await waitAny([], { timeout: 2 })
  }
  return await predicate()
}
const close_fd = (fd) => {
  try {
    const result = closeFd(fd)
    if (result && typeof result.catch === 'function') result.catch(() => {})
  } catch {
    // already closed
  }
}

await test('the real shim transport listens, reads, writes and passes descriptors', async () => {
  const root = `/tmp/dom-audio-transport-${Date.now()}-${Math.floor(Math.random() * 1000)}`
  await mkdir(root)
  const path = `${root}/pulse/native`
  const transport = await create_shim_transport({ shim: null })
  assert.ok(!(transport instanceof Error), transport?.message)
  const listener = await transport.listen('pulse', { path, mode: 0o600, backlog: 4 })
  assert.ok(typeof listener === 'string', listener?.message)
  const client = await unix.connect({ path })
  assert.ok(!(client instanceof Error), client?.message)
  let received_fd = -1
  try {
    assert.equal(await transport.poll(500), true)
    const handle = await transport.accept(listener)
    assert.ok(handle !== null && !(handle instanceof Error), handle?.message)
    assert.equal(handle.kind, 'unix')
    assert.equal(handle.peer_uid, await uid())
    const greeting = encoder.encode('hello')
    const sent = await transport.write(handle, greeting)
    assert.equal(sent, greeting.length)
    const inbound = await client.recvmsg({ timeout: 1000 })
    assert.ok(inbound !== null && !(inbound instanceof Error), inbound?.message)
    assert.equal(decoder.decode(inbound.data), 'hello')
    assert.equal(await client.sendmsg(encoder.encode('reply'), [], { timeout: 1000 }), 5)
    assert.equal(await transport.poll(500), true)
    let chunk = null
    assert.equal(
      await wait_for(async () => {
        chunk = await transport.read(handle, 1024)
        return chunk !== null && chunk.eof !== true && chunk.bytes.length > 0
      }),
      true,
    )
    assert.equal(decoder.decode(chunk.bytes), 'reply')
    const extra = await unix.listen({ path: `${root}/extra` })
    assert.ok(!(extra instanceof Error), extra?.message)
    try {
      const body = new Uint8Array(8).fill(7)
      assert.equal(await transport.write(handle, body, [{ offset: 0, fds: [extra.fd] }]), body.length)
      const message = await client.recvmsg({ timeout: 1000 })
      assert.ok(message !== null && !(message instanceof Error), message?.message)
      assert.equal(message.fds.length, 1)
      received_fd = message.fds[0]
      assert.notEqual(received_fd, extra.fd)
      assert.equal(message.data.length, body.length)
    } finally {
      await extra.close()
    }
    assert.equal(await transport.close(handle), null)
  } finally {
    if (received_fd >= 0) close_fd(received_fd)
    await client.close()
    await transport.close_listener(listener)
    await remove(root, { recursive: true })
  }
})

await test('run_audio serves the control socket over rt:net and stops on abort', async () => {
  const root = `/tmp/dom-audio-ready-${Date.now()}-${Math.floor(Math.random() * 1000)}`
  await mkdir(root)
  const controller = new AbortController()
  let live = null
  const running = run_audio({
    env: { DOMINUX_RUNTIME_DIR: root },
    runtime: root,
    log: () => {},
    signal: controller.signal,
  }, {
    config: {},
    engine_mode: 'fake',
    cookie: COOKIE,
    uid: await uid(),
    cookie_io: {
      stat: async () => ({ is_dir: false }),
      readFile: async () => COOKIE,
    },
    transport: async () => await create_shim_transport({ shim: null }),
    on_service: (service) => {
      live = service
    },
  })
  try {
    assert.equal(await wait_for(() => live !== null), true)
    const sock = await unix.connect({ path: `${root}/audio/control` })
    assert.ok(!(sock instanceof Error), sock?.message)
    try {
      const request = encoder.encode(`${JSON.stringify({ op: 'snapshot' })}\n`)
      assert.equal(await sock.sendmsg(request, [], { timeout: 1000 }), request.length)
      const response = await sock.recvmsg({ timeout: 1000 })
      assert.ok(response !== null && !(response instanceof Error), response?.message)
      const parsed = JSON.parse(decoder.decode(response.data).trim())
      assert.equal(parsed.ok, true)
    } finally {
      await sock.close()
    }
    controller.abort()
    const code = await running
    assert.equal(code, 0)
    assert.equal(live.stopped, true)
  } finally {
    controller.abort()
    await remove(root, { recursive: true })
  }
})

await test('the audio transport and loop use rt:net and waitAny without shim polling', async () => {
  for (const file of ['../src/audio/shim_transport.js', '../src/audio/service/loop.js']) {
    const text = await readFile(new URL(file, import.meta.url).pathname, { encoding: 'utf8' })
    assert.ok(!text.includes('shim.poll'), `${file} still polls the FFI shim`)
    assert.ok(!text.includes('recv_fds'), `${file} still uses the shim recv_fds path`)
    assert.ok(!text.includes('send_fds'), `${file} still uses the shim send_fds path`)
    assert.ok(!text.includes('setTimeout'), `${file} still sleeps on a timer`)
  }
  const transport = await readFile(new URL('../src/audio/shim_transport.js', import.meta.url).pathname, {
    encoding: 'utf8',
  })
  assert.ok(transport.includes("from 'rt:net'"))
  assert.ok(transport.includes('waitAny'))
})
