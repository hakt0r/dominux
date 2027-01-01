// launcher main — config normalisation, argv parsing and the source wiring.
import { assert, test } from 'test:runner'
import { create_command } from '../src/launcher/command.js'
import { config_path, normalize_config, sample_config, usage_path } from '../src/launcher/config.js'
import { KEYVAL } from '../src/launcher/keys.js'
import { load_catalog } from '../src/launcher/load.js'
import { create_object, valid_actions, valid_objects } from '../src/launcher/model.js'
import { parse, request_reindex, resolve_browse, run_surface, run_ui, view_height } from '../src/launcher/main.js'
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
    system: true,
  })
  assert.deepEqual(config.terminal, ['xterm'])
  assert.equal(config.desktopEnv, null)
  assert.equal(config.maxRows, 9)
  assert.deepEqual(config.files, { depth: 4, limit: 4000 })
  assert.equal(config.mediaDirs, null)
  assert.ok(Object.isFrozen(config))
  assert.deepEqual(config.plugins, { dirs: [], disabled: [] })
  assert.deepEqual(config.actions, [])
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
  assert.deepEqual(Object.keys(parsed).sort(), [
    'actions',
    'desktopEnv',
    'files',
    'maxRows',
    'mediaDirs',
    'plugins',
    'sources',
    'terminal',
  ])
  assert.deepEqual(Object.keys(parsed.sources).sort(), [
    'collections',
    'desktop',
    'files',
    'hosts',
    'media',
    'path',
    'system',
  ])
  assert.deepEqual(parsed.plugins, { dirs: [], disabled: [] })
  assert.deepEqual(parsed.actions, [])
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
    settings: false,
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
test('the window grows with the open panes and is clamped', () => {
  assert.equal(view_height({ panes: [] }), 220)
  assert.equal(
    view_height({ panes: [pane({ active: true, rows: Array.from({ length: 4 }, () => ({})) })] }),
    24 + 44 + 58 + 34 + 4 * 46,
  )
  const huge = pane({ active: true, rows: Array.from({ length: 100 }, () => ({})) })
  assert.equal(view_height({ panes: [huge] }), 600)
  assert.equal(view_height({ panes: [pane({}), pane({ open: false, active: true, rows: [{}] })] }), 220)
})
test('view_height shares one sentence band and adds a row per form field', () => {
  const fields = [{ label: 'Name' }, { label: 'PIN' }, { label: 'Note' }, { label: 'Tag' }]
  const form = { index: 0, fields }
  const action = pane({ role: 'action', active: true, rows: [], form })
  assert.equal(view_height({ panes: [pane({}), action, pane({ role: 'indirect' })] }), 24 + 44 + 58 + 34 + 4 * 46)
})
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
