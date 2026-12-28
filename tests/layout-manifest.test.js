// layout-manifest — libs.manifest parsing, legacy fallback and hash-checked materialization.

import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, writeFile } from 'rt:io'
import { sha256 } from '../tools/cli/manifest.js'
import {
  LEGACY_NATIVE_LIBS,
  load_native_libs,
  materialize_all,
  materialize_native,
  native_candidates,
  native_libraries,
  NATIVE_LIBS,
  native_names,
  parse_libs_manifest,
  POPUP_LIB,
  SHIM_NAME,
  WAYLAND_LIB,
} from '../tools/cli/layout.js'

let serial = 0

const the_error = (error) => error

const temp_dir = async () => {
  const dir = `/tmp/dominux-layout-${Date.now()}-${serial++}`
  await mkdir(dir)
  return dir
}

const manifest_of = (libraries) => JSON.stringify({ version: 1, libraries })

const encoder = new TextEncoder()

await test('parse_libs_manifest normalizes entries and hashes', async () => {
  const parsed = await parse_libs_manifest(manifest_of([
    {
      name: 'libdominux.so.1',
      aliases: ['libdominux.so'],
      feature: 'shim',
      linkage: 'static',
      required: true,
      symbols: ['dx_*'],
      license: 'MIT',
      sha256: null,
    },
    {
      name: 'libdominux-popup.so.1',
      aliases: ['libdominux-popup.so'],
      feature: 'popup',
      linkage: 'static',
      required: false,
      symbols: ['dx_popup_*'],
      license: 'MIT',
      sha256: 'A'.repeat(64),
    },
  ]))
  assert.equal(parsed.length, 2)
  assert.equal(parsed[0].name, 'libdominux.so.1')
  assert.equal(parsed[0].required, true)
  assert.equal(parsed[0].sha256, null)
  assert.deepEqual([...parsed[0].aliases], ['libdominux.so'])
  assert.equal(parsed[1].required, false)
  assert.equal(parsed[1].sha256, 'a'.repeat(64))
})

await test('parse_libs_manifest rejects malformed manifests and fills aliases', async () => {
  assert.equal(await parse_libs_manifest('not json'), null)
  assert.equal(await parse_libs_manifest(JSON.stringify({ version: 2, libraries: [] })), null)
  assert.equal(await parse_libs_manifest(JSON.stringify({ version: 1, libraries: [] })), null)
  const parsed = await parse_libs_manifest(manifest_of([
    { name: 'libdominux-popup.so.1', required: false },
  ]))
  assert.equal(parsed[0].feature, 'popup')
  assert.equal(parsed[0].required, false)
  assert.deepEqual([...parsed[0].aliases], ['libdominux-popup.so'])
})

await test('load_native_libs falls back to the legacy entries when missing or malformed', async () => {
  const root = await temp_dir()
  const missing = await load_native_libs({ paths: [`${root}/nope/libs.manifest`] })
  assert.deepEqual(missing.map((entry) => entry.name), LEGACY_NATIVE_LIBS.map((entry) => entry.name))
  const malformed = `${root}/libs.manifest`
  await writeFile(malformed, '{broken')
  const fallback = await load_native_libs({ paths: [malformed] })
  assert.deepEqual(fallback.map((entry) => entry.name), ['libdominux.so.1', 'libdominux-wl.so.1'])
  await remove(root, { recursive: true })
})

await test('load_native_libs reads a valid manifest from the first usable path', async () => {
  const root = await temp_dir()
  const manifest = `${root}/libs.manifest`
  await writeFile(
    manifest,
    manifest_of([
      { name: 'libdominux.so.1', aliases: ['libdominux.so'], feature: 'shim', required: true },
      { name: 'libdominux-wl.so.1', aliases: ['libdominux-wl.so'], feature: 'wayland', required: false },
      { name: 'libdominux-popup.so.1', aliases: ['libdominux-popup.so'], feature: 'popup', required: false },
    ]),
  )
  const loaded = await load_native_libs({ paths: [`${root}/missing`, manifest] })
  assert.deepEqual(loaded.map((entry) => entry.feature), ['shim', 'wayland', 'popup'])
  await remove(root, { recursive: true })
})

