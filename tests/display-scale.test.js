// server scale — the live display record: it is published at start-up, only
// republished when the file actually changes, and never throws into the loop.

import { test, assert } from 'test:runner'
import { create_scale_control, current_scale } from '../src/server/scale.js'

const scale = (milli) => ({ milli, dpi: Math.round((milli * 96) / 1000), at: 1 })

const harness = ({ milli = 1000, wayland_error = false } = {}) => {
  const calls = { xsettings: [], wayland: [] }
  let file = scale(milli)
  let clock = 0
  const state = {
    xsettings: {
      apply(value) {
        calls.xsettings.push(value.milli)
        return true
      },
    },
  }
  const control = create_scale_control({
    state,
    path: '/run/x/display.json',
    now: () => clock,
    read: async () => file,
    wayland: async (target) => {
      calls.wayland.push(target.scale.milli)
      if (wayland_error) throw new Error('no host')
      return 2
    },
  })
  return {
    control,
    state,
    calls,
    advance: (ms) => {
      clock += ms
    },
    change: (next) => {
      file = scale(next)
    },
  }
}

test('start-up publishes the recorded scale to both worlds', async () => {
  const h = harness({ milli: 1500 })
  const outcome = await h.control.start()
  assert.equal(outcome.scale.milli, 1500)
  assert.equal(outcome.applied, true)
  assert.equal(outcome.surfaces, 2)
  assert.deepEqual(h.calls.xsettings, [1500])
  assert.deepEqual(h.calls.wayland, [1500])
  assert.equal(h.state.scale.milli, 1500)
})

test('a tick inside the window does nothing and the clock is not advanced', async () => {
  const h = harness()
  await h.control.start()
  assert.equal(await h.control.tick(), null)
  assert.deepEqual(h.calls.xsettings, [1000])
})

test('an unchanged file is not republished after the window passes', async () => {
  const h = harness()
  await h.control.start()
  h.advance(5000)
  assert.equal(await h.control.tick(), null)
  assert.deepEqual(h.calls.xsettings, [1000])
})

test('a changed file is published once and then settles', async () => {
  const h = harness()
  await h.control.start()
  h.change(1800)
  h.advance(5000)
  const outcome = await h.control.tick()
  assert.equal(outcome.scale.milli, 1800)
  assert.deepEqual(h.calls.xsettings, [1000, 1800])
  assert.deepEqual(h.calls.wayland, [1000, 1800])
  h.advance(5000)
  assert.equal(await h.control.tick(), null)
})

test('a broken wayland host does not break the scale change', async () => {
  const h = harness({ wayland_error: true })
  const outcome = await h.control.start()
  assert.equal(outcome.scale.milli, 1000)
  assert.equal(outcome.surfaces, 0)
  assert.equal(outcome.applied, true)
})

test('missing xsettings support is not fatal either', async () => {
  const h = harness()
  delete h.state.xsettings
  const outcome = await h.control.start()
  assert.equal(outcome.applied, false)
  assert.equal(outcome.scale.milli, 1000)
})

test('current_scale defaults to 1x for a state that never saw a display file', () => {
  assert.equal(current_scale({}).milli, 1000)
  assert.equal(current_scale({ scale: scale(1250) }).milli, 1250)
})
