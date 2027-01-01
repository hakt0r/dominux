import { assert, test } from 'test:runner'
import { mkdir, readFile, remove } from 'rt:io'
import { waitAny } from 'rt:os'
import { create_ipc_client } from '../src/tray/ipc/socket.js'
import { create_ipc_server } from '../src/tray/ipc/server.js'

const wait_for = async (predicate, timeout = 1000) => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await predicate()) return true
    await waitAny([], { timeout: 2 })
  }
  return await predicate()
}

await test('a broadcast while a client receive is pending never drops the next frame', async () => {
  const root = `/tmp/dm-tray-ipc-ready-${Date.now()}-${Math.floor(Math.random() * 1000)}`
  await mkdir(root)
  const path = `${root}/control`
  const seen = []
  const server = await create_ipc_server({
    path,
    on_message: async (client, frame) => {
      if (frame.kind === 'binary') {
        seen.push(frame.header.hash)
        return null
      }
      if (frame.message.type === 'ping') return { v: 1, type: 'reply', seq: frame.message.seq, ok: true }
      return { v: 1, type: 'reply', seq: frame.message.seq, ok: true }
    },
  })
  assert.ok(!(server instanceof Error), server?.message)
  const a = create_ipc_client({ path })
  const b = create_ipc_client({ path })
  try {
    assert.equal(await a.open(), null)
    assert.equal(await b.open(), null)
    const pong = await a.request({ type: 'ping' })
    assert.equal(pong.ok, true)
    for (let index = 0; index < 8; index += 1) {
      const hash = `h${index}`
      assert.equal(await a.send({ v: 1, type: 'icon', hash }, Uint8Array.from([index, 1, 2, 3])), null)
      server.broadcast({ v: 1, type: 'note', hash, text: 'burst' })
    }
    assert.equal(await wait_for(() => seen.length === 8), true, `seen ${JSON.stringify(seen)}`)
    const frames = []
    assert.equal(
      await wait_for(async () => {
        const result = await b.poll()
        frames.push(...result.frames)
        return frames.filter((frame) => frame.message?.type === 'note').length === 8
      }),
      true,
      `notes ${frames.length}`,
    )
  } finally {
    await a.close()
    await b.close()
    await server.close()
    await remove(root, { recursive: true })
  }
})

await test('the tray ipc server uses rt:net unix streams and waitAny', async () => {
  const text = await readFile(new URL('../src/tray/ipc/server.js', import.meta.url).pathname, { encoding: 'utf8' })
  assert.ok(text.includes("from 'rt:net'"))
  assert.ok(text.includes('waitAny'))
  assert.ok(!text.includes('../backend/sock.js'))
  assert.ok(!text.includes('shim.poll'))
  assert.ok(!text.includes('setTimeout'))
  assert.ok(!text.includes('sleep('))
})