await test('the manifest drives NATIVE_LIBS and the feature library names', () => {
  assert.ok(Array.isArray(NATIVE_LIBS))
  assert.equal(native_libraries(), NATIVE_LIBS)
  assert.equal(SHIM_NAME, NATIVE_LIBS.find((library) => library.feature === 'shim').name)
  assert.equal(WAYLAND_LIB, NATIVE_LIBS.find((library) => library.feature === 'wayland').name)
  assert.equal(POPUP_LIB, 'libdominux-popup.so.1')
  assert.ok(native_names(SHIM_NAME).includes(SHIM_NAME))
})

await test('native_candidates expands names and aliases across the given directories', async () => {
  const names = native_names(WAYLAND_LIB)
  const paths = await native_candidates(WAYLAND_LIB, { dirs: ['/a', '/b'] })
  assert.equal(paths.length, names.length * 2)
  assert.equal(paths[0], `/a/${names[0]}`)
  assert.equal(paths[names.length], `/b/${names[0]}`)
  assert.equal(paths[1], `/a/${names[1]}`)
})

await test('materialize_native copies a library and restores a tampered copy', async () => {
  const root = await temp_dir()
  await mkdir(`${root}/share`)
  await mkdir(`${root}/share/native`)
  const bytes = encoder.encode('fake-shim-bytes')
  const hash = await sha256(bytes)
  await writeFile(`${root}/share/native/libdominux.so.1`, bytes)
  const library = { name: 'libdominux.so.1', aliases: ['libdominux.so'], required: true, sha256: hash }
  const target = `${root}/lib`
  assert.equal(await materialize_native(library, target, { share: `${root}/share` }), true)
  assert.deepEqual([...await readFile(`${target}/libdominux.so.1`)], [...bytes])
  await writeFile(`${target}/libdominux.so.1`, encoder.encode('tampered'))
  assert.equal(await materialize_native(library, target, { share: `${root}/share` }), true)
  assert.deepEqual([...await readFile(`${target}/libdominux.so.1`)], [...bytes])
  await remove(root, { recursive: true })
})

await test('materialize_native reads an alias and rejects a bad manifest hash', async () => {
  const root = await temp_dir()
  await mkdir(`${root}/share`)
  await mkdir(`${root}/share/native`)
  const bytes = encoder.encode('popup-bytes')
  const hash = await sha256(bytes)
  await writeFile(`${root}/share/native/libdominux-popup.so`, bytes)
  const library = {
    name: 'libdominux-popup.so.1',
    aliases: ['libdominux-popup.so'],
    required: false,
    sha256: hash,
  }
  const target = `${root}/lib`
  assert.equal(await materialize_native(library, target, { share: `${root}/share` }), true)
  assert.deepEqual([...await readFile(`${target}/libdominux-popup.so.1`)], [...bytes])
  const bad = { ...library, sha256: '0'.repeat(64) }
  const target2 = `${root}/lib2`
  assert.equal(await materialize_native(bad, target2, { share: `${root}/share` }), false)
  const written = await readFile(`${target2}/libdominux-popup.so.1`).catch(the_error)
  assert.ok(written instanceof Error)
  await remove(root, { recursive: true })
})

await test('materialize_all copies all entries and tolerates a missing optional library', async () => {
  const root = await temp_dir()
  await mkdir(`${root}/share`)
  await mkdir(`${root}/share/native`)
  await writeFile(`${root}/share/native/libdominux.so.1`, encoder.encode('shim'))
  const libraries = [
    { name: 'libdominux.so.1', aliases: ['libdominux.so'], required: true, sha256: null },
    { name: 'libdominux-popup.so.1', aliases: ['libdominux-popup.so'], required: false, sha256: null },
  ]
  const dir = await materialize_all(`${root}/lib`, { share: `${root}/share`, libraries })
  assert.equal(dir, `${root}/lib`)
  assert.ok(!((await readFile(`${root}/lib/libdominux.so.1`).catch(the_error)) instanceof Error))
  assert.ok((await readFile(`${root}/lib/libdominux-popup.so.1`).catch(the_error)) instanceof Error)
  const missing_required = [
    { name: 'libdominux-absent.so.1', aliases: [], required: true, sha256: null },
  ]
  assert.equal(await materialize_all(`${root}/lib2`, { share: `${root}/share`, libraries: missing_required }), null)
  await remove(root, { recursive: true })
})
