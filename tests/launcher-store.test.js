// launcher store — cache-first catalog, background rebuild, single flight,
// shape/config updates and reactive file watches.

import { assert, test } from 'test:runner'
import { effect, signal } from 'rt:signals'
import { build_catalog } from '../src/launcher/catalog.js'
import { write_catalog_cache } from '../src/launcher/cache.js'
import { normalize_config } from '../src/launcher/config.js'
import { valid_objects } from '../src/launcher/model.js'
import { create_catalog_store, watch_file } from '../src/launcher/store.js'

const TTL = 1000
const CONFIG = normalize_config({
  sources: {
    desktop: true,
    path: false,
    hosts: false,
    files: false,
    media: false,
    collections: false,
    system: false,
  },
})
const object = (id) => ({ id, type: 'application', label: id })
const catalog = (ids) => build_catalog(valid_objects(ids.map(object)))
const memory_io = () => {
  const files = new Map()
  return {
    files,
    read: async (path) => {
      if (!files.has(path)) throw new Error('enoent')
      return files.get(path)
    },
    write: async (path, text) => {
      files.set(path, text)
      return true
    },
    make: async () => true,
  }
}
const ticks = async (count = 4) => {
  for (let index = 0; index < count; index += 1) await Promise.resolve()
}

test('a cold store answers immediately and fills the cache from the background scan', async () => {
  const io = memory_io(), { promise, resolve } = Promise.withResolvers()
  let scans = 0
  const store = create_catalog_store({
    config: CONFIG,
    cache_path: '/cache/catalog.json',
    scanners: { desktop: async () => [] },
    now: () => 1000,
    ttl: TTL,
    ...io,
    load: async () => {
      scans += 1
      return promise
    },
  })
  const seen = []
  const stop = effect(() => seen.push(store.catalog.value.objects.map((entry) => entry.id)))
  const started = await store.start()
  assert.equal(started, null)
  assert.equal(scans, 1)
  assert.deepEqual(store.catalog.peek().objects, [])
  assert.equal(store.status.peek().scanning, true)
  assert.deepEqual(seen, [[]])

  resolve(catalog(['app:a', 'app:b']))
  await store.running
  await ticks()
  assert.deepEqual(seen, [[], ['app:a', 'app:b']])
  assert.equal(store.status.peek().phase, 'ready')
  assert.equal(store.status.peek().fresh, true)
  assert.equal(store.status.peek().objects, 2)
  assert.equal(store.fresh, true)
  const cached = JSON.parse(io.files.get('/cache/catalog.json'))
  assert.deepEqual(cached.objects.map((entry) => entry.id), ['app:a', 'app:b'])
  stop()
  store.dispose()
})

test('a stale cache is served at once and replaced when the background scan lands', async () => {
  const io = memory_io(), { promise, resolve } = Promise.withResolvers()
  await write_catalog_cache('/cache/catalog.json', valid_objects([object('app:old')]), {
    config: CONFIG,
    now: () => 0,
    write: io.write,
    make: io.make,
  })
  const store = create_catalog_store({
    config: CONFIG,
    cache_path: '/cache/catalog.json',
    now: () => TTL * 10,
    ttl: TTL,
    ...io,
    load: async () => promise,
  })
  const started = await store.start()
  assert.equal(started.fresh, false)
  assert.deepEqual(store.catalog.peek().objects.map((entry) => entry.id), ['app:old'])
  assert.equal(store.status.peek().phase, 'cache')
  resolve(catalog(['app:new']))
  await store.running
  await ticks()
  assert.deepEqual(store.catalog.peek().objects.map((entry) => entry.id), ['app:new'])
  assert.equal(store.status.peek().phase, 'ready')
  store.dispose()
})

