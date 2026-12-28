// install-verify — `dominux verify` checks the manifest and the materialized native libraries.

import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, writeFile } from 'rt:io'
import { sha256 } from '../tools/cli/manifest.js'
import { find_native_in, NATIVE_LIBS, SHIM_NAME } from '../tools/cli/layout.js'
import { verify } from '../tools/cli/update.js'

let serial = 0

const the_error = (error) => error
const encoder = new TextEncoder()
const native_root = new URL('../native', import.meta.url).pathname

const temp_dir = async () => {
  const dir = `/tmp/dominux-verify-${Date.now()}-${serial++}`
  await mkdir(dir)
  return dir
}

const native_bytes = async (library) => {
  const found = await find_native_in(native_root, library.name)
  if (found === null) return null
  return readFile(found).catch(the_error)
}

const make_root = async () => {
  const root = await temp_dir()
  await mkdir(`${root}/bin`)
  await mkdir(`${root}/lib`)
  await mkdir(`${root}/share`)
  await mkdir(`${root}/share/dominux`)
  const binary = encoder.encode('compiled-binary')
  await writeFile(`${root}/bin/dominux`, binary)
  const libs = []
  let unavailable = false
  for (const library of NATIVE_LIBS) {
    if (library.required === false) continue
    const bytes = await native_bytes(library)
    if (bytes === null || bytes instanceof Error) {
      unavailable = true
      continue
    }
    await writeFile(`${root}/lib/${library.name}`, bytes)
    libs.push({ name: library.name, bytes })
  }
  return { root, binary, libs, unavailable }
}

const write_manifest = async (root, files) => {
  const record = { name: 'dominux', version: '1.0', files: [] }
  for (const [path, bytes] of files) {
    record.files.push({ path, sha256: await sha256(bytes), mode: '0755', size: bytes.length })
  }
  await writeFile(`${root}/share/dominux/manifest.json`, JSON.stringify(record))
}

await test('verify accepts a matching manifest and materialized native libraries', async () => {
  const fixture = await make_root()
  if (fixture.unavailable) {
    await remove(fixture.root, { recursive: true })
    return
  }
  await write_manifest(fixture.root, [['bin/dominux', fixture.binary]])
  const code = await verify([], { root: fixture.root })
  assert.equal(code, 0)
  await remove(fixture.root, { recursive: true })
})

await test('verify fails when a required native library is missing', async () => {
  const fixture = await make_root()
  if (fixture.unavailable) {
    await remove(fixture.root, { recursive: true })
    return
  }
  await write_manifest(fixture.root, [['bin/dominux', fixture.binary]])
  await remove(`${fixture.root}/lib/${SHIM_NAME}`)
  const code = await verify([], { root: fixture.root })
  assert.equal(code, 1)
  await remove(fixture.root, { recursive: true })
})

await test('verify fails when a materialized native library does not match the manifest', async () => {
  const fixture = await make_root()
  if (fixture.unavailable) {
    await remove(fixture.root, { recursive: true })
    return
  }
  const shim = fixture.libs.find((entry) => entry.name === SHIM_NAME)
  await write_manifest(fixture.root, [
    ['bin/dominux', fixture.binary],
    [`lib/${SHIM_NAME}`, shim.bytes],
  ])
  await writeFile(`${fixture.root}/lib/${SHIM_NAME}`, encoder.encode('altered'))
  const code = await verify([], { root: fixture.root })
  assert.equal(code, 1)
  await remove(fixture.root, { recursive: true })
})
