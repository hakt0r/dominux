// launcher session — config writes, plugin reloads, usage reset and the
// reactive command subscription wired around the catalog store.

import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, writeFile } from 'rt:io'
import { normalize_config } from '../src/launcher/config.js'
import { create_settings_dialog, dialog_key } from '../src/launcher/dialog.js'
import { create_plugin_registry, normalize_plugin } from '../src/launcher/plugin.js'
import { create_session } from '../src/launcher/session.js'

const ticks = async (count = 4) => {
  for (let index = 0; index < count; index += 1) await Promise.resolve()
}
const settle = async (session) => {
  for (let index = 0; index < 20 && session.store.running !== null; index += 1) await session.store.running
  await ticks()
}
const OFF = {
  desktop: false,
  path: false,
  hosts: false,
  files: false,
  media: false,
  collections: false,
  system: false,
  'plugin:notes:journal': false,
}
const PLUGIN = normalize_plugin(
  {
    id: 'notes',
    label: 'Notes',
    sources: [{ id: 'journal', label: 'Journal', scan: async () => [] }],
    actions: [{ id: 'pin', label: 'Pin', types: ['file'], run: async () => true }],
  },
  { path: '/p/notes.js' },
)

test('a session serves the cache, writes config edits and reloads plugins', async () => {
  const root = `/tmp/dominux-launcher-session-${Date.now()}`
  const config_file = `${root}/launcher.json`, cache = `${root}/catalog.json`, usage = `${root}/usage.json`
  await mkdir(root)
  await writeFile(config_file, JSON.stringify({ sources: OFF, usagePath: usage }))
  const registry = create_plugin_registry([PLUGIN])
  const loads = []
  const session = await create_session({
    path: config_file,
    cache,
    load_registry: async (config, options = {}) => {
      loads.push({ config, options })
      return registry
    },
  })
  try {
    await settle(session)
    const initial = session.command()
    assert.equal(session.settings().config.sources['plugin:notes:journal'], false)
    assert.ok(initial.view().subtitle.includes('0 objects'))
    assert.ok(initial.view().subtitle.includes('actions'))
    const seen = []
    const stop = session.subscribe((next) => seen.push(next))
    const next = normalize_config({ maxRows: 14, sources: OFF, usagePath: usage })
    assert.equal(await session.configure(next), true)
    await ticks()
    const written = JSON.parse(await readFile(config_file, { encoding: 'utf8' }))
    assert.equal(written.maxRows, 14)
    assert.equal(written.sources['plugin:notes:journal'], false)
    assert.equal(session.settings().config.maxRows, 14)
    assert.equal(session.settings().config.sources['plugin:notes:journal'], false)
    assert.equal(seen.length, 1, 'one config change flushes one command')
    assert.equal(loads.length, 1, 'an unchanged plugin config does not reload plugins')

    session.usage.bump('object:file:a')
    assert.equal(session.usage.size, 1)
    await session.operate('usage-reset')
    assert.equal(session.usage.size, 0)
    await ticks()
    assert.equal(seen.length, 2, 'the usage reset pushes a fresh ranking')

    await writeFile(config_file, JSON.stringify({ sources: OFF, maxRows: 7, usagePath: usage }))
      // the raw file omits plugin source keys, which default to enabled
    assert.equal(await session.reload(), true)
    await ticks()
    assert.equal(session.settings().config.maxRows, 7)
    assert.equal(loads.length, 2)
    assert.equal(loads[1].options.bust, '1')
    assert.equal(loads[1].config.plugins.dirs.length, 0)
    stop()
  } finally {
    session.dispose()
    await remove(root, { recursive: true })
  }
})

test('disabling a plugin through the dialog prunes sources and survives a second save', async () => {
  const root = `/tmp/dominux-launcher-session-${Date.now()}-c`
  const config_file = `${root}/launcher.json`, cache = `${root}/catalog.json`, usage = `${root}/usage.json`
  await mkdir(root)
  await writeFile(
    config_file,
    JSON.stringify({ sources: { ...OFF, 'plugin:notes:journal': true }, usagePath: usage }),
  )
  const registry_of = (config) =>
    create_plugin_registry(config.plugins.disabled.includes('notes') ? [] : [PLUGIN])
  const session = await create_session({
    path: config_file,
    cache,
    load_registry: async (config) => registry_of(config),
  })
  const read_conf = async () => JSON.parse(await readFile(config_file, { encoding: 'utf8' }))
  try {
    await settle(session)
    assert.equal(session.settings().config.sources['plugin:notes:journal'], true)
    assert.deepEqual(session.settings().plugins.map((plugin) => plugin.id), ['notes'])
    const save_dialog = (toggle = null) => {
      let state = create_settings_dialog({ config: session.settings().config, plugins: session.settings().plugins })
      if (toggle !== null) {
        const index = state.rows.findIndex((row) => row.key === toggle)
        assert.ok(index >= 0, `${toggle} row exists`)
        state = dialog_key(dialog_key(state, { type: 'select', index }).state, { type: 'run' }).state
      }
      const save_index = state.rows.findIndex((row) => row.key === '__save')
      const selected = dialog_key(state, { type: 'select', index: save_index }).state
      return dialog_key(selected, { type: 'run' }).effect.config
    }

    const first = save_dialog('plugins.disabled:notes')
    assert.deepEqual(first.plugins.disabled, ['notes'])
    assert.equal(await session.configure(first), true)
    const written = await read_conf()
    assert.deepEqual(written.plugins.disabled, ['notes'])
    assert.equal('plugin:notes:journal' in written.sources, false, 'first save prunes the stale plugin source')
    assert.equal('plugin:notes:journal' in session.settings().config.sources, false)
    assert.deepEqual(session.settings().plugins, [])

    const second = save_dialog()
    assert.deepEqual(second.plugins.disabled, ['notes'])
    assert.equal(await session.configure(second), true)
    const rewritten = await read_conf()
    assert.deepEqual(rewritten.plugins.disabled, ['notes'], 'second save keeps the plugin disabled')
    assert.equal('plugin:notes:journal' in rewritten.sources, false)

    const reenabled = save_dialog('plugins.disabled:notes')
    assert.deepEqual(reenabled.plugins.disabled, [])
    assert.equal(await session.configure(reenabled), true)
    const file = await read_conf()
    assert.deepEqual(file.plugins.disabled, [])
    assert.equal(file.sources['plugin:notes:journal'], true)
    assert.deepEqual(session.settings().plugins.map((plugin) => plugin.id), ['notes'])
  } finally {
    session.dispose()
    await remove(root, { recursive: true })
  }
})

test('a session timer and config watch stay opt-in', async () => {
  const root = `/tmp/dominux-launcher-session-${Date.now()}-b`
  const config_file = `${root}/launcher.json`, cache = `${root}/catalog.json`, usage = `${root}/usage.json`
  await mkdir(root)
  await writeFile(config_file, JSON.stringify({ sources: OFF, usagePath: usage }))
  const session = await create_session({
    path: config_file,
    cache,
    load_registry: async () => create_plugin_registry([PLUGIN]),
  })
  try {
    await settle(session)
    assert.equal(await session.recheck(), null)
    assert.equal(await session.reindex(), null)
    await settle(session)
    assert.equal(await session.operate('unknown'), true)
    const errors = session.errors()
    assert.deepEqual(errors, [])
    assert.equal(typeof session.raw(), 'object')
  } finally {
    session.dispose()
    await remove(root, { recursive: true })
  }
})
