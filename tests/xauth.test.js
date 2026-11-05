// xauth — the MIT-MAGIC-COOKIE-1 entry layout and the Xauthority file writer.

import { test, assert } from 'test:runner'
import { mkdir, readFile, remove, stat } from 'rt:io'
import {
  COOKIE_BYTES,
  COOKIE_NAME,
  FAMILY_LOCAL,
  authority_entry,
  decode_entries,
  display_number,
  encode_entry,
  new_cookie,
  upsert_entry,
  write_authority,
} from '../tools/dm/xauth.js'

const cookie = Uint8Array.from({ length: 16 }, (_, index) => index)
const entry = { family: FAMILY_LOCAL, address: 'host', number: '1', name: COOKIE_NAME, data: cookie }

let counter = 0
const temp_dir = () => `/tmp/dominux-xauth-${Date.now()}-${counter++}`

await test('encode_entry writes big-endian length-prefixed fields', () => {
  const bytes = encode_entry(entry)
  assert.equal(bytes.length, 49)
  assert.deepEqual([...bytes.slice(0, 2)], [0x01, 0x00])
  assert.deepEqual([...bytes.slice(2, 8)], [0x00, 0x04, 0x68, 0x6f, 0x73, 0x74])
  assert.deepEqual([...bytes.slice(8, 11)], [0x00, 0x01, 0x31])
  assert.deepEqual([...bytes.slice(11, 31)], [0x00, 0x12, ...new TextEncoder().encode(COOKIE_NAME)])
  assert.deepEqual([...bytes.slice(31)], [0x00, 0x10, ...cookie])
})

await test('authority_entry turns a display into its number', () => {
  assert.equal(display_number(':1'), '1')
  assert.equal(display_number(':10.0'), '10')
  assert.equal(authority_entry({ address: 'host', display: ':2', data: cookie }).number, '2')
})

await test('decode_entries reads back the entry it encoded', () => {
  const decoded = decode_entries(encode_entry(entry))
  assert.equal(decoded.length, 1)
  assert.equal(decoded[0].family, FAMILY_LOCAL)
  assert.equal(decoded[0].address, 'host')
  assert.equal(decoded[0].number, '1')
  assert.equal(decoded[0].name, COOKIE_NAME)
  assert.deepEqual([...decoded[0].data], [...cookie])
})

await test('decode_entries rejects a truncated entry', () => {
  assert.deepEqual(decode_entries(new Uint8Array(0)), [])
  assert.equal(decode_entries(Uint8Array.of(0x01)), null)
  assert.equal(decode_entries(Uint8Array.of(0x01, 0x00, 0x00, 0x04, 0x68)), null)
})

await test('upsert_entry replaces the same display and keeps the others', () => {
  const other = { ...entry, number: '2' }
  const replacement = { ...entry, data: Uint8Array.from({ length: 16 }, () => 0xaa) }
  const merged = upsert_entry([other, entry], replacement)
  assert.equal(merged.length, 2)
  assert.equal(merged[0].number, '2')
  assert.deepEqual([...merged[1].data], [...replacement.data])
})

await test('new_cookie returns 16 random bytes', () => {
  const fresh = new_cookie()
  assert.equal(fresh.length, COOKIE_BYTES)
  assert.ok(fresh.some((value) => value !== 0))
})

await test('write_authority creates a 0600 file and preserves earlier entries', async () => {
  const dir = temp_dir()
  const path = `${dir}/Xauthority`
  await mkdir(dir)
  assert.equal(await write_authority(path, entry), path)
  const mode = await stat(path)
  assert.equal(mode.mode & 0o777, 0o600)
  const first = decode_entries(await readFile(path))
  assert.equal(first.length, 1)
  assert.deepEqual(await write_authority(path, { ...entry, number: '2' }), path)
  const both = decode_entries(await readFile(path))
  assert.deepEqual(both.map((item) => item.number), ['1', '2'])
  const mode_after = await stat(path)
  assert.equal(mode_after.mode & 0o777, 0o600)
  await remove(dir, { recursive: true })
})
