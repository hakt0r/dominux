// launcher main — config normalisation, argv parsing and the source wiring.

import { test, assert } from 'test:runner'
import { config_path, normalize_config, sample_config, usage_path } from '../src/launcher/config.js'
import { load_catalog } from '../src/launcher/load.js'
import { parse } from '../src/launcher/main.js'
import { valid_objects } from '../src/launcher/model.js'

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
  assert.deepEqual(config.sources, { desktop: true, path: true, hosts: true })
  assert.deepEqual(config.terminal, ['xterm'])
  assert.equal(config.desktopEnv, null)
  assert.equal(config.maxRows, 9)
  assert.ok(Object.isFrozen(config))
  assert.equal(normalize_config({ maxRows: 1 }).maxRows, 3)
  assert.equal(normalize_config({ maxRows: 999 }).maxRows, 40)
  assert.equal(normalize_config({ maxRows: 'nope' }).maxRows, 9)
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
  assert.deepEqual(Object.keys(parsed).sort(), ['desktopEnv', 'maxRows', 'sources', 'terminal'])
  assert.deepEqual(Object.keys(parsed.sources).sort(), ['desktop', 'hosts', 'path'])
})

test('the argument parser reads the diagnostic flags', () => {
  assert.deepEqual(parse(['--print', 'term']).flags.print, 'term')
  assert.deepEqual(parse(['--print']).flags.print, '')
  assert.deepEqual(parse(['--print', '--json']).flags, {
    help: false,
    dumpConfig: false,
    json: true,
    html: false,
    config: null,
    print: '',
  })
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
