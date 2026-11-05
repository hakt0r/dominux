// launcher main — config normalisation, argv parsing and the source wiring.

import { test, assert } from 'test:runner'
import { create_command } from '../src/launcher/command.js'
import { config_path, normalize_config, sample_config, usage_path } from '../src/launcher/config.js'
import { KEYVAL } from '../src/launcher/keys.js'
import { load_catalog } from '../src/launcher/load.js'
import { create_object, valid_actions, valid_objects } from '../src/launcher/model.js'
import { parse, request_reindex, resolve_browse, run_surface, run_ui, view_height } from '../src/launcher/main.js'

const env_of = (table) => (key) => table[key]

test('XDG paths honour the environment and a config override', () => {
  const read = env_of({ HOME: '/home/u', XDG_CONFIG_HOME: '/c', XDG_STATE_HOME: '/s' })
  assert.equal(config_path(null, read), '/c/dominux/launcher.json')
  assert.equal(usage_path(read), '/s/dominux/launcher-usage.json')
  assert.equal(config_path('/tmp/l.json', read), '/tmp/l.json')
  assert.equal(config_path(null, env_of({ HOME: '/home/u' })), '/home/u/.config/dominux/launcher.json')
})

test('config defaults enable every source and clamp the row count', () => {
  const config = normalize_config({})
  assert.deepEqual(config.sources, {
    desktop: true,
    path: true,
    hosts: true,
    files: true,
    media: true,
    collections: true,
  })
  assert.deepEqual(config.terminal, ['xterm'])
  assert.equal(config.desktopEnv, null)
  assert.equal(config.maxRows, 9)
  assert.deepEqual(config.files, { depth: 4, limit: 4000 })
  assert.equal(config.mediaDirs, null)
  assert.ok(Object.isFrozen(config))
  assert.equal(normalize_config({ maxRows: 1 }).maxRows, 3)
  assert.equal(normalize_config({ maxRows: 999 }).maxRows, 40)
  assert.equal(normalize_config({ maxRows: 'nope' }).maxRows, 9)
})

test('the file walk knobs clamp and mediaDirs is a list or null', () => {
  assert.deepEqual(normalize_config({ files: { depth: 2, limit: 50 } }).files, { depth: 2, limit: 50 })
  assert.deepEqual(normalize_config({ files: { depth: 0, limit: 0 } }).files, { depth: 0, limit: 1 })
  assert.deepEqual(normalize_config({ files: { depth: 99, limit: 99999 } }).files, { depth: 8, limit: 20000 })
  assert.deepEqual(normalize_config({ mediaDirs: ['/m', ''] }).mediaDirs, ['/m'])
  assert.equal(normalize_config({ mediaDirs: 'nope' }).mediaDirs, null)
})

test('a source can be switched off by the file or by a flag', () => {
  assert.equal(normalize_config({ sources: { path: false } }).sources.path, false)
  assert.equal(normalize_config({ sources: { path: false } }, { sources: { path: true } }).sources.path, true)
  assert.equal(normalize_config({}, { sources: { desktop: false } }).sources.desktop, false)
})

test('terminal and desktopEnv accept lists and reject junk', () => {
  assert.deepEqual(normalize_config({ terminal: ['foot', '-e'] }).terminal, ['foot', '-e'])
  assert.deepEqual(normalize_config({ terminal: [] }).terminal, ['xterm'])
  assert.deepEqual(normalize_config({ desktopEnv: ['dominux', 'i3'] }).desktopEnv, ['dominux', 'i3'])
  assert.equal(normalize_config({ desktopEnv: [] }).desktopEnv, null)
  assert.equal(normalize_config({ usagePath: '/tmp/u.json' }).usagePath, '/tmp/u.json')
})

test('the sample config is valid JSON with every published key', () => {
  const parsed = JSON.parse(sample_config())
  assert.deepEqual(Object.keys(parsed).sort(), ['desktopEnv', 'files', 'maxRows', 'mediaDirs', 'sources', 'terminal'])
  assert.deepEqual(Object.keys(parsed.sources).sort(), ['collections', 'desktop', 'files', 'hosts', 'media', 'path'])
  assert.deepEqual(parsed.files, { depth: 4, limit: 4000 })
  assert.equal(parsed.mediaDirs, null)
})

