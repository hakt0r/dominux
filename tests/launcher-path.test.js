// launcher path — executables on $PATH: directory order, name filters, the
// executable bit, and "first wins" dedupe.

import { assert, test } from 'test:runner'
import { is_executable, scan_path, search_dirs } from '../src/launcher/catalogs/path.js'

const env_of = (table) => (key) => table[key]

test('search dirs are $PATH followed by the user bins', () => {
  assert.deepEqual(search_dirs(env_of({ HOME: '/home/u', PATH: '/a:/b' })), [
    '/a',
    '/b',
    '/home/u/.local/bin',
    '/home/u/bin',
  ])
  assert.deepEqual(search_dirs(env_of({ HOME: '/home/u', PATH: '/a::/b' })), [
    '/a',
    '/b',
    '/home/u/.local/bin',
    '/home/u/bin',
  ])
})

test('only regular files with an executable bit qualify', () => {
  assert.equal(is_executable(null), false)
  assert.equal(is_executable({ is_file: false, mode: 0o100755 }), false)
  assert.equal(is_executable({ is_file: true, mode: 0o100644 }), false)
  assert.equal(is_executable({ is_file: true, mode: 0o100755 }), true)
})

const scan = (listing, modes, dirs = ['/a', '/b']) =>
  scan_path({
    dirs,
    list: async (dir) => listing[dir] ?? [],
    inspect: async (path) => modes[path] ?? null,
  })

test('a scan builds command objects and skips names that cannot be commands', async () => {
  const objects = await scan(
    { '/a': ['ls', '.hidden', 'with space', 'notes.txt'] },
    {
      '/a/ls': { is_file: true, mode: 0o100755 },
      '/a/.hidden': { is_file: true, mode: 0o100755 },
      '/a/with space': { is_file: true, mode: 0o100755 },
      '/a/notes.txt': { is_file: true, mode: 0o100644 },
    },
  )
  assert.deepEqual(objects.map((object) => object.id), ['cmd:ls'])
  assert.equal(objects[0].type, 'command')
  assert.equal(objects[0].detail, '/a')
  assert.deepEqual(objects[0].payload, { path: '/a/ls', name: 'ls' })
})

test('the first directory that has an executable wins', async () => {
  const objects = await scan(
    { '/a': ['tool'], '/b': ['tool', 'other'] },
    {
      '/a/tool': { is_file: true, mode: 0o100755 },
      '/b/tool': { is_file: true, mode: 0o100755 },
      '/b/other': { is_file: true, mode: 0o100755 },
    },
  )
  assert.deepEqual(objects.map((object) => object.payload.path), ['/a/tool', '/b/other'])
})

test('a non-executable in an early directory does not shadow a later one', async () => {
  const objects = await scan(
    { '/a': ['tool'], '/b': ['tool'] },
    { '/a/tool': { is_file: true, mode: 0o100644 }, '/b/tool': { is_file: true, mode: 0o100755 } },
  )
  assert.deepEqual(objects.map((object) => object.payload.path), ['/b/tool'])
})

test('dot and dash names are allowed', async () => {
  const objects = await scan(
    { '/a': ['g++', 'a.b', 'x-y'] },
    {
      '/a/g++': { is_file: true, mode: 0o100755 },
      '/a/a.b': { is_file: true, mode: 0o100755 },
      '/a/x-y': { is_file: true, mode: 0o100755 },
    },
  )
  assert.deepEqual(objects.map((object) => object.label), ['g++', 'a.b', 'x-y'])
})
