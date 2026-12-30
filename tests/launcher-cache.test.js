// launcher cache — the catalog on disk: round trip, staleness, shape drift.

import { assert, test } from 'test:runner'
import { remove } from 'rt:io'
import { CACHE_TTL_MS, read_catalog_cache, write_catalog_cache } from '../src/launcher/cache.js'
import { normalize_config } from '../src/launcher/config.js'
import { load_catalog_cached, load_catalog_snapshot, reindex } from '../src/launcher/load.js'

const config = { sources: { desktop: true, path: false, hosts: false }, desktopEnv: null }
const object = (id) => ({ id, type: 'application', label: id })
const NOW = 1000 * CACHE_TTL_MS

const written = async (objects, now = NOW, source = config) => {
  let text = ''
  const ok = await write_catalog_cache('/tmp/d/catalog.json', objects, {
    config: source,
    now: () => now,
    make: async () => true,
    write: async (path, payload) => {
      text = payload
      return true
    },
  })
  return { text, ok }
}

const read = (text, options = {}) =>
  read_catalog_cache('/tmp/d/catalog.json', {
    config,
    now: () => NOW,
    read: async () => text,
    ...options,
  })

test('a written catalog reads back as objects', async () => {
  const { text, ok } = await written([object('app:a'), object('cmd:b')])
  assert.equal(ok, true)
  const objects = await read(text)
  assert.deepEqual(objects.map((entry) => entry.id), ['app:a', 'cmd:b'])
  assert.ok(Object.isFrozen(objects[0]))
})

test('a stale, missing or malformed cache is a miss, never an error', async () => {
  const { text } = await written([object('app:a')])
  assert.equal(await read(text, { ttl: -1 }), null)
  assert.equal(await read(''), null)
  assert.equal(await read('not json'), null)
  assert.equal(await read('{"version":1}'), null)
  assert.equal(await read('{"version":99,"at":1,"objects":[]}'), null)
  assert.equal(await read(JSON.stringify({ version: 1, at: 1, shape: '{}', objects: [] })), null)
})

test('a cache written for other sources is ignored', async () => {
  const other = { sources: { desktop: true, path: true, hosts: false }, desktopEnv: null }
  const { text } = await written([object('app:a')], NOW, other)
  assert.equal(await read(text), null)
})

test('a cache from the future is ignored', async () => {
  const { text } = await written([object('app:a')], NOW + 10 * CACHE_TTL_MS)
  assert.equal(await read(text), null)
})

test('a failed write is reported rather than thrown', async () => {
  const ok = await write_catalog_cache('/tmp/d/catalog.json', [object('app:a')], {
    config,
    make: async () => true,
    write: async () => {
      throw new Error('denied')
    },
  })
  assert.equal(ok, false)
})

test('a cached snapshot is served immediately, stale or fresh, without scanning', async () => {
  const { text } = await written([object('app:a'), object('cmd:b')])
  const fresh = await load_catalog_snapshot(config, {
    cachePath: '/tmp/d/catalog.json',
    now: () => NOW,
    read: async () => text,
  })
  assert.equal(fresh.fresh, true)
  assert.deepEqual(fresh.catalog.objects.map((entry) => entry.id), ['app:a', 'cmd:b'])
  const stale = await load_catalog_snapshot(config, {
    cachePath: '/tmp/d/catalog.json',
    now: () => NOW + 2 * CACHE_TTL_MS,
    read: async () => text,
  })
  assert.equal(stale.fresh, false)
  assert.deepEqual(stale.catalog.objects.map((entry) => entry.id), ['app:a', 'cmd:b'])
  assert.equal(await load_catalog_snapshot(config, { cachePath: '/tmp/d/catalog.json', read: async () => '' }), null)
})

test('force bypasses a fresh cache and rewrites it, and reindex is that alias', async () => {
  const root = `/tmp/dominux-launcher-cache-${Date.now()}`
  const cachePath = `${root}/catalog.json`
  const config = normalize_config({
    sources: { path: false, hosts: false, files: false, media: false, collections: false },
  })
  const scanners = (id) => ({ desktop: async () => [object(id)] })

  const first = await load_catalog_cached(config, {
    cachePath,
    now: () => 1000,
    ttl: 1e9,
    scanners: scanners('app:old'),
  })
  assert.deepEqual(first.objects.map((entry) => entry.id), ['app:old'])

  const cached = await load_catalog_cached(config, {
    cachePath,
    now: () => 2000,
    ttl: 1e9,
    scanners: scanners('app:new'),
  })
  assert.deepEqual(cached.objects.map((entry) => entry.id), ['app:old'])

  const forced = await reindex(config, { cachePath, now: () => 3000, scanners: scanners('app:new') })
  assert.deepEqual(forced.objects.map((entry) => entry.id), ['app:new'])

  const reread = await load_catalog_cached(config, {
    cachePath,
    now: () => 4000,
    ttl: 1e9,
    scanners: scanners('app:newer'),
  })
  assert.deepEqual(reread.objects.map((entry) => entry.id), ['app:new'])
  await remove(root, { recursive: true })
})
