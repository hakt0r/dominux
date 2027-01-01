import { assert, test } from 'test:runner'
import { actions_for_objects } from '../src/launcher/actions.js'
import { create_command } from '../src/launcher/command.js'
import { config_path, normalize_config, sample_config, usage_path } from '../src/launcher/config.js'
import { KEYVAL } from '../src/launcher/keys.js'
import { load_catalog } from '../src/launcher/load.js'
import { create_object, valid_actions, valid_objects } from '../src/launcher/model.js'
import { parse, request_reindex, resolve_browse, run_surface, run_ui, view_height } from '../src/launcher/main.js'
import { system_objects } from '../src/launcher/system.js'
import { create_usage } from '../src/launcher/usage.js'
import {
  app,
  env_of,
  fake_popup,
  fake_read,
  fake_surface,
  folder,
  key,
  objects,
  paint_frames,
  pane,
  ui,
  verbs,
} from './launcher-main-helpers.js'
test('a dismiss message from the page closes too', async () => {
  const session = ui([{ type: 'dismiss' }])
  assert.equal(await session.run, true)
  assert.equal(session.performed.length, 0)
  assert.equal(session.fake.seen.closed, 1)
})
test('a click selects a row and a double click runs it', async () => {
  const session = ui([key(0, 0, 'term'), { type: 'select', index: 0 }, { type: 'run' }])
  assert.equal(await session.run, true)
  assert.equal(session.performed[0].object.id, 'app:term')
})
test('a burst of typed keys is applied in order and pushed to the popup once', async () => {
  const command = create_command({ objects: app, actions: verbs })
  const fake = fake_popup([
    key(0, 0, 't'),
    key(0, 0, 'e'),
    key(0, 0, 'r'),
    key(KEYVAL.RETURN),
  ])
  const performed = []
  const run = run_ui({
    command,
    config: {},
    popup: fake.popup,
    perform: async (effect) => performed.push(effect),
    save: async () => {},
    sleep: async () => {},
  })
  assert.equal(await run, true)
  assert.equal(performed.length, 1)
  assert.equal(performed[0].object.id, 'app:term')
  assert.equal(fake.seen.scripts.length, 1, 'the burst produced one view push')
  assert.ok(fake.seen.scripts[0].includes('ter'))
})

test('without eval the view is pushed by reloading the document', async () => {
  const session = ui([key(0, 0, 'term'), key(KEYVAL.ESCAPE)])
  session.fake.seen.eval_ok = false
  assert.equal(await session.run, true)
  assert.ok(session.fake.seen.documents.length >= 2)
})
test('a stale catalog refresh is pushed into the open popup without blocking it', async () => {
  let release = null
  const pending = new Promise((resolve) => {
    release = resolve
  })
  const refreshed = create_command({ objects: [], actions: verbs })
  const session = ui([{ type: 'dismiss' }], {
    refresh_now: true,
    refresh: async () => pending,
  })
  assert.equal(await session.run, true)
  assert.ok(session.fake.seen.opened.document.includes('dominux launcher'))
  release(refreshed)
})

test('a popup catalog refresh while the dialog is open keeps the dialog and edits', async () => {
  const objects = system_objects(), actions = actions_for_objects(objects)
  const command = create_command({
    objects,
    actions,
    settings: { config: normalize_config({ maxRows: 11 }), plugins: [] },
  })
  command.key({ type: 'query', text: 'settings' })
  command.key({ type: 'run' })
  const max_index = command.view().dialog.rows.findIndex((row) => row.key === 'maxRows')
  command.key({ type: 'select', index: max_index })
  command.key({ type: 'query', text: '7' })
  const next = create_command({
    objects: valid_objects([{ id: 'app:new', type: 'application', label: 'New App' }]),
    actions,
    settings: { config: normalize_config({ maxRows: 5 }), plugins: [] },
  })
  const pushed = []
  const handle = {
    async eval(script) {
      pushed.push(script)
      return true
    },
    async update() {
      return true
    },
    async poll() {
      return pushed.length === 0 ? null : { type: 'dismiss' }
    },
    async alive() {
      return true
    },
    async grab() {
      return true
    },
    async close() {
      return true
    },
  }
  const result = await run_ui({
    command,
    config: normalize_config({}),
    popup: { open: async () => handle },
    refresh: async () => next,
    refresh_initial: true,
    perform: async () => true,
    save: async () => true,
    sleep: async () => {},
  })
  assert.equal(result, true)
  assert.equal(pushed.length, 1)
  assert.ok(pushed[0].includes('"title":"Launcher settings"'))
  assert.ok(pushed[0].includes('"value":"7"'))
  const dialog = command.view().dialog
  assert.ok(dialog !== null)
  assert.equal(dialog.rows[max_index].value, '7')
  assert.equal(command.source().settings.config.maxRows, 5)
})

