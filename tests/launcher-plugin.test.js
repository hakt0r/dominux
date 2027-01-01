// launcher plugins — descriptors, discovery, disabled handling, registry and
// the config/plugin custom actions.

import { assert, test } from 'test:runner'
import { config_actions, GENERIC_ACTIONS } from '../src/launcher/actions.js'
import { argv_for, perform } from '../src/launcher/exec.js'
import { load_catalog } from '../src/launcher/load.js'
import { create_object, valid_actions, valid_objects } from '../src/launcher/model.js'
import {
  create_plugin_registry,
  empty_registry,
  load_plugins,
  normalize_plugin,
  plugin_dirs,
} from '../src/launcher/plugin.js'

const MODULE = {
  id: 'notes',
  label: 'Notes',
  sources: [{ id: 'journal', label: 'Journal', scan: async () => [] }, { id: 'bad' }],
  actions: [{ id: 'pin', label: 'Pin', types: ['file'], command: ['echo', '{path}'] }, { id: '' }],
}
const fake_loader = (modules) => async (url) => {
  const path = url.split('?')[0]
  const found = Object.entries(modules).find(([key]) => path.endsWith(key))
  if (found === undefined) throw new Error(`no module ${url}`)
  if (found[1] instanceof Error) throw found[1]
  return found[1]
}
const fake_list = (tree) => async (dir) => tree[dir] ?? []

test('a plugin descriptor normalises its id, sources and actions', () => {
  const plugin = normalize_plugin(MODULE, { path: '/p/notes.js', fallback_id: 'file-name' })
  assert.equal(plugin.id, 'notes')
  assert.equal(plugin.label, 'Notes')
  assert.deepEqual(plugin.sources.map((source) => source.id), ['plugin:notes:journal'])
  assert.equal(plugin.sources[0].label, 'Journal')
  assert.deepEqual(plugin.actions.map((action) => action.id), ['plugin:notes:pin'])
  assert.deepEqual(plugin.actions[0].command, ['echo', '{path}'])
  assert.ok(Object.isFrozen(plugin.sources))
  const wrapped = normalize_plugin({ plugin: { id: 'wrapped', actions: [] } }, { path: '' })
  assert.equal(wrapped.id, 'wrapped')
  const fallback = normalize_plugin({ actions: [] }, { path: '/p/tasks.js', fallback_id: 'tasks' })
  assert.equal(fallback.id, 'tasks')
  assert.equal(normalize_plugin(null), null)
  assert.equal(normalize_plugin({ id: '   ' }), null)
  assert.equal(normalize_plugin({}, { fallback_id: 'empty' }), null)
})

test('plugin folders default to the config dir and expand ~ in declared dirs', () => {
  const read = (key) => ({ HOME: '/home/u', XDG_CONFIG_HOME: '/c' })[key] ?? null
  assert.deepEqual(plugin_dirs({}, read), ['/c/dominux/plugins'])
  assert.deepEqual(plugin_dirs({ plugins: { dirs: ['~/p', '/abs', '~/p'] } }, read), [
    '/c/dominux/plugins',
    '/home/u/p',
    '/abs',
  ])
})

test('load_plugins discovers sorted js modules, reports failures and skips disabled ids', async () => {
  const modules = {
    '/p/notes.js': { id: 'notes', sources: [], actions: [] },
    '/p/tasks.mjs': { id: 'tasks', sources: [], actions: [] },
    '/p/broken.js': new Error('syntax'),
    '/p/bare.js': {},
    '/p/notes2.js': { id: 'notes', sources: [], actions: [] },
  }
  const loader = fake_loader(modules)
  const list = fake_list({
    '/p': ['.hidden.js', 'notes.js', 'tasks.mjs', 'broken.js', 'bare.js', 'notes2.js', 'readme.txt', { name: 'sub', kind: 'dir' }],
  })
  const registry = await load_plugins({
    dirs: ['/p'],
    list,
    load: loader,
    inspect: async () => ({ mtime: 5, size: 10 }),
  })
  assert.deepEqual(registry.plugins.map((plugin) => plugin.id), ['notes', 'tasks'])
  assert.equal(registry.errors.length, 2)
  assert.equal(registry.errors[0].path, '/p/bare.js')
  assert.equal(registry.errors[1].message, 'syntax')
  const disabled = await load_plugins({
    dirs: ['/p'],
    list,
    load: loader,
    disabled: ['notes'],
    inspect: async () => ({ mtime: 5, size: 10 }),
  })
  assert.deepEqual(disabled.plugins.map((plugin) => plugin.id), ['tasks'])
  const by_file = await load_plugins({
    dirs: ['/p'],
    list,
    load: loader,
    disabled: ['tasks'],
    inspect: async () => ({ mtime: 5, size: 10 }),
  })
  assert.deepEqual(by_file.plugins.map((plugin) => plugin.id), ['notes'])
})

