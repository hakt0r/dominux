// launcher warm effects — settings save, control objects, command chaining and
// the --settings first-open path.

import { assert, test } from 'test:runner'
import { actions_for_objects } from '../src/launcher/actions.js'
import { create_command } from '../src/launcher/command.js'
import { normalize_config } from '../src/launcher/config.js'
import { KEYVAL } from '../src/launcher/keys.js'
import { create_object, valid_actions, valid_objects } from '../src/launcher/model.js'
import { system_objects } from '../src/launcher/system.js'
import { create_usage } from '../src/launcher/usage.js'
import { run_warm } from '../src/launcher/warm.js'

const fake_surface = () => {
  const batches = [], calls = { presents: [], unmapped: 0, closed: 0, grabbed: 0 }
  return {
    batches,
    calls,
    surface: {
      async present(frame, options = {}) {
        calls.presents.push({ frame, options })
        return true
      },
      async pump() {
        return batches.shift() ?? []
      },
      async grab() {
        calls.grabbed += 1
        return true
      },
      async ungrab() {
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
    },
  }
}
const fake_control = (verbs = []) => {
  const queue = [...verbs]
  return { read: async () => queue.shift() ?? null, close: async () => true }
}
const key = (keyval, text = '') => ({ type: 'key', keyval, state: 0, text })
const painter_of = (views) => ({ paint: (view) => (views.push(view), view) })
const SETTINGS = Object.freeze({
  config: normalize_config({
    maxRows: 11,
    sources: { desktop: false, path: false, hosts: false, files: false, media: false, collections: false, system: true },
  }),
  plugins: [],
})

test('saving the settings dialog calls configure and keeps the window open', async () => {
  const objects = system_objects(), actions = actions_for_objects(objects)
  const command = create_command({ objects, actions, settings: SETTINGS })
  const fake = fake_surface(), views = [], configured = []
  let unmapped_at_save = -1
  fake.batches.push([key(KEYVAL.END), key(KEYVAL.UP), key(KEYVAL.RETURN)])
  const run = run_warm({
    command,
    surface: fake.surface,
    painter: painter_of(views),
    control: fake_control(['settings', 'quit']),
    configure: async (config) => {
      configured.push(config)
      unmapped_at_save = fake.calls.unmapped
      return true
    },
    operate: async () => true,
    perform: async () => true,
    save: async () => true,
    sleep: async () => {},
    should_stop: () => false,
  })
  assert.equal(await run, true)
  assert.equal(configured.length, 1)
  assert.equal(configured[0].maxRows, 11)
  assert.ok(views.some((view) => view.dialog !== null && view.dialog !== undefined))
  const last = views[views.length - 1]
  assert.equal(last.dialog, null)
  assert.equal(unmapped_at_save, 0, 'saving never hides the launcher')
  assert.equal(fake.calls.unmapped, 1, 'only the final quit unmaps the window')
  assert.equal(fake.calls.closed, 1)
})

test('a control catalog object hides the launcher, saves usage and runs the verb', async () => {
  const objects = system_objects(), actions = actions_for_objects(objects)
  const usage = create_usage({ clock: () => 5 })
  const command = create_command({ objects, actions, usage })
  const fake = fake_surface()
  fake.batches.push([key(0, 'rebuild'), key(KEYVAL.RETURN)])
  const operated = []
  let saved = 0
  const run = run_warm({
    command,
    surface: fake.surface,
    painter: painter_of([]),
    control: fake_control(['toggle', 'quit']),
    operate: async (verb) => {
      operated.push(verb)
      return true
    },
    perform: async () => true,
    save: async () => {
      saved += 1
      return true
    },
    sleep: async () => {},
    should_stop: () => false,
  })
  assert.equal(await run, true)
  assert.deepEqual(operated, ['reindex'])
  assert.equal(saved, 1, 'the control effect persists the usage bump')
  assert.equal(usage.get('object:launcher:reindex').count, 1)
  assert.equal(fake.calls.unmapped, 1)
  assert.equal(fake.calls.closed, 1)
})

test('a catalog refresh while the settings dialog is open keeps the dialog and edits', async () => {
  const objects = system_objects(), actions = actions_for_objects(objects)
  const command = create_command({ objects, actions, settings: SETTINGS })
  const fake = fake_surface(), views = []
  const downs = Array.from({ length: 7 }, () => key(KEYVAL.DOWN))
  fake.batches.push([...downs, key(KEYVAL.BACKSPACE), key(KEYVAL.BACKSPACE), key(0x35, '5')])
  const next = create_command({
    objects: valid_objects([{ id: 'app:new', type: 'application', label: 'New App' }]),
    actions,
    settings: { config: normalize_config({ maxRows: 13 }), plugins: [] },
  })
  let refreshes = 0
  const run = run_warm({
    command,
    surface: fake.surface,
    painter: painter_of(views),
    control: fake_control(['settings', 'reindex', 'quit']),
    visible: true,
    reindex: async () => {
      refreshes += 1
      return next
    },
    perform: async () => true,
    save: async () => true,
    sleep: async () => {},
    should_stop: () => false,
  })
  assert.equal(await run, true)
  assert.equal(refreshes, 1)
  const dialog = command.view().dialog
  assert.ok(dialog !== null, 'the dialog survives a catalog refresh')
  assert.equal(dialog.rows.find((row) => row.key === 'maxRows').value, '5')
  assert.equal(command.source().settings.config.maxRows, 13)
  assert.ok(views.some((view) => view.dialog !== null && view.dialog !== undefined))
})

test('a one-shot launcher stays open when an action result chains', async () => {
  const file = create_object({ id: 'file:notes', type: 'file', label: 'notes.txt', payload: { path: '/tmp/notes.txt' } })
  const actions = valid_actions([
    { id: 'open', label: 'Open', types: ['file'] },
    { id: 'derive', label: 'Derive', types: ['file'], run: async () => ({}) },
  ])
  const command = create_command({ objects: [file], actions })
  const derived = create_object({ id: 'derived:x', type: 'file', label: 'Derived' })
  const fake = fake_surface(), views = []
  fake.batches.push([key(0, 'notes'), key(KEYVAL.TAB), key(0, 'derive'), key(KEYVAL.RETURN)])
  let ticks = 0
  const run = run_warm({
    command,
    surface: fake.surface,
    painter: painter_of(views),
    control: fake_control(['toggle']),
    perform: async () => derived,
    save: async () => true,
    sleep: async () => {
      ticks += 1
    },
    should_stop: () => ticks > 2,
    one_shot: true,
  })
  assert.equal(await run, true)
  assert.ok(ticks > 0, 'the loop kept running after the chained result')
  assert.deepEqual(command.view().panes[0].rows.map((row) => row.label), ['Derived'])
})

test('a plugin action result chains back into the first pane', async () => {
  const file = create_object({ id: 'file:notes', type: 'file', label: 'notes.txt', payload: { path: '/tmp/notes.txt' } })
  const actions = valid_actions([
    { id: 'open', label: 'Open', types: ['file'] },
    { id: 'derive', label: 'Derive', types: ['file'], run: async () => ({}) },
  ])
  const command = create_command({ objects: [file], actions })
  const derived = create_object({ id: 'derived:x', type: 'file', label: 'Derived' })
  const fake = fake_surface(), views = []
  fake.batches.push([key(0, 'notes'), key(KEYVAL.TAB), key(0, 'derive'), key(KEYVAL.RETURN)])
  let performed = 0
  const run = run_warm({
    command,
    surface: fake.surface,
    painter: painter_of(views),
    control: fake_control(['toggle', 'quit']),
    perform: async () => {
      performed += 1
      return derived
    },
    save: async () => true,
    sleep: async () => {},
    should_stop: () => false,
  })
  assert.equal(await run, true)
  assert.equal(performed, 1)
  const last = views[views.length - 1]
  assert.deepEqual(last.panes[0].rows.map((row) => row.label), ['Derived'])
  assert.ok(fake.calls.presents.some((entry) => entry.options.map === true))
  assert.equal(fake.calls.closed, 1)
})

test('the settings dialog can open on the very first show', async () => {
  const objects = system_objects(), actions = actions_for_objects(objects)
  const command = create_command({ objects, actions, settings: SETTINGS })
  const fake = fake_surface(), views = []
  const run = run_warm({
    command,
    surface: fake.surface,
    painter: painter_of(views),
    control: fake_control(['quit']),
    visible: true,
    settings_on_show: true,
    perform: async () => true,
    save: async () => true,
    sleep: async () => {},
    should_stop: () => false,
  })
  assert.equal(await run, true)
  assert.ok(views[0].dialog !== null && views[0].dialog !== undefined)
  assert.equal(views[0].dialog.title, 'Launcher settings')
})

test('the declared row limit caps the visible rows of a command with settings', () => {
  const objects = system_objects()
  const many = valid_actions([
    { id: 'open', label: 'Open', types: ['action'] },
    ...Array.from({ length: 20 }, (_, at) => ({ id: `a${at}`, label: `Action ${at}`, types: ['action'] })),
  ])
  const capped = create_command({ objects, actions: many, settings: { config: normalize_config({ maxRows: 3 }), plugins: [] } })
  assert.equal(capped.view().panes[0].rows.length, 3)
  const windowed = capped.view({ row_limit: 2 }).panes[0]
  assert.equal(windowed.rows.length, 2)
  assert.equal(windowed.offset, 0)
  capped.key({ type: 'select', index: objects.length - 1 })
  const capped_window = capped.view().panes[0]
  assert.equal(capped_window.rows.length, 3)
  assert.equal(capped_window.cursor, objects.length - 1)
  assert.equal(capped_window.offset, objects.length - 3)
  assert.equal(capped_window.rows[2].label, objects[objects.length - 1].label)
  const open = create_command({ objects, actions: many })
  assert.equal(open.view().panes[0].rows.length, objects.length)
})
