// doctor-native — native library, module, third-party and optional dependency rows.

import { test, assert } from 'test:runner'
import { mkdir, remove, writeFile } from 'rt:io'
import { sha256 } from '../tools/cli/manifest.js'
import {
  modules_check,
  native_libs_check,
  optional_deps_check,
  third_party_check,
} from '../tools/cli/doctor.js'

let serial = 0

const encoder = new TextEncoder()

const temp_dir = async () => {
  const dir = `/tmp/dominux-doctor-native-${Date.now()}-${serial++}`
  await mkdir(dir)
  return dir
}

await test('native-libs reports an absent optional popup as degraded, not a failure', async () => {
  const root = await temp_dir()
  await mkdir(`${root}/lib`)
  await writeFile(`${root}/lib/libdominux.so.1`, encoder.encode('shim'))
  const libraries = [
    { name: 'libdominux.so.1', aliases: ['libdominux.so'], required: true, sha256: null },
    { name: 'libdominux-popup.so.1', aliases: ['libdominux-popup.so'], required: false, sha256: null },
  ]
  const row = await native_libs_check({ dir: `${root}/lib`, libraries })
  assert.equal(row.name, 'native-libs')
  assert.equal(row.ok, true)
  assert.ok(row.detail.includes('degraded'))
  assert.ok(row.detail.includes('libdominux-popup.so.1'))
  await remove(root, { recursive: true })
})

await test('native-libs fails for a missing required library or a hash mismatch', async () => {
  const root = await temp_dir()
  await mkdir(`${root}/lib`)
  const required = [
    { name: 'libdominux.so.1', aliases: ['libdominux.so'], required: true, sha256: null },
  ]
  const missing = await native_libs_check({ dir: `${root}/lib`, libraries: required })
  assert.equal(missing.ok, false)
  assert.ok(missing.detail.includes('missing libdominux.so.1'))

  const bytes = encoder.encode('shim')
  await writeFile(`${root}/lib/libdominux.so.1`, bytes)
  const mismatch = await native_libs_check({
    dir: `${root}/lib`,
    libraries: [{ ...required[0], sha256: '0'.repeat(64) }],
  })
  assert.equal(mismatch.ok, false)
  assert.ok(mismatch.detail.includes('hash mismatch libdominux.so.1'))

  const matched = await native_libs_check({
    dir: `${root}/lib`,
    libraries: [{ ...required[0], sha256: await sha256(bytes) }],
  })
  assert.equal(matched.ok, true)
  await remove(root, { recursive: true })
})

await test('modules checks the manifest build id and every module hash', async () => {
  const root = await temp_dir()
  const bytes = encoder.encode('module-binary')
  const hash = await sha256(bytes)
  await writeFile(`${root}/libdemo.so`, bytes)
  await writeFile(
    `${root}/modules.manifest`,
    `# jsrex modules v1\nbuild dev\nrt:demo libdemo.so ${hash}\n`,
  )
  const ok = await modules_check({ dir: root })
  assert.equal(ok.name, 'modules')
  assert.equal(ok.ok, true)
  assert.ok(ok.detail.includes('1 modules'))
  assert.ok(ok.detail.includes('build dev'))

  await writeFile(`${root}/libdemo.so`, encoder.encode('tampered'))
  const mismatch = await modules_check({ dir: root })
  assert.equal(mismatch.ok, false)
  assert.ok(mismatch.detail.includes('hash mismatch libdemo.so'))

  await remove(`${root}/libdemo.so`)
  const missing = await modules_check({ dir: root })
  assert.equal(missing.ok, false)
  assert.ok(missing.detail.includes('missing libdemo.so'))
  await remove(root, { recursive: true })
})

await test('modules verification falls back to sha256sum when crypto.subtle is unavailable', async () => {
  const root = await temp_dir()
  const bytes = encoder.encode('module-binary')
  const hash = await sha256(bytes)
  await writeFile(`${root}/libdemo.so`, bytes)
  await writeFile(`${root}/modules.manifest`, `# jsrex modules v1\nbuild dev\nrt:demo libdemo.so ${hash}\n`)
  const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  Object.defineProperty(globalThis, 'crypto', { value: { subtle: null }, configurable: true, writable: true })
  try {
    const row = await modules_check({ dir: root })
    assert.equal(row.ok, true, row.detail)
  } finally {
    Object.defineProperty(globalThis, 'crypto', original)
    await remove(root, { recursive: true })
  }
})

