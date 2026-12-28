// native-resolver — candidate order, alias handling and Error-valued failures.

import { assert, test } from 'test:runner'
import { mkdir, remove, writeFile } from 'rt:io'
import { candidate_paths, open_native, resolve_path } from '../src/backend/native.js'

let serial = 0

const temp_dir = async () => {
  const dir = `/tmp/dominux-native-${Date.now()}-${serial++}`
  await mkdir(dir)
  return dir
}

const noop = () => {}

await test('candidates follow the env override, lib dir, search dirs and bare soname', async () => {
  const root = await temp_dir()
  await mkdir(`${root}/libdir`)
  await mkdir(`${root}/installed`)
  const environment = {
    DOMINUX_SHIM: `${root}/env/libdominux.so.1`,
    DOMINUX_NATIVE_LIB_DIR: `${root}/libdir`,
  }
  const paths = await candidate_paths('libdominux.so.1', {
    env: 'DOMINUX_SHIM',
    aliases: ['libdominux.so'],
    get_env: (key) => environment[key] ?? null,
    dirs: [`${root}/installed`, 'native'],
  })
  assert.deepEqual(paths, [
    `${root}/env/libdominux.so.1`,
    `${root}/libdir/libdominux.so.1`,
    `${root}/libdir/libdominux.so`,
    `${root}/installed/libdominux.so.1`,
    `${root}/installed/libdominux.so`,
    'native/libdominux.so.1',
    'native/libdominux.so',
    'libdominux.so.1',
  ])
  await remove(root, { recursive: true })
})

await test('resolve_path picks the first existing candidate and accepts aliases', async () => {
  const root = await temp_dir()
  await mkdir(`${root}/installed`)
  await mkdir(`${root}/layout`)
  await writeFile(`${root}/installed/libdominux.so`, new Uint8Array([1]))
  await writeFile(`${root}/layout/libdominux.so.1`, new Uint8Array([2]))
  const options = { aliases: ['libdominux.so'], get_env: () => null }
  const alias = await resolve_path('libdominux.so.1', {
    ...options,
    dirs: [`${root}/installed`, `${root}/layout`],
  })
  assert.equal(alias, `${root}/installed/libdominux.so`)
  const canonical = await resolve_path('libdominux.so.1', { ...options, dirs: [`${root}/layout`] })
  assert.equal(canonical, `${root}/layout/libdominux.so.1`)
  const missing = await resolve_path('libdominux.so.1', { ...options, dirs: [`${root}/none`] })
  assert.equal(missing, null)
  await remove(root, { recursive: true })
})

await test('a nonexistent env override falls through to the next candidate', async () => {
  const root = await temp_dir()
  await mkdir(`${root}/installed`)
  await writeFile(`${root}/installed/libdominux.so.1`, new Uint8Array([3]))
  const chosen = await resolve_path('libdominux.so.1', {
    env: 'DOMINUX_SHIM',
    aliases: ['libdominux.so'],
    get_env: (key) => (key === 'DOMINUX_SHIM' ? `${root}/missing/libdominux.so.1` : null),
    dirs: [`${root}/installed`],
  })
  assert.equal(chosen, `${root}/installed/libdominux.so.1`)
  await remove(root, { recursive: true })
})

await test('open_native returns an Error value when no candidate opens', async () => {
  const opened = await open_native('libdominux-missing.so.1', {
    env: 'DOMINUX_POPUP',
    aliases: ['libdominux-missing.so'],
    get_env: (key) => (key === 'DOMINUX_POPUP' ? '/nonexistent/libdominux-missing.so.1' : null),
    dirs: [],
  })
  assert.ok(opened instanceof Error)
})

await test('open_native binds a symbol table and returns lib and symbols', async () => {
  const opened = await open_native('libc.so.6', {
    get_env: () => null,
    dirs: [],
    symbols: { strlen: ['strlen', 'i64(str)'] },
  })
  assert.ok(!(opened instanceof Error))
  assert.equal(typeof opened.symbols.strlen, 'function')
  assert.equal(Number(await opened.symbols.strlen('hello')), 5)
  await opened.lib.close().catch(noop)
})
