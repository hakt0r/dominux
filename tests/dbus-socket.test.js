import { assert, test } from 'test:runner'
import { mkdir, remove } from 'rt:io'
import { load_shim } from '../src/backend/shim.js'
import { open_socket } from '../src/dbus/socket.js'

const temp_dir = (label) => `/tmp/dom-dbussock-${label}-${Date.now()}-${Math.floor(Math.random() * 1000)}`
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const accept_fd = async (shim, server) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const fd = await shim.accept(server)
    if (typeof fd === 'number' && fd >= 0) return fd
    await sleep(2)
  }
  return -1
}
const with_bus = async (label, body) => {
  const root = temp_dir(label)
  const path = `${root}/bus.sock`
  const shim = await load_shim()
  let server = null
  let client = null
  let link = null
  try {
    await mkdir(root)
    server = await shim.socket_unix()
    assert.ok(typeof server === 'number' && server >= 0, `socket_unix: ${server}`)
    assert.equal(await shim.bind_unix(server, path, 0o600), 0)
    assert.equal(await shim.listen(server, 1), 0)
    link = await open_socket(`unix:path=${path}`, { shim })
    assert.ok(!(link instanceof Error), link?.message)
    client = await accept_fd(shim, server)
    assert.ok(client >= 0, 'server accepted the connection')
    await body({
      link,
      close_client: async () => {
        if (client === null) return
        await shim.close(client)
        client = null
      },
    })
  } finally {
    if (link !== null) await link.close().catch(() => null)
    if (client !== null) await shim.close(client).catch(() => null)
    if (server !== null) await shim.close(server).catch(() => null)
    await remove(root, { recursive: true }).catch(() => null)
  }
}

await test('a send on a healthy socket writes and resolves', async () => {
  await with_bus('ok', async ({ link }) => {
    const result = await link.send(new TextEncoder().encode('hello'))
    assert.equal(result, undefined)
  })
})

await test('send fails fast with an Error when the peer has closed', async () => {
  await with_bus('epipe', async ({ link, close_client }) => {
    await close_client()
    const started = Date.now()
    const result = await link.send(new Uint8Array(64))
    assert.ok(result instanceof Error, 'send returns an Error')
    assert.ok(Date.now() - started < 1000, `send took ${Date.now() - started}ms`)
  })
})

await test('a blocked send stops waiting when the peer closes instead of spinning to the deadline', async () => {
  await with_bus('hup', async ({ link, close_client }) => {
    const pending = link.send(new Uint8Array(2 * 1024 * 1024))
    await sleep(30)
    const started = Date.now()
    await close_client()
    const result = await pending
    assert.ok(result instanceof Error, 'blocked send returns an Error after peer close')
    assert.ok(Date.now() - started < 1000, `send took ${Date.now() - started}ms after close`)
  })
})
