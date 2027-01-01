// popup-prefetch — the native popup caches prefetched snapshots and adopts them
// on open/update instead of reloading or waiting for a fresh render.

import { assert, test } from 'test:runner'
import { readFile } from 'rt:io'

const source_of = (relative) => readFile(new URL(relative, import.meta.url).pathname, { encoding: 'utf8' })
const window_source = await source_of('../native/popup/popup_window.c')
const cache_source = await source_of('../native/popup/popup_cache.c')
const snapshot_source = await source_of('../native/popup/popup_snapshot.c')
const document_source = await source_of('../native/popup/popup_document.c')

const body_of = (source, name) => {
  const definition = new RegExp(`^[A-Za-z_][A-Za-z0-9_ *]*\\b${name}\\s*\\(`, 'm').exec(source)
  assert.ok(definition !== null, `${name} exists`)
  const open = source.indexOf('{', definition.index)
  let depth = 0
  for (let at = open; at < source.length; at += 1) {
    if (source[at] === '{') depth += 1
    if (source[at] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(open, at + 1)
    }
  }
  return ''
}

test('an accepted snapshot is stored in the document cache and completes a prefetch', () => {
  const on_snapshot = body_of(snapshot_source, 'dx_on_snapshot')
  assert.ok(on_snapshot.includes('dx_surface_store(surface)'))
  assert.ok(on_snapshot.includes('dx_cache_store('))
  assert.ok(on_snapshot.includes('dx_prefetch_ready('))
  assert.ok(on_snapshot.includes('dx_prefetch_pump_soon()'))
})

test('prefetch jobs are serialized so one WebView does not thrash between menus', () => {
  assert.ok(cache_source.includes('dx_prefetch_enqueue('))
  assert.ok(cache_source.includes('dx_prefetch_busy'))
  assert.ok(cache_source.includes('dx_prefetch_start('))
  const pump = body_of(cache_source, 'dx_prefetch_pump')
  assert.ok(pump.includes('dx_window_visible() || dx_is_open()'))
  assert.ok(pump.includes('dx_prefetch_start('))
  const prefetch = body_of(cache_source, 'dx_prefetch_window')
  assert.ok(prefetch.includes('dx_prefetch_enqueue('))
  assert.ok(prefetch.includes('dx_cache_has('))
})

test('opening a cached document adopts the stored surface before any fresh load', () => {
  const show = body_of(window_source, 'dx_show_window')
  const cache_at = show.indexOf('dx_cache_adopt(')
  const fresh_at = show.indexOf('fresh = !dx_document_is')
  assert.ok(cache_at >= 0, 'open checks the cache')
  assert.ok(fresh_at >= 0 && cache_at < fresh_at, 'cache adoption precedes the fresh-load path')
  const adopt = body_of(cache_source, 'dx_cache_adopt')
  assert.ok(adopt.includes('dx_cache_take('))
  assert.ok(adopt.includes('dx_surface_store(surface)'))
  assert.ok(adopt.includes('dx_show_now()'))
})

test('updating to a cached document adopts it without clearing or reloading first', () => {
  const update = body_of(document_source, 'dx_set_document')
  assert.ok(update.includes('dx_cache_adopt('))
  assert.ok(update.indexOf('dx_cache_adopt(') < update.indexOf('dx_document_load('))
})

test('adopting a cached document already resident in the WebView skips a WebKit reload', () => {
  const load = body_of(document_source, 'dx_document_load')
  assert.ok(load.includes('reusable = same && quiet'), 'only a quiet same-document adoption is reusable')
  assert.ok(load.includes('dx_load_done') && load.includes('dx_offscreen_fits(width, height)'))
  assert.ok(load.includes('if (reusable') && load.includes('dx_load_html_mode'), 'the reload is conditional')
})

test('a cached surface is keyed by document identity ignoring the sequence and size', () => {
  assert.ok(cache_source.includes('dx_html_same(entry->html, html)'))
  assert.ok(cache_source.includes('entry->width == width && entry->height == height'))
  assert.ok(cache_source.includes('DX_CACHE_ENTRIES'))
})
