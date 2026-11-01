// pixmap — pins keep a dma-buf alive until the last asynchronous user is done.

import { test, assert } from 'test:runner'
import { pin, unpin, with_pin } from '../src/backend/pixmap.js'

await test('a deferred release only runs when the last pin drops', () => {
  const record = { pins: 0 }
  let released = 0
  pin(record)
  pin(record)
  record.releaseWhenFree = () => {
    released += 1
  }
  unpin(record)
  assert.equal(released, 0, 'one user remains')
  unpin(record)
  assert.equal(released, 1, 'the release runs at zero')
  unpin(record)
  assert.equal(released, 1, 'an extra unpin is harmless')
})

await test('with_pin pins for the task and always unpins', async () => {
  const record = {}
  const value = await with_pin(record, async () => {
    assert.equal(record.pins, 1, 'the task sees one pin')
    return 7
  })
  assert.equal(value, 7, 'the result passes through')
  assert.equal(record.pins, 0, 'a successful task unpins')

  const failure = await with_pin(record, async () => {
    throw new Error('read failed')
  }).catch((error) => error)
  assert.equal(failure.message, 'read failed', 'the failure passes through')
  assert.equal(record.pins, 0, 'a failing task also unpins')
})
