// install-native — manifest library copying, optional popup tolerance and the manifest written for compiled installs.

import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, writeFile } from 'rt:io'
import { sha256 } from '../tools/cli/manifest.js'
import { TREE_ITEMS } from '../tools/cli/layout.js'
import { copy_libraries, copy_share_docs, write_install_manifest } from '../tools/cli/install.js'

let serial = 0

const the_error = (error) => error
const encoder = new TextEncoder()

const temp_dir = async () => {
  const dir = `/tmp/dominux-install-${Date.now()}-${serial++}`
  await mkdir(dir)
  return dir
}

await test('copy_libraries copies manifest entries, accepts aliases and tolerates absent popup', async () => {
  const root = await temp_dir()
  await mkdir(`${root}/share`)
  await mkdir(`${root}/share/native`)
  const bytes = encoder.encode('shim-bytes')
  const hash = await sha256(bytes)
  await writeFile(`${root}/share/native/libdominux.so`, bytes)
  const libraries = [
    { name: 'libdominux.so.1', aliases: ['libdominux.so'], required: true, sha256: hash },
    { name: 'libdominux-popup.so.1', aliases: ['libdominux-popup.so'], required: false, sha256: null },
  ]
  const staging = `${root}/staging`
  await mkdir(staging)
  const copied = await copy_libraries(staging, {}, { share: `${root}/share`, libraries })
  assert.deepEqual(copied, ['libdominux.so.1'])
  const target = await readFile(`${staging}/lib/libdominux.so.1`)
  assert.deepEqual([...target], [...bytes])
  const popup = await readFile(`${staging}/lib/libdominux-popup.so.1`).catch(the_error)
  assert.ok(popup instanceof Error)
  await remove(root, { recursive: true })
})

await test('copy_libraries copies an optional popup when present', async () => {
  const root = await temp_dir()
  await mkdir(`${root}/share`)
  await mkdir(`${root}/share/native`)
  const shim = encoder.encode('shim')
  const popup_bytes = encoder.encode('popup')
  await writeFile(`${root}/share/native/libdominux.so.1`, shim)
  await writeFile(`${root}/share/native/libdominux-popup.so.1`, popup_bytes)
  const libraries = [
    { name: 'libdominux.so.1', aliases: ['libdominux.so'], required: true, sha256: await sha256(shim) },
    {
      name: 'libdominux-popup.so.1',
      aliases: ['libdominux-popup.so'],
      required: false,
      sha256: await sha256(popup_bytes),
    },
  ]
  const staging = `${root}/staging`
  await mkdir(staging)
  const copied = await copy_libraries(staging, {}, { share: `${root}/share`, libraries })
  assert.deepEqual(copied, ['libdominux.so.1', 'libdominux-popup.so.1'])
  assert.deepEqual([...await readFile(`${staging}/lib/libdominux-popup.so.1`)], [...popup_bytes])
  await remove(root, { recursive: true })
})

await test('copy_libraries skips a library whose bytes do not match the manifest hash', async () => {
  const root = await temp_dir()
  await mkdir(`${root}/share`)
  await mkdir(`${root}/share/native`)
  await writeFile(`${root}/share/native/libdominux.so.1`, encoder.encode('tampered'))
  const libraries = [
    { name: 'libdominux.so.1', aliases: ['libdominux.so'], required: true, sha256: '0'.repeat(64) },
  ]
  const staging = `${root}/staging`
  await mkdir(staging)
  const copied = await copy_libraries(staging, {}, { share: `${root}/share`, libraries })
  assert.deepEqual(copied, [])
  const target = await readFile(`${staging}/lib/libdominux.so.1`).catch(the_error)
  assert.ok(target instanceof Error)
  await remove(root, { recursive: true })
})

await test('write_install_manifest writes a verifiable manifest for a compiled install', async () => {
  const root = await temp_dir()
  const staging = `${root}/staging`
  await mkdir(staging)
  await mkdir(`${staging}/bin`)
  await mkdir(`${staging}/lib`)
  const binary = encoder.encode('compiled-binary')
  const lib = encoder.encode('shim-binary')
  await writeFile(`${staging}/bin/dominux`, binary)
  await writeFile(`${staging}/lib/libdominux.so.1`, lib)
  const manifest = await write_install_manifest(
    staging,
    { commit: 'abc123', builtAt: '2026-01-01T00:00:00Z' },
    { version: '9.9.9', flags: {} },
  )
  assert.equal(manifest.version, '9.9.9')
  assert.equal(manifest.commit, 'abc123')
  const stored = JSON.parse(await readFile(`${staging}/share/dominux/manifest.json`, { encoding: 'utf8' }))
  const paths = stored.files.map((entry) => entry.path).sort()
  assert.deepEqual(paths, ['bin/dominux', 'lib/libdominux.so.1'])
  const shim = stored.files.find((entry) => entry.path === 'lib/libdominux.so.1')
  assert.equal(shim.sha256, await sha256(lib))
  assert.equal(await write_install_manifest(staging, {}, { version: '9.9.9', flags: { dryRun: true } }), null)
  await remove(root, { recursive: true })
})

await test('copy_libraries falls back to sha256sum when crypto.subtle is unavailable', async () => {
  const root = await temp_dir()
  await mkdir(`${root}/share`)
  await mkdir(`${root}/share/native`)
  const bytes = encoder.encode('shim-bytes')
  const hash = await sha256(bytes)
  await writeFile(`${root}/share/native/libdominux.so.1`, bytes)
  const staging = `${root}/staging`
  await mkdir(staging)
  const libraries = [{ name: 'libdominux.so.1', aliases: ['libdominux.so'], required: true, sha256: hash }]
  const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  Object.defineProperty(globalThis, 'crypto', { value: { subtle: null }, configurable: true, writable: true })
  try {
    const copied = await copy_libraries(staging, {}, { share: `${root}/share`, libraries })
    assert.deepEqual(copied, ['libdominux.so.1'])
  } finally {
    Object.defineProperty(globalThis, 'crypto', original)
    await remove(root, { recursive: true })
  }
})

await test('compiled installs materialize share notices and docs into the manifest', async () => {
  assert.ok(TREE_ITEMS.includes('THIRD_PARTY_NOTICES.md'))
  const root = await temp_dir()
  const source = `${root}/embedded`
  const staging = `${root}/staging`
  await mkdir(source)
  await mkdir(staging)
  await writeFile(`${source}/THIRD_PARTY_NOTICES.md`, '# notices\nlibdominux.so.1 MIT\n')
  await writeFile(`${source}/LICENSE`, 'MIT\n')
  const copied = await copy_share_docs(staging, {}, { source })
  assert.deepEqual(copied.sort(), ['LICENSE', 'THIRD_PARTY_NOTICES.md'])
  const notice = await readFile(`${staging}/share/dominux/THIRD_PARTY_NOTICES.md`, { encoding: 'utf8' })
  assert.equal(notice, '# notices\nlibdominux.so.1 MIT\n')
  const manifest = await write_install_manifest(staging, {}, { version: '9.9.9', flags: {} })
  const paths = manifest.files.map((entry) => entry.path).sort()
  assert.ok(paths.includes('share/dominux/THIRD_PARTY_NOTICES.md'))
  assert.ok(paths.includes('share/dominux/LICENSE'))
  await remove(root, { recursive: true })
})
