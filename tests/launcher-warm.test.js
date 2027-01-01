// launcher warm — the resident loop: a toggle maps a pre-painted window, a run
// hides it again, and only `quit` or a dead server ends the process.

import { assert, test } from 'test:runner'
import { create_command } from '../src/launcher/command.js'
import { KEYVAL } from '../src/launcher/keys.js'
import { create_object, valid_actions, valid_objects } from '../src/launcher/model.js'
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

test('a hidden daemon prewarms a frame and reuses it for the first mapped show', async () => {
  const session = drive({ prewarm: true })
  session.control.verbs.push('toggle', 'quit')
  await session.promise
  assert.equal(session.fake.calls.presents.length, 2)
  assert.deepEqual(session.fake.calls.presents[0], {})
  assert.deepEqual(session.fake.calls.presents[1], { map: true })
  assert.equal(session.views.length, 1, 'the prewarmed frame is mapped without repainting')
  assert.equal(session.fake.calls.grabbed, 1)
})

test('the first show inside the known scale window does not probe the display', async () => {
  let probes = 0
  const session = drive({
    rebuild: async () => {
      probes += 1
      return null
    },
    now: () => 0,
  })
  session.control.verbs.push('toggle', 'quit')
  await session.promise
  assert.equal(probes, 0)
  assert.equal(session.fake.calls.presents.length, 1)
})

test('a stale catalog refresh starts in the background after the first show', async () => {
  let release = null
  let scans = 0
  const pending = new Promise((resolve) => {
    release = resolve
  })
  const session = drive({
    visible: true,
    refresh_now: true,
    refresh: async () => {
      scans += 1
      return pending
    },
  })
  session.control.verbs.push('quit')
  await session.promise
  assert.equal(scans, 1)
  assert.equal(session.fake.calls.presents.length, 1)
  assert.equal(session.views.length, 1)
  release(null)
})

test('a background catalog refresh repaints a visible launcher when it lands', async () => {
  const session = drive({
    visible: true,
    refresh_now: true,
    refresh: async () => create_command({ objects: [], actions: verbs }),
  })
  session.control.verbs.push(null, 'quit')
  await session.promise
  assert.ok(session.views.length >= 2)
})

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
  assert.equal(session.fake.calls.ungrabbed, 1)
  assert.equal(session.fake.calls.unmapped, 1)
})

test('escape hides and the launcher stays resident', async () => {
  const session = drive()
  session.fake.queue.push([key(KEYVAL.ESCAPE)])
  session.control.verbs.push('toggle', null, 'quit')
  await session.promise
  assert.equal(session.performed.length, 0)
  assert.equal(session.fake.calls.ungrabbed, 1)
  assert.equal(session.fake.calls.unmapped, 1)
  assert.equal(session.fake.calls.closed, 1)
})

test('pointer motion and clicks outside do not release a visible launcher grab', async () => {
  const session = drive()
  session.fake.queue.push([{ type: 6, x: -40, y: -40 }, { type: 4, button: 1 }, { type: 5, button: 1 }])
  session.control.verbs.push('toggle', null, 'quit')
  await session.promise
  assert.equal(session.performed.length, 0)
  assert.equal(session.views.length, 1, 'pointer motion does not repaint or dismiss the launcher')
  assert.equal(session.fake.calls.grabbed, 1)
  assert.equal(session.fake.calls.ungrabbed, 1, 'only the final hide releases the grab')
  assert.equal(session.fake.calls.unmapped, 1)
})