test('the argument parser reads the diagnostic flags', () => {
  assert.deepEqual(parse(['--print', 'term']).flags.print, 'term')
  assert.deepEqual(parse(['--print']).flags.print, '')
  assert.deepEqual(parse(['--print', '--json']).flags, {
    help: false,
    dumpConfig: false,
    json: true,
    html: false,
    webkit: false,
    daemon: false,
    reindex: false,
    config: null,
    display: null,
    socket: null,
    print: '',
  })
  assert.equal(parse(['--reindex']).flags.reindex, true)
  assert.equal(parse([]).flags.reindex, false)
  assert.deepEqual(parse(['--no-path', '--no-hosts']).sources, { path: false, hosts: false })
  assert.equal(parse(['--config', '/tmp/x.json']).flags.config, '/tmp/x.json')
  assert.equal(parse(['--help']).flags.help, true)
  assert.equal(parse([]).flags.print, null)
})

const objects = (ids) => valid_objects(ids.map((id) => ({ id, label: id })))

test('only the enabled sources are scanned and their results are merged', async () => {
  const seen = []
  const scanners = {
    desktop: async () => {
      seen.push('desktop')
      return objects(['app:a', 'app:b'])
    },
    path: async () => {
      seen.push('path')
      return objects(['cmd:a', 'app:b'])
    },
    hosts: async () => {
      seen.push('hosts')
      return objects(['host:h'])
    },
  }
  const config = normalize_config({ sources: { path: false } })
  const catalog = await load_catalog(config, scanners)
  assert.deepEqual(seen, ['desktop', 'hosts'])
  assert.deepEqual(catalog.objects.map((object) => object.id), ['app:a', 'app:b', 'host:h'])
})

test('a failing source is skipped, never fatal', async () => {
  const catalog = await load_catalog(normalize_config({}), {
    desktop: async () => {
      throw new Error('boom')
    },
    path: async () => objects(['cmd:a']),
    hosts: async () => objects(['host:h']),
  })
  assert.deepEqual(catalog.objects.map((object) => object.id), ['cmd:a', 'host:h'])
})

const pane = (overrides) => ({ role: 'object', open: true, active: false, rows: [], ...overrides })

test('the window grows with the open panes and is clamped', () => {
  assert.equal(view_height({ panes: [] }), 180)
  assert.equal(view_height({ panes: [pane({ active: true, rows: Array.from({ length: 4 }, () => ({})) })] }), 46 + 30 + 34 + 120)
  const huge = pane({ active: true, rows: Array.from({ length: 100 }, () => ({})) })
  assert.equal(view_height({ panes: [huge] }), 560)
  assert.equal(view_height({ panes: [pane({}), pane({ open: false, active: true, rows: [{}] })] }), 180)
})

test('view_height shares one sentence band and adds a row per form field', () => {
  const fields = [{ label: 'Name' }, { label: 'PIN' }, { label: 'Note' }, { label: 'Tag' }]
  const form = { index: 0, fields }
  const action = pane({ role: 'action', active: true, rows: [], form })
  assert.equal(view_height({ panes: [pane({}), action, pane({ role: 'indirect' })] }), 46 + 30 + 34 + 120)
})

const app = valid_objects([
  { id: 'app:term', type: 'application', label: 'Terminal', payload: { exec: 'terminal' } },
  { id: 'app:files', type: 'application', label: 'Files', payload: { exec: 'files' } },
])
const verbs = valid_actions([{ id: 'open', label: 'Open', types: ['application'] }])

const fake_popup = (messages) => {
  const queue = [...messages]
  const seen = { documents: [], scripts: [], moves: [], grabs: [], closed: 0, opened: null, eval_ok: true }
  const handle = {
    async eval(script) {
      seen.scripts.push(script)
      return seen.eval_ok
    },
    async update(document) {
      seen.documents.push(document)
      return true
    },
    async move(rect) {
      seen.moves.push(rect)
      return true
    },
    async poll() {
      return queue.shift() ?? null
    },
    async alive() {
      return true
    },
    async grab(enable) {
      seen.grabs.push(enable)
      return true
    },
    async close() {
      seen.closed += 1
      return true
    },
  }
  const popup = {
    async open(options) {
      seen.opened = options
      seen.documents.push(options.document)
      return handle
    },
  }
  return { popup, seen, queue }
}