test('a system control action in the popup saves usage before operating', async () => {
  const objects = system_objects(), actions = actions_for_objects(objects)
  const usage = create_usage({ clock: () => 5 })
  const command = create_command({ objects, actions, usage })
  const fake = fake_popup([key(0, 0, 'rebuild'), key(KEYVAL.RETURN)])
  const operated = []
  let saved = 0
  const result = await run_ui({
    command,
    config: {},
    popup: fake.popup,
    operate: async (verb) => {
      operated.push(verb)
      return true
    },
    perform: async () => true,
    save: async () => {
      saved += 1
    },
    sleep: async () => {},
  })
  assert.equal(result, true)
  assert.equal(saved, 1, 'the control effect persists the usage bump')
  assert.equal(usage.get('object:launcher:reindex').count, 1)
  assert.deepEqual(operated, ['reindex'])
})

test('a popup that cannot open is reported, not thrown', async () => {
  const popup = { open: async () => null }
  const command = create_command({ objects: app, actions: verbs })
  assert.equal(await run_ui({ command, config: {}, popup, sleep: async () => {} }), false)
})

test('a refused popup modal grab closes the popup instead of leaving it non-modal', async () => {
  const seen = { grabs: [], closed: 0 }
  const handle = {
    async eval() { return true },
    async update() { return true },
    async poll() { return null },
    async alive() { return true },
    async grab(enable) {
      seen.grabs.push(enable)
      return enable !== true
    },
    async close() {
      seen.closed += 1
      return true
    },
  }
  const popup = { open: async () => handle }
  const command = create_command({ objects: app, actions: verbs })
  assert.equal(await run_ui({ command, config: {}, popup, sleep: async () => {} }), false)
  assert.deepEqual(seen.grabs, [true, false], 'the refused grab is rolled back')
  assert.equal(seen.closed, 1, 'the popup is closed instead of left half-visible')
})