test('pointer motion outside keeps keyboard input with the launcher', async () => {
  const session = drive()
  session.fake.queue.push([{ type: 6, x: -120, y: -120 }, key(0, 0, 'term')], [key(KEYVAL.RETURN)])
  session.control.verbs.push('toggle', null, 'quit')
  await session.promise
  assert.equal(session.performed.length, 1, 'the launcher still ran the typed command')
  assert.equal(session.performed[0].object.id, 'app:term')
  assert.equal(session.fake.calls.grabbed, 1)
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

test('the show path paints once and never touches the scanner', async () => {
  const command = create_command({ objects: app, actions: verbs })
  const fake = fake_surface()
  const control = fake_control()
  const views = []
  let scans = 0
  let ticks = 0
  const promise = run_warm({
    command,
    surface: fake.surface,
    painter: { paint: (view) => (views.push(view), view) },
    control,
    perform: async () => true,
    save: async () => true,
    refresh: async () => {
      scans += 1
      return null
    },
    sleep: async () => {
      ticks += 1
    },
    should_stop: () => ticks > 2,
    now: () => 0,
  })
  control.verbs.push('toggle', 'quit')
  await promise
  assert.equal(scans, 0)
  assert.equal(views.length, 1)
  assert.equal(fake.calls.presents.length, 1)
})

test('the reindex verb scans in the background, repaints and stays resident', async () => {
  const marks = []
  let scans = 0
  const session = drive({
    visible: true,
    trace: (label) => marks.push(label),
    reindex: async () => {
      scans += 1
      return create_command({ objects: app, actions: verbs })
    },
  })
  session.control.verbs.push('reindex', null, null, 'quit')
  await session.promise
  assert.equal(scans, 1)
  assert.ok(marks.includes('reindex'))
  assert.ok(session.views.length >= 2)
})

test('the periodic rescan uses the cheap refresh, not a forced reindex', async () => {
  let clock = 0
  let refreshed = 0
  let forced = 0
  let done = false
  const session = drive({
    now: () => (clock += 6 * 60 * 1000),
    refresh: async () => {
      refreshed += 1
      done = true
      return create_command({ objects: app, actions: verbs })
    },
    reindex: async () => {
      forced += 1
      return null
    },
    should_stop: () => done,
  })
  await session.promise
  assert.equal(refreshed, 1)
  assert.equal(forced, 0)
})

test('a browse effect swaps in the folder children and repaints', async () => {
  const folder = create_object({
    id: 'folder:/tmp/docs',
    type: 'folder',
    label: 'Docs',
    payload: { path: '/tmp/docs' },
  })
  const child = create_object({ id: 'file:/tmp/docs/a.txt', type: 'file', label: 'a.txt' })
  const command = create_command({ objects: [folder], actions: verbs })
  const fake = fake_surface()
  const control = fake_control()
  const views = []
  let ticks = 0
  const promise = run_warm({
    command,
    surface: fake.surface,
    painter: { paint: (view) => (views.push(view), view) },
    control,
    perform: async () => true,
    save: async () => true,
    browse: async () => ({ parent: folder, objects: [child] }),
    sleep: async () => {
      ticks += 1
    },
    should_stop: () => ticks > 2,
    now: () => 0,
  })
  fake.queue.push([key(KEYVAL.RETURN)], [key(KEYVAL.ESCAPE)])
  control.verbs.push('toggle')
  await promise
  assert.deepEqual(
    views[views.length - 1].panes[0].rows.map((row) => row.label),
    ['..', 'a.txt'],
  )
  assert.equal(fake.calls.unmapped, 1)
})

test('a batch of key events paints one frame, not one per key', async () => {
  const command = create_command({ objects: app, actions: verbs })
  const fake = fake_surface()
  const control = fake_control()
  const views = []
  let ticks = 0
  const promise = run_warm({
    command,
    surface: fake.surface,
    painter: { paint: (view) => (views.push(view), view) },
    control,
    perform: async () => true,
    save: async () => true,
    sleep: async () => {
      ticks += 1
    },
    should_stop: () => ticks > 1,
    now: () => 0,
  })
  fake.queue.push([key(0, 0, 'a'), key(0, 0, 'b'), key(0, 0, 'c')])
  control.verbs.push('toggle')
  await promise
  assert.equal(views.length, 2, 'one show paint and one coalesced paint')
  assert.equal(views[1].panes[0].query, 'abc')
})

test('a visible loop waits on the X descriptor instead of sleeping', async () => {
  const command = create_command({ objects: app, actions: verbs })
  const fake = fake_surface()
  const waits = []
  fake.surface.wait = async (ms) => {
    waits.push(ms)
    return true
  }
  const control = fake_control()
  let sleeps = 0
  const promise = run_warm({
    command,
    surface: fake.surface,
    painter: { paint: (view) => view },
    control,
    perform: async () => true,
    save: async () => true,
    visible: true,
    sleep: async () => {
      sleeps += 1
    },
    should_stop: () => waits.length > 0,
    now: () => 0,
  })
  await promise
  assert.equal(waits.length, 1)
  assert.equal(waits[0], undefined, 'a visible launcher waits indefinitely for input')
  assert.equal(sleeps, 0)
})

test('a hidden daemon with the hotkey grab maps on a Super+d key event', async () => {
  const session = drive({ hotkey: true })
  session.fake.queue.push([key(0x64, 0x40, 'd')])
  await session.promise
  assert.equal(session.fake.calls.presents.length, 1)
  assert.deepEqual(session.fake.calls.presents[0], { map: true })
  assert.equal(session.fake.calls.grabbed, 1)
})

test('a held or repeated hotkey in one batch toggles once', async () => {
  const session = drive({ hotkey: true })
  session.fake.queue.push([key(0x64, 0x40, 'd'), key(0x64, 0x40, 'd')])
  await session.promise
  assert.equal(session.fake.calls.presents.length, 1)
  assert.equal(session.fake.calls.grabbed, 1)
})

test('Super+d closes a visible launcher without quitting the daemon', async () => {
  const session = drive()
  session.fake.queue.push([key(0x64, 0x40, 'd')])
  session.control.verbs.push('toggle', null, 'quit')
  await session.promise
  assert.equal(session.performed.length, 0)
  assert.equal(session.fake.calls.unmapped, 1)
  assert.equal(session.fake.calls.closed, 1)
})

const grab_surface = (grab_results) => {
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
      return grab_results.shift() ?? true
    },
    async ungrab() {
      calls.ungrabbed += 1
      return true
    },
    async unmap() {
      calls.unmapped += 1
      return true
    },
    alive: () => true,
    async close() {
      calls.closed += 1
      return true
    },
  }
  return { surface, calls, queue }
}

