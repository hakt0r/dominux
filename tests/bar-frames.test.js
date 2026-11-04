// bar-frames — the present cadence: panel-rate default, dirty tracking, ring
// depth and the Present options the bar actually sends.

import { test, assert } from 'test:runner'
import { create_bar } from '../src/bar/index.js'
import { frame_interval_ms, normalize_config } from '../src/bar/config.js'
import { BAR_PRESENT_OPTIONS, BAR_RING } from '../src/bar/present.js'
import { PRESENT_NAME, present_options, reusable, RING_DEFAULT } from '../src/x11p/presenter.js'

const ASYNC = 1
const COPY = 2

const counting_surface = () => {
  let calls = 0
  return {
    backend: 'test',
    get calls() {
      return calls
    },
    render: () => {
      calls += 1
      return true
    },
  }
}

const constant_bar = (surface) =>
  create_bar({
    width: 320,
    height: 24,
    surface,
    clock: () => Date.UTC(2026, 0, 1),
    sensors: { read: async () => ({ user: 'a', host: 'b', cpu: 0.2, memory: 0.3, net: 0.1 }) },
  })

// Xorg matches extension names case-sensitively; `PRESENT` silently disabled
// presentation on every real X server.
await test('the presenter asks for the canonical Present extension name', () => {
  assert.equal(PRESENT_NAME, 'Present')
})

await test('fps 0 and an absent fps both mean the panel rate', () => {
  assert.equal(normalize_config({}).fps, 0)
  assert.equal(normalize_config({ fps: 0 }).fps, 0)
  assert.equal(normalize_config({ fps: 20 }).fps, 20)
  assert.equal(normalize_config({ fps: 144 }).fps, 144)
  assert.equal(normalize_config({ fps: 999 }).fps, 240)
  assert.equal(frame_interval_ms(0), 0, 'the panel rate is paced by Present completion')
  assert.ok(Math.abs(frame_interval_ms(120) - 8.333) < 0.01, 'an explicit fps keeps its interval')
})

await test('every frame presents the last sampled datapoint', async () => {
  const surface = counting_surface()
  const bar = await constant_bar(surface)
  await bar.update()
  assert.equal(await bar.frame(0), true, 'the first frame is drawn')
  assert.equal(await bar.frame(0.01), true, 'sample-and-hold draws between samples')
  assert.equal(await bar.frame(0.05), true, 'and after a new sample')
  assert.equal(surface.calls, 3, 'one compute pass per frame')
})

await test('a repeated status update still redraws the field', async () => {
  const surface = counting_surface()
  const bar = await constant_bar(surface)
  await bar.update()
  await bar.frame(0)
  bar.set_status({ title: 'xterm' })
  await bar.frame(0.05)
  bar.set_status({ title: 'xterm' })
  assert.equal(await bar.frame(0.06), true)
  assert.equal(surface.calls, 3)
})

await test('the bar ring is deeper than the popup ring', () => {
  assert.equal(RING_DEFAULT, 2, 'the popup keeps its two-slot ring')
  assert.equal(BAR_RING, 4, 'the bar buffers four frames')
})

await test('a slot is reusable only after its idle fence signals', () => {
  assert.equal(reusable({ presented: false }, 0n), true, 'a slot never presented is free')
  assert.equal(reusable({ presented: true }, 0n), false, 'a presented slot waits for the fence')
  assert.equal(reusable({ presented: true }, 1n), true, 'the signalled fence frees the slot')
  assert.equal(reusable({ presented: true }, null), true, 'a missing fence degrades to free')
})

await test('the bar presents Async without Copy', () => {
  assert.equal(BAR_PRESENT_OPTIONS, ASYNC)
  assert.equal(BAR_PRESENT_OPTIONS & COPY, 0, 'the bar never asks the server to copy')
  assert.equal(present_options(false), ASYNC)
  assert.equal(present_options(true), ASYNC | COPY, 'the popup can still request a copy')
})
