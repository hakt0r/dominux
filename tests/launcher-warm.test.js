// launcher warm — the resident loop: a toggle maps a pre-painted window, a run
// hides it again, and only `quit` or a dead server ends the process.

import { test, assert } from 'test:runner'
import { create_command } from '../src/launcher/command.js'
import { KEYVAL } from '../src/launcher/keys.js'
import { valid_actions, valid_objects } from '../src/launcher/model.js'
import { run_warm } from '../src/launcher/warm.js'

const app = valid_objects([
  { id: 'app:term', type: 'application', label: 'Terminal', payload: { exec: 'terminal' } },
  { id: 'app:files', type: 'application', label: 'Files', payload: { exec: 'files' } },
])
const verbs = valid_actions([{ id: 'open', label: 'Open', types: ['application'] }])

const fake_surface = (alive = true) => {
  const queue = []
  const calls = { presents: [], grabbed: 0, ungrabbed: 0, unmapped: 0, closed: 0 }
  const surface = {
    async present(frame, options = {}) {
      calls.presents.push(options)
      return true
    },
    async pump() {
      return queue.shift() ?? []
    },
    async grab() {
      calls.grabbed += 1
      return true
    },
    async ungrab() {
      calls.ungrabbed += 1
      return true
    },
    async unmap() {
      calls.unmapped += 1
      return true
    },
    alive: () => alive,
    async close() {
      calls.closed += 1
      return true
    },
  }
  return { surface, calls, queue }
}

const fake_control = () => {
  const verbs_in = []
  return {
    verbs: verbs_in,
    read: async () => verbs_in.shift() ?? null,
    close: async () => true,
  }
}

const drive = (overrides = {}) => {
  const command = create_command({ objects: app, actions: verbs })
  const fake = fake_surface()
  const control = fake_control()
  const views = []
  const painter = { paint: (view) => (views.push(view), view) }
  const performed = []
  let saved = 0
  let ticks = 0
  const promise = run_warm({
    command,
    surface: fake.surface,
    painter,
    control,
    perform: async (effect) => performed.push(effect),
    save: async () => {
      saved += 1
    },
    sleep: async () => {
      ticks += 1
    },
    should_stop: () => ticks > 3,
    ...overrides,
  })
  return { promise, fake, control, views, performed, saves: () => saved }
}

const key = (keyval, state = 0, text = '') => ({ type: 'key', keyval, state, text })

test('a hidden daemon maps a painted window on toggle and unmaps it again', async () => {
  const session = drive()
  session.control.verbs.push('toggle', 'toggle', 'quit')
  await session.promise
  assert.equal(session.fake.calls.presents.length, 1)
  assert.deepEqual(session.fake.calls.presents[0], { map: true })
  assert.equal(session.fake.calls.grabbed, 1)
  assert.equal(session.fake.calls.ungrabbed, 1)
  assert.equal(session.fake.calls.unmapped, 1)
  assert.equal(session.fake.calls.closed, 1)
})

test('a visible daemon paints before it maps, then grabs', async () => {
  const session = drive({ visible: true })
  session.control.verbs.push('quit')
  await session.promise
  assert.equal(session.fake.calls.presents.length, 1)
  assert.equal(session.fake.calls.grabbed, 1)
  assert.equal(session.views[0].panes[0].rows.length, 2)
})

test('enter runs the default verb, saves, and hides without exiting', async () => {
  const session = drive()
  session.fake.queue.push([key(0, 0, 'term')], [key(KEYVAL.RETURN)])
  session.control.verbs.push('toggle', null, 'quit')
  await session.promise
  assert.equal(session.performed.length, 1)
  assert.equal(session.performed[0].object.id, 'app:term')
  assert.equal(session.performed[0].action.id, 'open')
  assert.equal(session.saves(), 1)
  assert.equal(session.fake.calls.unmapped, 1)
})

test('escape hides and the launcher stays resident', async () => {
  const session = drive()
  session.fake.queue.push([key(KEYVAL.ESCAPE)])
  session.control.verbs.push('toggle', null, 'quit')
  await session.promise
  assert.equal(session.performed.length, 0)
  assert.equal(session.fake.calls.unmapped, 1)
  assert.equal(session.fake.calls.closed, 1)
})

test('a hidden daemon ignores a stale expose and repaints a visible one', async () => {
  const session = drive({ visible: true })
  session.fake.queue.push([{ type: 12 }])
  session.control.verbs.push(null, 'quit')
  await session.promise
  assert.equal(session.fake.calls.presents.length, 2)
})

test('a dead server ends the resident loop', async () => {
  const session = drive({ visible: true })
  session.fake.surface.alive = () => false
  await session.promise
  assert.equal(session.fake.calls.closed, 1)
})

test('a quiet daemon rescans its catalog and keeps the new command', async () => {
  let clock = 0
  let scans = 0
  let done = false
  const next = create_command({ objects: app, actions: verbs })
  const session = drive({
    now: () => (clock += 6 * 60 * 1000),
    should_stop: () => done,
    refresh: async () => {
      scans += 1
      done = true
      return next
    },
  })
  await session.promise
  assert.equal(scans, 1)
})

test('a failed rescan keeps the old command', async () => {
  let clock = 0
  let done = false
  const session = drive({
    now: () => (clock += 6 * 60 * 1000),
    should_stop: () => done,
    refresh: async () => {
      done = true
      return null
    },
  })
  await session.promise
  assert.equal(session.views.length, 0)
})

test('a changed display scale rebuilds the surface before the window is mapped', async () => {
  const command = create_command({ objects: app, actions: verbs })
  const first = fake_surface()
  const second = fake_surface()
  const control = fake_control()
  const painter = { paint: (view) => view }
  let ticks = 0
  let rebuilt = false
  const promise = run_warm({
    command,
    surface: first.surface,
    painter,
    control,
    perform: async () => true,
    save: async () => true,
    rebuild: async () => {
      if (rebuilt) return null
      rebuilt = true
      return { surface: second.surface, painter }
    },
    sleep: async () => {
      ticks += 1
    },
    should_stop: () => ticks > 2,
    now: () => ticks * 1000,
  })
  control.verbs.push('toggle', 'quit')
  await promise
  assert.equal(first.calls.closed, 1)
  assert.equal(first.calls.presents.length, 0)
  assert.equal(second.calls.presents.length, 1)
  assert.equal(second.calls.grabbed, 1)
})

test('an unchanged scale keeps the surface it already has', async () => {
  const session = drive({ rebuild: async () => null })
  session.control.verbs.push('toggle', 'quit')
  await session.promise
  assert.equal(session.fake.calls.closed, 1)
  assert.equal(session.fake.calls.presents.length, 1)
})