const ui = (messages, overrides = {}) => {
  const { objects = app, ...rest } = overrides
  const command = create_command({ objects, actions: verbs })
  const fake = fake_popup(messages)
  const performed = []
  let saved = 0
  const run = run_ui({
    command,
    config: { terminal: ['xterm'] },
    popup: fake.popup,
    perform: async (effect) => performed.push(effect),
    save: async () => {
      saved += 1
    },
    sleep: async () => {},
    ...rest,
  })
  return { run, fake, performed, save_count: () => saved, command }
}

const key = (keyval, state = 0, text = '') => ({ type: 'key', keyval, state, text })

test('typing then enter runs the default verb and closes the window', async () => {
  const session = ui([key(0, 0, 'term'), key(KEYVAL.RETURN)])
  assert.equal(await session.run, true)
  assert.equal(session.performed.length, 1)
  assert.equal(session.performed[0].object.id, 'app:term')
  assert.equal(session.performed[0].action.id, 'open')
  assert.equal(session.save_count(), 1)
  assert.ok(session.fake.seen.grabs.includes(true))
  assert.equal(session.fake.seen.closed, 1)
  assert.ok(session.fake.seen.opened.document.includes('dominux launcher'))
  assert.equal(session.fake.seen.opened.x, -1)
  assert.ok(session.fake.seen.scripts[0].startsWith('window.dominux_apply('))
})

test('the window size is decided once, so typing never resizes it', async () => {
  const many = valid_objects(
    Array.from({ length: 12 }, (_, index) => ({
      id: `app:${index}`,
      type: 'application',
      label: `App ${index}`,
      payload: { exec: 'app' },
    })),
  )
  const session = ui([key(0, 0, 'app'), key(KEYVAL.TAB), key(KEYVAL.ESCAPE)], { objects: many })
  assert.equal(await session.run, true)
  assert.equal(session.fake.seen.moves.length, 0)
  assert.equal(session.fake.seen.opened.width, 760)
})

test('escape closes without running anything', async () => {
  const session = ui([key(KEYVAL.ESCAPE)])
  assert.equal(await session.run, true)
  assert.equal(session.performed.length, 0)
  assert.equal(session.save_count(), 0)
  assert.equal(session.fake.seen.closed, 1)
})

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

test('without eval the view is pushed by reloading the document', async () => {
  const session = ui([key(0, 0, 'term'), key(KEYVAL.ESCAPE)])
  session.fake.seen.eval_ok = false
  assert.equal(await session.run, true)
  assert.ok(session.fake.seen.documents.length >= 2)
})

test('a popup that cannot open is reported, not thrown', async () => {
  const popup = { open: async () => null }
  const command = create_command({ objects: app, actions: verbs })
  assert.equal(await run_ui({ command, config: {}, popup, sleep: async () => {} }), false)
})

test('a stop signal closes the window', async () => {
  const session = ui([], { should_stop: () => true })
  assert.equal(await session.run, true)
  assert.equal(session.fake.seen.closed, 1)
})

const fake_surface = (messages) => {
  const queue = [...messages]
  const frames = []
  return {
    frames,
    surface: {
      async present(frame) {
        frames.push(frame)
        return true
      },
      async pump() {
        return queue.splice(0, queue.length)
      },
      async close() {
        return true
      },
    },
  }
}

const paint_frames = () => {
  const views = []
  return { views, painter: { paint: (view) => (views.push(view), 'frame') } }
}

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

const folder = create_object({
  id: 'folder:/tmp/docs',
  type: 'folder',
  label: 'Docs',
  payload: { path: '/tmp/docs' },
})

const fake_read = async () => [
  { name: 'a.txt', path: '/tmp/docs/a.txt', kind: 'file' },
  { name: 'sub', path: '/tmp/docs/sub', kind: 'dir' },
  { name: '.hidden', path: '/tmp/docs/.hidden', kind: 'file' },
]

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
    flags: {},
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