await test('native-libs verification falls back to sha256sum when crypto.subtle is unavailable', async () => {
  const root = await temp_dir()
  await mkdir(`${root}/lib`)
  const bytes = encoder.encode('shim')
  const hash = await sha256(bytes)
  await writeFile(`${root}/lib/libdominux.so.1`, bytes)
  const libraries = [{ name: 'libdominux.so.1', aliases: ['libdominux.so'], required: true, sha256: hash }]
  const original = Object.getOwnPropertyDescriptor(globalThis, 'crypto')
  Object.defineProperty(globalThis, 'crypto', { value: { subtle: null }, configurable: true, writable: true })
  try {
    const row = await native_libs_check({ dir: `${root}/lib`, libraries })
    assert.equal(row.ok, true, row.detail)
  } finally {
    Object.defineProperty(globalThis, 'crypto', original)
    await remove(root, { recursive: true })
  }
})

await test('modules fails when an installed tree has no modules manifest, but a dev checkout is healthy', async () => {
  const missing = await modules_check({
    root: '/tmp/dominux-doctor-missing',
    share: '/tmp/dominux-doctor-missing/share/dominux',
  })
  assert.equal(missing.ok, false)
  assert.ok(missing.detail.includes('missing'))
  const dev = await modules_check({ share: '/tmp/dominux-doctor-dev' })
  assert.equal(dev.ok, true)
  assert.ok(dev.detail.includes('dev checkout') || dev.detail.includes('no modules'))
})

await test('third-party requires notices for every manifest library', async () => {
  const root = await temp_dir()
  const notice = `${root}/THIRD_PARTY_NOTICES.md`
  const libraries = [
    { name: 'libdominux.so.1', license: 'MIT' },
    { name: 'libdominux-popup.so.1', license: 'MIT' },
  ]
  await writeFile(notice, '# notices\nlibdominux.so.1 MIT\n')
  const partial = await third_party_check({ path: notice, libraries })
  assert.equal(partial.name, 'third-party')
  assert.equal(partial.ok, false)
  assert.ok(partial.detail.includes('libdominux-popup.so.1'))

  await writeFile(notice, '# notices\nlibdominux.so.1 MIT\nlibdominux-popup.so.1 MIT\n')
  const ok = await third_party_check({ path: notice, libraries })
  assert.equal(ok.ok, true)

  const missing = await third_party_check({ path: `${root}/absent.md`, libraries })
  assert.equal(missing.ok, false)
  assert.ok(missing.detail.includes('missing'))
  await remove(root, { recursive: true })
})

await test('third-party resolves notices from the installed share tree', async () => {
  const root = await temp_dir()
  const share = `${root}/share/dominux`
  await mkdir(share)
  await writeFile(`${share}/THIRD_PARTY_NOTICES.md`, '# notices\nlibdominux.so.1 MIT\nlibdominux-popup.so.1 MIT\n')
  const libraries = [
    { name: 'libdominux.so.1', license: 'MIT' },
    { name: 'libdominux-popup.so.1', license: 'MIT' },
  ]
  const row = await third_party_check({ share, libraries })
  assert.equal(row.ok, true, row.detail)
  await remove(root, { recursive: true })
})

await test('optional-deps reports feature and system libraries as present or degraded', async () => {
  const root = await temp_dir()
  await mkdir(`${root}/lib`)
  await mkdir(`${root}/empty`)
  await writeFile(`${root}/lib/libdominux-wl.so.1`, encoder.encode('wl'))
  const present = await optional_deps_check({
    dir: `${root}/lib`,
    sys_libs: ['libpipewire-0.3.so.0', 'libxkbcommon.so.0'],
  })
  assert.equal(present.name, 'optional-deps')
  assert.equal(present.ok, true)
  assert.ok(present.detail.includes('wayland:present'))
  assert.ok(present.detail.includes('popup:degraded'))
  assert.ok(present.detail.includes('pipewire:present'))
  assert.ok(present.detail.includes('xkbcommon:present'))
  const bare = await optional_deps_check({ dir: `${root}/empty`, sys_libs: [] })
  assert.equal(bare.ok, true)
  assert.ok(bare.detail.includes('wayland:degraded'))
  assert.ok(bare.detail.includes('pipewire:degraded'))
  assert.ok(bare.detail.includes('xkbcommon:degraded'))
  await remove(root, { recursive: true })
})
