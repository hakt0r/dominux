// launcher config — the file round trip, plugin sources and defaults.

import { assert, test } from 'test:runner'
import {
  config_path,
  normalize_config,
  plugin_dir,
  sample_config,
  serialize_config,
  write_config,
} from '../src/launcher/config.js'

const read = (key) => ({ HOME: '/home/u', XDG_CONFIG_HOME: '/c' })[key] ?? null

test('the config exposes plugin folders and keeps declared plugin sources', () => {
  assert.equal(plugin_dir(read), '/c/dominux/plugins')
  const config = normalize_config(
    {
      sources: { desktop: false, 'plugin:notes:journal': false, custom: true },
      plugins: { dirs: ['~/p', ''], disabled: ['notes'] },
    },
    { pluginSources: ['plugin:notes:journal', 'plugin:notes:index'] },
  )
  assert.equal(config.sources.desktop, false)
  assert.equal(config.sources['plugin:notes:journal'], false)
  assert.equal(config.sources['plugin:notes:index'], true)
  assert.equal(config.sources.custom, true)
  assert.deepEqual(config.plugins, { dirs: ['~/p'], disabled: ['notes'] })
  const serialised = serialize_config(config)
  assert.equal(serialised.sources['plugin:notes:journal'], false)
  assert.deepEqual(serialised.plugins, { dirs: ['~/p'], disabled: ['notes'] })
  assert.equal(JSON.parse(sample_config()).plugins.dirs.length, 0)
})

test('write_config merges into the existing file and keeps unknown keys', async () => {
  let written = null
  const ok = await write_config(
    '/c/dominux/launcher.json',
    normalize_config({ maxRows: 14, sources: { path: false } }),
    {
      read: async () => JSON.stringify({ maxRows: 9, usagePath: '/custom/usage.json', note: 'keep me' }),
      write: async (path, text) => {
        written = text
        return true
      },
      make: async () => true,
    },
  )
  assert.equal(ok, true)
  const parsed = JSON.parse(written)
  assert.equal(parsed.maxRows, 14)
  assert.equal(parsed.sources.path, false)
  assert.equal(parsed.usagePath, '/custom/usage.json')
  assert.equal(parsed.note, 'keep me')
  assert.ok(written.endsWith('\n'))
})

test('write_config creates a config when the file is missing and reports write failures', async () => {
  let written = null
  const created = await write_config('/c/dominux/launcher.json', normalize_config({}), {
    read: async () => {
      throw new Error('enoent')
    },
    write: async (path, text) => {
      written = text
      return true
    },
    make: async () => true,
  })
  assert.equal(created, true)
  assert.equal(JSON.parse(written).maxRows, 9)
  const denied = await write_config('/c/dominux/launcher.json', normalize_config({}), {
    read: async () => 'not json',
    write: async () => {
      throw new Error('denied')
    },
    make: async () => true,
  })
  assert.equal(denied, false)
  assert.equal(config_path(null, read), '/c/dominux/launcher.json')
})

test('a plugin source that is no longer provided is pruned from the config', () => {
  const config = normalize_config(
    { sources: { desktop: true, 'plugin:gone:old': true, 'plugin:live:new': false } },
    { pluginSources: ['plugin:live:new'] },
  )
  assert.equal('plugin:gone:old' in config.sources, false)
  assert.equal(config.sources['plugin:live:new'], false)
  assert.equal('plugin:gone:old' in serialize_config(config).sources, false)
  const disabled = normalize_config(
    { sources: { 'plugin:notes:journal': false }, plugins: { disabled: ['notes'] } },
    { pluginSources: [] },
  )
  assert.equal('plugin:notes:journal' in disabled.sources, false)
  assert.deepEqual(disabled.plugins.disabled, ['notes'])
})

test('config actions are normalised to frozen entries and junk is dropped', () => {
  const config = normalize_config({ actions: [{ id: 'a' }, null, 'no', ['x']] })
  assert.deepEqual(config.actions.map((action) => action.id), ['a'])
  assert.ok(Object.isFrozen(config.actions))
  const raw = { ...config, actions: undefined }
  assert.deepEqual(serialize_config(raw).actions, [])
})