test('closing the popup releases its modal grab before close on every exit path', async () => {
  const session = ui([{ type: 'dismiss' }])
  assert.equal(await session.run, true)
  assert.deepEqual(session.fake.seen.grabs, [true, false])
  assert.equal(session.fake.seen.closed, 1)
})
test('a stop signal closes the window', async () => {
  const session = ui([], { should_stop: () => true })
  assert.equal(await session.run, true)
  assert.equal(session.fake.seen.closed, 1)
})
test('the native surface runs a command straight from key events', async () => {
  const command = create_command({ objects: app, actions: verbs })
  const fake = fake_surface([key(0, 0, 'term'), key(KEYVAL.RETURN)])
  const paint = paint_frames()
  const performed = []
  const result = await run_surface({
    command,
    surface: fake.surface,
    painter: paint.painter,
    perform: async (effect) => performed.push(effect),
    save: async () => {},
    sleep: async () => {},
  })
  assert.equal(result, true)
  assert.equal(performed[0].object.id, 'app:term')
  assert.ok(fake.frames.length >= 2)
  assert.ok(paint.views.length >= 2)
})
test('the native surface repaints on expose and closes on escape', async () => {
  const command = create_command({ objects: app, actions: verbs })
  const fake = fake_surface([{ type: 12 }, key(KEYVAL.ESCAPE)])
  const paint = paint_frames()
  const performed = []
  await run_surface({
    command,
    surface: fake.surface,
    painter: paint.painter,
    perform: async (effect) => performed.push(effect),
    sleep: async () => {},
  })
  assert.equal(performed.length, 0)
  assert.equal(paint.views.length, 2)
})
test('the native surface ignores keys it does not map', async () => {
  const command = create_command({ objects: app, actions: verbs })
  const fake = fake_surface([key(0x63, 4, 'c'), key(KEYVAL.ESCAPE)])
  const paint = paint_frames()
  await run_surface({ command, surface: fake.surface, painter: paint.painter, sleep: async () => {} })
  assert.equal(paint.views.length, 1)
})
test('a folder resolves into its children, folders first', async () => {
  const scoped = await resolve_browse({ object: folder }, { read: fake_read })
  assert.equal(scoped.parent, folder)
  assert.deepEqual(scoped.objects.map((object) => object.label), ['sub', 'a.txt'])
  assert.deepEqual(scoped.objects.map((object) => object.type), ['folder', 'file'])
  assert.equal(await resolve_browse({ object: create_object({ id: 'x', type: 'folder' }) }, { read: fake_read }), null)
})
test('a collection resolves its paths and stats them for folders', async () => {
  const collection = create_object({
    id: 'collection:work',
    type: 'collection',
    label: 'Work',
    payload: { paths: ['/tmp/docs', '/tmp/a.txt'] },
  })
  const inspect = async (path) => ({ is_dir: path === '/tmp/docs' })
  const scoped = await resolve_browse({ object: collection }, { read: fake_read, inspect })
  assert.deepEqual(scoped.objects.map((object) => object.label), ['docs', 'a.txt'])
  assert.deepEqual(scoped.objects.map((object) => object.type), ['folder', 'file'])
})
test('a browse effect scopes the native surface without closing it', async () => {
  const command = create_command({ objects: [folder], actions: verbs })
  const fake = fake_surface([key(KEYVAL.RETURN), key(KEYVAL.ESCAPE)])
  const paint = paint_frames()
  let resolved = 0
  const result = await run_surface({
    command,
    surface: fake.surface,
    painter: paint.painter,
    browse: async () => {
      resolved += 1
      return resolve_browse({ object: folder }, { read: fake_read })
    },
    sleep: async () => {},
  })
  assert.equal(result, true)
  assert.equal(resolved, 1)
  assert.equal(command.view().scope, 1)
  assert.deepEqual(
    paint.views[paint.views.length - 1].panes[0].rows.map((row) => row.label),
    ['..', 'sub', 'a.txt'],
  )
})
test('a browse effect pushes a fresh document to the webkit popup', async () => {
  const command = create_command({ objects: [folder], actions: verbs })
  const fake = fake_popup([key(0, 0, 'docs'), key(KEYVAL.RETURN), { type: 'dismiss' }])
  const run = run_ui({
    command,
    config: {},
    popup: fake.popup,
    browse: async () => resolve_browse({ object: folder }, { read: fake_read }),
    sleep: async () => {},
  })
  assert.equal(await run, true)
  assert.equal(fake.seen.scripts.length, 2)
  assert.ok(fake.seen.scripts[1].includes('".."'))
  assert.equal(fake.seen.closed, 1)
})
test('--reindex asks a live resident launcher and scans nothing', async () => {
  const sent = []
  let scans = 0
  const outcome = await request_reindex({
    flags: { display: ':0' },
    config: {},
    send: async (path, verb) => {
      sent.push([path, verb])
      return true
    },
    scan: async () => {
      scans += 1
      return {}
    },
  })
  assert.equal(outcome, 'resident')
  assert.equal(scans, 0)
  assert.equal(sent.length, 1)
  assert.equal(sent[0][1], 'reindex')
  assert.ok(sent[0][0].endsWith('launcher-X0'))
})
test('--reindex scans and exits when no launcher is resident', async () => {
  let scans = 0
  const scanned = await request_reindex({
    flags: { display: ':7' },
    config: {},
    send: async () => false,
    scan: async () => {
      scans += 1
      return { objects: [] }
    },
  })
  assert.equal(scanned, 'scanned')
  assert.equal(scans, 1)
  const failed = await request_reindex({ flags: {}, send: async () => false, scan: async () => null })
  assert.equal(failed, 'failed')
})