test('a fresh cache is served and nothing rescans until the ttl expires', async () => {
  const io = memory_io()
  let clock = 1000, scans = 0
  await write_catalog_cache('/cache/catalog.json', valid_objects([object('app:a')]), {
    config: CONFIG,
    now: () => clock,
    write: io.write,
    make: io.make,
  })
  const store = create_catalog_store({
    config: CONFIG,
    cache_path: '/cache/catalog.json',
    now: () => clock,
    ttl: TTL,
    ...io,
    load: async () => {
      scans += 1
      return catalog(['app:b'])
    },
  })
  const started = await store.start()
  assert.equal(started.fresh, true)
  assert.equal(store.fresh, true)
  assert.equal(scans, 0)
  assert.equal(await store.revalidate(), null)
  assert.equal(scans, 0)
  clock = 1000 + TTL + 1
  const next = await store.revalidate()
  assert.equal(scans, 1)
  assert.deepEqual(next.objects.map((entry) => entry.id), ['app:b'])
  store.dispose()
})

test('rebuilds coalesce in flight and a forced rebuild runs once more', async () => {
  const io = memory_io(), pending = []
  const store = create_catalog_store({
    config: CONFIG,
    cache_path: '/cache/catalog.json',
    now: () => 1000,
    ttl: TTL,
    ...io,
    load: () => {
      const { promise, resolve } = Promise.withResolvers()
      pending.push(resolve)
      return promise
    },
  })
  const first = store.rebuild()
  const second = store.rebuild()
  assert.equal(first, second)
  const forced = store.rebuild({ force: true })
  assert.equal(forced, first)
  await ticks(2)
  assert.equal(pending.length, 1)
  pending[0](catalog(['app:one']))
  await first
  await ticks()
  assert.equal(pending.length, 2)
  pending[1](catalog(['app:two']))
  await store.running
  await ticks()
  assert.equal(pending.length, 2)
  assert.deepEqual(store.catalog.peek().objects.map((entry) => entry.id), ['app:two'])
  store.dispose()
})

test('a failed scan keeps the last catalog and records the error', async () => {
  const io = memory_io()
  await write_catalog_cache('/cache/catalog.json', valid_objects([object('app:keep')]), {
    config: CONFIG,
    now: () => 0,
    write: io.write,
    make: io.make,
  })
  const store = create_catalog_store({
    config: CONFIG,
    cache_path: '/cache/catalog.json',
    now: () => TTL * 10,
    ttl: TTL,
    ...io,
    load: async () => {
      throw new Error('boom')
    },
  })
  await store.start()
  await store.running
  await ticks()
  assert.deepEqual(store.catalog.peek().objects.map((entry) => entry.id), ['app:keep'])
  assert.equal(store.status.peek().phase, 'error')
  assert.equal(store.status.peek().error, 'boom')
  store.dispose()
})

test('an unchanged shape updates the config without rescanning, a changed shape rescans', async () => {
  const io = memory_io()
  let scans = 0
  const store = create_catalog_store({
    config: CONFIG,
    cache_path: '/cache/catalog.json',
    now: () => 1000,
    ttl: TTL,
    ...io,
    load: async () => {
      scans += 1
      return catalog([`app:${scans}`])
    },
  })
  await store.start()
  await store.running
  await ticks()
  assert.equal(scans, 1)
  const seen = []
  const stop = effect(() => seen.push(store.config.value.maxRows))
  await store.update_config(normalize_config({ ...CONFIG, maxRows: 12 }))
  assert.equal(scans, 1)
  assert.equal(store.config.peek().maxRows, 12)
  await ticks()
  assert.deepEqual(seen, [9, 12])
  const scanned = await store.update_config(
    normalize_config({ sources: { desktop: false, path: false, hosts: false, files: false, media: false, collections: false, system: false } }),
  )
  await scanned
  await ticks()
  assert.equal(scans, 2)
  stop()
  store.dispose()
})

