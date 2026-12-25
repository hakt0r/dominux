// x11p-frames — the frame canvas closes the connection it created, and leaves
// a caller-owned connection open.

import { test, assert } from 'test:runner'
import { create_frames } from '../src/x11p/frames.js'

const fake_device = {}

const fake_connection = () => {
  const state = { closes: 0 }
  const connection = {
    shim: { close: async () => 0 },
    async close() {
      state.closes += 1
      return null
    },
  }
  return { connection, state }
}

await test('frames closes the connection it created', async () => {
  const { connection, state } = fake_connection()
  let opened = 0
  const frames = create_frames({
    device: fake_device,
    connection_of: async () => {
      opened += 1
      return connection
    },
    owns_connection: true,
  })
  await frames.warm()
  assert.equal(opened, 1, 'one connection is opened')
  await frames.close()
  assert.equal(state.closes, 1, 'the owned connection closes')
  await frames.close()
  assert.equal(state.closes, 1, 'closing twice does not close it again')
})

await test('frames leaves a caller-owned connection open', async () => {
  const { connection, state } = fake_connection()
  const frames = create_frames({ device: fake_device, connection_of: async () => connection })
  await frames.warm()
  await frames.close()
  assert.equal(state.closes, 0, 'the caller still owns the connection')
})
