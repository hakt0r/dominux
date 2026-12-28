// displayfd — the parent reads the display number it must use, and nothing else.

import { assert, test } from 'test:runner'
import { choose_display, encode_display, report_displayfd } from '../src/backend/displayfd.js'

const bytes_of = (bytes) => [...bytes]

const thrown_by = (run) => {
  try {
    run()
  } catch (error) {
    return error
  }
  return null
}

const recorder = () => {
  const calls = []
  return { calls, write: async (fd, bytes) => calls.push({ fd, bytes }) }
}

await test('a display number is decimal digits followed by a newline', () => {
  assert.deepEqual(bytes_of(encode_display(0)), [0x30, 0x0a])
  assert.deepEqual(bytes_of(encode_display(1)), [0x31, 0x0a])
  assert.deepEqual(bytes_of(encode_display(42)), [0x34, 0x32, 0x0a])
})

await test('a negative or fractional display number is rejected', () => {
  assert.ok(thrown_by(() => encode_display(-1)) instanceof Error, 'negative')
  assert.ok(thrown_by(() => encode_display(1.5)) instanceof Error, 'fractional')
  assert.ok(thrown_by(() => encode_display('1')) instanceof Error, 'not a number')
})

await test('no displayfd means no write', async () => {
  const sink = recorder()
  assert.equal(await report_displayfd({ displayfd: null }, 5, sink.write), false)
  assert.equal(sink.calls.length, 0)
})

await test('the configured fd receives the chosen display', async () => {
  const sink = recorder()
  assert.equal(await report_displayfd({ displayfd: 3 }, 7, sink.write), true)
  assert.equal(sink.calls.length, 1)
  assert.equal(sink.calls[0].fd, 3)
  assert.deepEqual(bytes_of(sink.calls[0].bytes), [0x37, 0x0a])
})

await test('a busy display yields the next free one', async () => {
  const busy = new Set([0, 1])
  assert.equal(await choose_display(0, async (display) => busy.has(display)), 2)
})

await test('a free start display is kept', async () => {
  assert.equal(await choose_display(4, async () => false), 4)
})

await test('an exhausted span fails instead of guessing', async () => {
  const error = await choose_display(0, async () => true, 4).catch((failure) => failure)
  assert.ok(error instanceof Error)
})
