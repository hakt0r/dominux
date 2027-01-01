// server scale — the live display record: it is published at start-up, only
// republished when the watched display file changes, and never throws into the loop.

import { assert, test } from 'test:runner'
import { create_scale_control, current_scale } from '../src/server/scale.js'

const scale = (milli) => ({ milli, dpi: Math.round((milli * 96) / 1000), at: 1 })

const harness = ({ milli = 1000, wayland_error = false } = {}) => {
  const calls = { xsettings: [], wayland: [] }
  let file = scale(milli)
  const listeners = new Set()
  const source = {
    value: '',
    subscribe(fn) {
      listeners.add(fn)
      fn(source.value)
      return () => listeners.delete(fn)
    },
  }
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
    read: async () => file,
    watch: () => source,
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
    source,
    change: (next) => {
      file = typeof next === 'number' ? scale(next) : next
      source.value = `${typeof next === 'number' ? next : next.milli}`
      for (const fn of [...listeners]) fn(source.value)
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

test('the watch signal wakes the server loop on a display-file change', async () => {
  const h = harness()
  await h.control.start()
  assert.equal(h.state.scaleWake, h.source, 'the watched file signal is exposed for the loop wake')
  assert.equal(await h.control.tick(), null, 'no change notification means no read')
  assert.deepEqual(h.calls.xsettings, [1000])
})

test('an unchanged file notification does not republish', async () => {
  const h = harness()
  await h.control.start()
  h.change(1000)
  assert.equal(await h.control.tick(), null)
  assert.deepEqual(h.calls.xsettings, [1000])
})

test('a changed file is published once and then settles', async () => {
  const h = harness()
  await h.control.start()
  h.change(1800)
  const outcome = await h.control.tick()
  assert.equal(outcome.scale.milli, 1800)
  assert.deepEqual(h.calls.xsettings, [1000, 1800])
  assert.deepEqual(h.calls.wayland, [1000, 1800])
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

test('a per-output scale change republishes even when the global milli is unchanged', async () => {
  const h = harness()
  await h.control.start()
  h.change({ ...scale(1000), outputs: { 'DP-1': 1500 }, fallback: 1000 })
  const outcome = await h.control.tick()
  assert.ok(outcome !== null, 'the file content changed')
  assert.deepEqual(h.state.scale.outputs, { 'DP-1': 1500 })
  assert.equal(h.state.scale.fallback, 1000)
  assert.deepEqual(h.calls.wayland, [1000, 1000])
  assert.equal(await h.control.tick(), null, 'the same output map settles')
})

test('magnify keeps clients at 1x while displayScale keeps the configured outputs', async () => {
  const h = harness()
  h.state.view = { active: true }
  h.change({ ...scale(1500), outputs: { 'DP-1': 2000 }, fallback: 1250 })
  await h.control.start()
  assert.equal(h.state.scale.milli, 1000, 'clients are told 1x in magnify')
  assert.equal(h.state.scale.outputs, undefined)
  assert.equal(h.state.displayScale.milli, 1500)
  assert.deepEqual(h.state.displayScale.outputs, { 'DP-1': 2000 })
})