test('changing actions refreshes the catalog record without rescanning', async () => {
  const io = memory_io()
  let scans = 0
  const store = create_catalog_store({
    config: CONFIG,
    cache_path: '/cache/catalog.json',
    now: () => 1000,
    ttl: TTL,
    ...io,
    load: async () => {
      scans += 1
      return catalog(['app:a'])
    },
  })
  await store.start()
  await store.running
  await ticks()
  const actions = [{ id: 'custom', label: 'Custom', types: ['application'] }]
  await store.update_config(store.config.peek(), { actions })
  await ticks()
  assert.equal(scans, 1)
  assert.ok(store.catalog.peek().actions.some((action) => action.id === 'custom'))
  assert.deepEqual(store.catalog.peek().objects.map((entry) => entry.id), ['app:a'])
  store.dispose()
})

test('a reactive timer revalidates a stale catalog once', async () => {
  const io = memory_io()
  let clock = 1000, scans = 0
  await write_catalog_cache('/cache/catalog.json', valid_objects([object('app:a')]), {
    config: CONFIG,
    now: () => clock,
    write: io.write,
    make: io.make,
  })
  const tick = signal(0)
  const store = create_catalog_store({
    config: CONFIG,
    cache_path: '/cache/catalog.json',
    now: () => clock,
    ttl: TTL,
    ...io,
    interval_ms: 50,
    timer: () => tick,
    load: async () => {
      scans += 1
      return catalog(['app:b'])
    },
  })
  await store.start()
  assert.equal(scans, 0)
  tick.value = 1
  await ticks()
  assert.equal(scans, 0)
  clock = 1000 + TTL + 1
  tick.value = 2
  await ticks(10)
  assert.equal(scans, 1)
  assert.deepEqual(store.catalog.peek().objects.map((entry) => entry.id), ['app:b'])
  store.dispose()
})

test('a config file signal updates the store once per change and stops on dispose', async () => {
  const io = memory_io(), source = signal('{}')
  const store = create_catalog_store({
    config: CONFIG,
    cache_path: '/cache/catalog.json',
    now: () => 1000,
    ttl: TTL,
    ...io,
    load: async () => catalog(['app:a']),
  })
  await store.start()
  await store.running
  await ticks()
  const seen = []
  const stop = effect(() => seen.push(store.config.value.maxRows))
  const dispose_watch = store.watch('/cfg.json', { open: () => source })
  assert.equal(typeof dispose_watch, 'function')
  source.value = JSON.stringify({ maxRows: 15 })
  await ticks()
  assert.deepEqual(store.config.peek().maxRows, 15)
  assert.deepEqual(seen, [9, 15])
  stop()
  store.dispose()
  source.value = JSON.stringify({ maxRows: 20 })
  await ticks()
  assert.equal(store.config.peek().maxRows, 15)
})

test('watch_file reacts to every change after its initial read and can be disposed', () => {
  const source = signal('first')
  const seen = [], opened = []
  const stop = watch_file('/x', (value) => seen.push(value), {
    open: (path, options) => {
      opened.push([path, options])
      return source
    },
  })
  assert.deepEqual(opened, [['/x', { encoding: 'utf8' }]])
  assert.deepEqual(seen, [])
  source.value = 'second'
  source.value = 'third'
  assert.deepEqual(seen, ['second', 'third'])
  stop()
  source.value = 'fourth'
  assert.deepEqual(seen, ['second', 'third'])
  assert.equal(watch_file('/x', () => {}, { open: () => null }), null)
})

test('the cache shape includes the plugin fingerprint', async () => {
  const io = memory_io()
  let scans = 0
  const store = create_catalog_store({
    config: CONFIG,
    cache_path: '/cache/catalog.json',
    now: () => 1000,
    ttl: TTL,
    fingerprint: 'one',
    ...io,
    load: async () => {
      scans += 1
      return catalog([`app:${scans}`])
    },
  })
  await store.start()
  await store.running
  await ticks()
  const changed = create_catalog_store({
    config: CONFIG,
    cache_path: '/cache/catalog.json',
    now: () => 1000,
    ttl: TTL,
    fingerprint: 'two',
    ...io,
    load: async () => {
      scans += 1
      return catalog([`app:${scans}`])
    },
  })
  const started = await changed.start()
  assert.equal(started, null)
  await changed.running
  store.dispose()
  changed.dispose()
})