test('a refused grab unmaps the window instead of leaving it non-modal', async () => {
  const command = create_command({ objects: app, actions: verbs })
  const fake = grab_surface([false])
  const control = fake_control()
  await run_warm({
    command,
    surface: fake.surface,
    painter: { paint: (view) => view },
    control,
    perform: async () => true,
    save: async () => true,
    visible: true,
    one_shot: true,
    sleep: async () => {},
    should_stop: () => false,
    now: () => 0,
  })
  assert.equal(fake.calls.presents.length, 1)
  assert.equal(fake.calls.grabbed, 1)
  assert.equal(fake.calls.ungrabbed, 1)
  assert.equal(fake.calls.unmapped, 1)
  assert.equal(fake.calls.closed, 1)
})

test('a hidden daemon retries show after a refused grab', async () => {
  const command = create_command({ objects: app, actions: verbs })
  const fake = grab_surface([false, true])
  const control = fake_control()
  let ticks = 0
  control.verbs.push('toggle', 'toggle', 'quit')
  await run_warm({
    command,
    surface: fake.surface,
    painter: { paint: (view) => view },
    control,
    perform: async () => true,
    save: async () => true,
    sleep: async () => {
      ticks += 1
    },
    should_stop: () => ticks > 4,
    now: () => 0,
  })
  assert.equal(fake.calls.presents.length, 2)
  assert.equal(fake.calls.grabbed, 2)
  assert.equal(fake.calls.ungrabbed, 2, 'the refused show and the final quit both release')
  assert.equal(fake.calls.unmapped, 2)
  assert.equal(fake.calls.closed, 1)
})

test('quitting while visible releases the grab and unmaps before closing', async () => {
  const command = create_command({ objects: app, actions: verbs })
  const fake = fake_surface()
  const control = fake_control()
  control.verbs.push('quit')
  await run_warm({
    command,
    surface: fake.surface,
    painter: { paint: (view) => view },
    control,
    perform: async () => true,
    save: async () => true,
    visible: true,
    sleep: async () => {},
    should_stop: () => false,
    now: () => 0,
  })
  assert.equal(fake.calls.grabbed, 1)
  assert.equal(fake.calls.ungrabbed, 1)
  assert.equal(fake.calls.unmapped, 1)
  assert.equal(fake.calls.closed, 1)
})

test('a one-shot toggle launcher exits once hidden instead of staying resident', async () => {
  const command = create_command({ objects: app, actions: verbs })
  const fake = fake_surface()
  const control = fake_control()
  let wakes = 0
  control.verbs.push('hide')
  await run_warm({
    command,
    surface: fake.surface,
    painter: { paint: (view) => view },
    control,
    perform: async () => true,
    save: async () => true,
    visible: true,
    one_shot: true,
    sleep: async () => {
      wakes += 1
    },
    should_stop: () => wakes > 20,
    now: () => 0,
  })
  assert.ok(wakes <= 1, 'the hidden one-shot launcher does not keep looping')
  assert.equal(fake.calls.closed, 1)
})

test('a hidden hotkey daemon blocks on the X descriptor until the true rescan deadline', async () => {
  const command = create_command({ objects: app, actions: verbs })
  const fake = fake_surface()
  const waits = []
  fake.surface.wait = async (ms) => {
    waits.push(ms)
    return false
  }
  const control = {
    read: async () => null,
    close: async () => true,
  }
  await run_warm({
    command,
    surface: fake.surface,
    painter: { paint: (view) => view },
    control,
    perform: async () => true,
    save: async () => true,
    hotkey: true,
    sleep: async () => {},
    should_stop: () => waits.length > 0,
    now: () => 0,
  })
  assert.deepEqual(waits, [5 * 60 * 1000])
})

test('a hidden loop waits on the X descriptor and control file without a fixed poll interval', async () => {
  const command = create_command({ objects: app, actions: verbs })
  const fake = fake_surface()
  const surface_waits = []
  const control_waits = []
  fake.surface.wait = async (ms) => {
    surface_waits.push(ms)
    return true
  }
  const control = {
    read: async () => null,
    close: async () => true,
    wait: async (ms) => {
      control_waits.push(ms)
      return true
    },
  }
  let sleeps = 0
  const promise = run_warm({
    command,
    surface: fake.surface,
    painter: { paint: (view) => view },
    control,
    perform: async () => true,
    save: async () => true,
    sleep: async () => {
      sleeps += 1
    },
    should_stop: () => surface_waits.length > 0,
    now: () => 0,
  })
  await promise
  assert.equal(surface_waits.length, 1)
  assert.equal(surface_waits[0], 5 * 60 * 1000)
  assert.equal(control_waits.length, 1, 'control changes wake the same wait')
  assert.equal(control_waits[0], 5 * 60 * 1000)
  assert.equal(sleeps, 0)
})