test('reloading busts the module cache with a query and records the file stamp', async () => {
  const seen = []
  const registry = await load_plugins({
    dirs: ['/p'],
    list: fake_list({ '/p': ['notes.js'] }),
    load: async (url) => {
      seen.push(url)
      return { id: 'notes', sources: [], actions: [] }
    },
    inspect: async () => ({ mtime: 12, size: 30 }),
    bust: '7',
  })
  assert.deepEqual(seen, ['file:///p/notes.js?v=7'])
  assert.ok(registry.fingerprint.includes('12:30'))
  assert.equal(empty_registry().plugins.length, 0)
})

test('the registry exposes prefixed scanners and actions', async () => {
  const plugin = normalize_plugin(MODULE, { path: '/p/notes.js' })
  const registry = create_plugin_registry([plugin])
  assert.deepEqual(registry.source_names, ['plugin:notes:journal'])
  assert.equal(typeof registry.scanners['plugin:notes:journal'], 'function')
  assert.deepEqual(registry.actions.map((action) => action.id), ['plugin:notes:pin'])
  const call = async () => [create_object({ id: 'note:1', type: 'file', label: 'Note 1' })]
  const scan_plugin = create_plugin_registry([Object.freeze({ ...plugin, sources: Object.freeze([{ ...plugin.sources[0], scan: call }]) })])
  const config = { sources: { desktop: false, path: false, hosts: false, files: false, media: false, collections: false, system: false, 'plugin:notes:journal': true } }
  const catalog = await load_catalog(config, scan_plugin.scanners, scan_plugin.actions)
  assert.deepEqual(catalog.objects.map((object) => object.id), ['note:1'])
  assert.ok(catalog.actions.some((action) => action.id === 'plugin:notes:pin'))
  const off = await load_catalog(
    { ...config, sources: { ...config.sources, 'plugin:notes:journal': false } },
    scan_plugin.scanners,
    scan_plugin.actions,
  )
  assert.deepEqual(off.objects, [])
})

test('config actions are validated, prefixed and runnable through argv templates', () => {
  const actions = config_actions([
    { id: 'open-gh', label: 'Open GitHub', types: ['file'], command: ['xdg-open', 'https://x/{path}?q={label}'] },
    { id: '', label: 'broken' },
    null,
  ])
  assert.deepEqual(actions.map((action) => action.id), ['config:open-gh'])
  assert.ok(GENERIC_ACTIONS.some((action) => action.id === 'invoke'))
  const file = valid_objects([{ id: 'file:a', type: 'file', label: 'A B', payload: { path: '/tmp/a b' } }])[0]
  const folder = valid_objects([{ id: 'folder:d', type: 'folder', label: 'Docs', payload: { path: '/docs' } }])[0]
  const argv = argv_for({ object: file, action: actions[0], indirect: null })
  assert.deepEqual(argv, ['xdg-open', 'https://x//tmp/a b?q=A B'])
  const with_arg = valid_actions([
    { id: 'config:cp', label: 'Copy Here', types: ['file'], indirect: 'folder', command: ['cp', '{path}', '{arg_path}', '{arg_label}', '{field:tag}'] },
  ])[0]
  assert.deepEqual(
    argv_for({ object: file, action: with_arg, indirect: folder, fields: [{ name: 'tag', value: 'v1' }] }),
    ['cp', '/tmp/a b', '/docs', 'Docs', 'v1'],
  )
  const desktop = valid_actions([
    { id: 'config:open', label: 'Open', types: ['file'], exec: 'viewer %f' },
  ])[0]
  assert.deepEqual(argv_for({ object: file, action: desktop, indirect: null }), ['viewer', '/tmp/a b'])
})

test('a plugin run callback is invoked and its returned object chains', async () => {
  const action = valid_actions([
    {
      id: 'plugin:notes:pin',
      label: 'Pin',
      types: ['file'],
      run: async (command) => ({ id: `pinned:${command.object.id}`, type: 'file', label: 'Pinned' }),
    },
  ])[0]
  const object = valid_objects([{ id: 'file:a', type: 'file', label: 'A' }])[0]
  const result = await perform({ object, action, indirect: null })
  assert.equal(result.id, 'pinned:file:a')
  const failed = valid_actions([
    { id: 'plugin:x:fail', label: 'Fail', types: ['file'], run: async () => { throw new Error('nope') } },
  ])[0]
  const error = await perform({ object, action: failed, indirect: null })
  assert.ok(error instanceof Error)
  assert.equal(error.message, 'nope')
})
