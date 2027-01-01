// launcher exec — command → argv, and argv → a spawned child. The spawner is
// injected so the tests never start a process.

import { assert, test } from 'test:runner'
import { argv_for, launch, perform } from '../src/launcher/exec.js'
import { valid_actions, valid_objects } from '../src/launcher/model.js'

const object = (raw) => valid_objects([raw])[0]
const action = (raw) => valid_actions([raw])[0]

const APP = object({
  id: 'app:term',
  type: 'application',
  label: 'Terminal',
  icon: 'utilities-terminal',
  payload: {
    path: '/usr/share/applications/term.desktop',
    exec: 'gnome-terminal %i %c %k %f',
    argv: [],
    terminal: false,
  },
})

const SHELL_APP = object({
  id: 'app:vim',
  type: 'application',
  label: 'Vim',
  payload: { path: '/usr/share/applications/vim.desktop', exec: 'vim %F', argv: [], terminal: true },
})

const FILE = object({ id: 'file:notes', type: 'file', label: 'notes.txt', payload: { path: '/home/u/notes.txt' } })

const COMMAND = object({ id: 'cmd:htop', type: 'command', label: 'htop', payload: { path: '/usr/bin/htop' } })

const HOST = object({ id: 'host:box', type: 'host', label: 'box', payload: {} })

const OPEN = action({ id: 'open', label: 'Open', types: ['application', 'file', 'folder'] })
const OPEN_WITH = action({ id: 'open-with', label: 'Open With', types: ['file'], indirect: 'application' })
const RUN = action({ id: 'run', label: 'Run', types: ['command'] })
const RUN_TERMINAL = action({ id: 'run-in-terminal', label: 'Run in Terminal', types: ['command'] })
const SSH = action({ id: 'ssh', label: 'SSH', types: ['host'], indirect: 'command' })
const REVEAL = action({ id: 'reveal', label: 'Reveal', types: ['file'] })
const PLAY = action({ id: 'play', label: 'Play', types: ['media'] })
const VIEW = action({ id: 'view', label: 'View', types: ['file'] })
const EDIT = action({ id: 'edit', label: 'Edit', types: ['file'] })
const COPY = action({ id: 'copy', label: 'Copy', types: ['file'], indirect: 'folder' })
const MOVE = action({ id: 'move', label: 'Move', types: ['file'], indirect: 'folder' })
const RENAME = action({ id: 'rename', label: 'Rename', types: ['file'], fields: [{ name: 'name' }] })
const TRASH = action({ id: 'trash', label: 'Trash', types: ['file'] })
const COMPRESS = action({ id: 'compress', label: 'Compress', types: ['file'] })
const COLLECTION_RUN = action({ id: 'collection-run', label: 'Run Collection', types: ['collection'] })
const WINDOW = action({
  id: 'new-window',
  label: 'New Window',
  types: ['application'],
  exec: 'gnome-terminal --window',
})

const MEDIA = object({ id: 'media:clip', type: 'media', label: 'clip.mp4', payload: { path: '/v/clip.mp4' } })
const FOLDER = object({ id: 'folder:dest', type: 'folder', label: 'dest', payload: { path: '/dest' } })
const COLLECTION = object({
  id: 'collection:faves',
  type: 'collection',
  label: 'Faves',
  payload: { paths: ['/a', '/b'], query: null },
})
const QUERY_COLLECTION = object({
  id: 'collection:rust',
  type: 'collection',
  label: 'Rust',
  payload: { paths: ['/a'], query: 'rust' },
})

test('an application open expands its field codes and drops the file slot', () => {
  const argv = argv_for({ object: APP, action: OPEN, indirect: null })
  assert.deepEqual(argv, [
    'gnome-terminal',
    '--icon',
    'utilities-terminal',
    'Terminal',
    '/usr/share/applications/term.desktop',
  ])
})

test('Terminal=true wraps the command in the configured terminal', () => {
  const argv = argv_for({ object: SHELL_APP, action: OPEN, indirect: null }, { terminal: ['foot'] })
  assert.deepEqual(argv, ['foot', '-e', 'vim'])
  assert.deepEqual(argv_for({ object: SHELL_APP, action: OPEN, indirect: null }), ['xterm', '-e', 'vim'])
})

test('a desktop action carries its own Exec string', () => {
  assert.deepEqual(argv_for({ object: APP, action: WINDOW, indirect: null }), ['gnome-terminal', '--window'])
})

test('a file opens through xdg-open and reveals through its directory', () => {
  assert.deepEqual(argv_for({ object: FILE, action: OPEN, indirect: null }), ['xdg-open', '/home/u/notes.txt'])
  assert.deepEqual(argv_for({ object: FILE, action: REVEAL, indirect: null }), ['xdg-open', '/home/u'])
})

test('open-with expands the chosen application with the direct file', () => {
  const argv = argv_for({ object: FILE, action: OPEN_WITH, indirect: APP })
  assert.deepEqual(argv, [
    'gnome-terminal',
    '--icon',
    'utilities-terminal',
    'Terminal',
    '/usr/share/applications/term.desktop',
    '/home/u/notes.txt',
  ])
  assert.equal(argv_for({ object: FILE, action: OPEN_WITH, indirect: null }), null)
})

test('commands run directly or in a terminal', () => {
  assert.deepEqual(argv_for({ object: COMMAND, action: RUN, indirect: null }), ['/usr/bin/htop'])
  assert.deepEqual(argv_for({ object: COMMAND, action: RUN_TERMINAL, indirect: null }, { terminal: ['st'] }), [
    'st',
    '-e',
    '/usr/bin/htop',
  ])
})

test('ssh takes the host label and an optional argument', () => {
  assert.deepEqual(argv_for({ object: HOST, action: SSH, indirect: null }), ['ssh', 'box'])
  assert.deepEqual(argv_for({ object: HOST, action: SSH, indirect: COMMAND }), ['ssh', 'box', 'htop'])
})

test('an unknown verb or an argument that cannot fill has no argv', () => {
  assert.equal(argv_for({ object: APP, action: action({ id: 'nope', label: 'Nope' }), indirect: null }), null)
  assert.equal(argv_for({ object: object({ id: 'f', type: 'file', label: 'x', payload: {} }), action: OPEN }), null)
})

test('media verbs open the file and compress builds a tar argv', () => {
  assert.deepEqual(argv_for({ object: MEDIA, action: PLAY, indirect: null }), ['xdg-open', '/v/clip.mp4'])
  assert.deepEqual(argv_for({ object: FILE, action: VIEW, indirect: null }), ['xdg-open', '/home/u/notes.txt'])
  assert.deepEqual(argv_for({ object: FILE, action: EDIT, indirect: null }), ['xdg-open', '/home/u/notes.txt'])
  assert.deepEqual(argv_for({ object: FILE, action: COMPRESS, indirect: null }), [
    'tar',
    '--zstd',
    '-cf',
    '/home/u/notes.txt.tar.zst',
    '-C',
    '/home/u',
    'notes.txt',
  ])
})

test('a collection opens its first path, unless it carries a query', () => {
  assert.deepEqual(argv_for({ object: COLLECTION, action: COLLECTION_RUN, indirect: null }), ['xdg-open', '/a'])
  assert.equal(argv_for({ object: QUERY_COLLECTION, action: COLLECTION_RUN, indirect: null }), null)
})

const fake_io = (tree = {}) => {
  const calls = []
  const io = {
    async stat(path) {
      const entry = tree[path]
      return entry === undefined
        ? null
        : { is_dir: entry.dir === true, is_file: entry.dir !== true, size: entry.size ?? 0 }
    },
    async readFile(path) {
      calls.push(['read', path])
      return tree[path]?.bytes ?? new Uint8Array()
    },
    async writeFile(path, bytes) {
      calls.push(['write', path, bytes])
      tree[path] = { bytes }
    },
    async mkdir(path) {
      calls.push(['mkdir', path])
      tree[path] = { dir: true }
    },
    async readDir(path) {
      calls.push(['list', path])
      return tree[path]?.children ?? []
    },
    async rename(from, to) {
      calls.push(['rename', from, to])
      tree[to] = tree[from]
      delete tree[from]
    },
    async remove(path) {
      calls.push(['remove', path])
      delete tree[path]
    },
  }
  return { io, calls, tree }
}

test('copy joins the object name onto the destination folder and returns the result object', async () => {
  const fake = fake_io({ '/home/u/notes.txt': { bytes: Uint8Array.from([1, 2]) }, '/dest': { dir: true } })
  const result = await perform({ object: FILE, action: COPY, indirect: FOLDER }, { io: fake.io })
  assert.equal(result.id, 'file:/dest/notes.txt')
  assert.equal(result.payload.path, '/dest/notes.txt')
  assert.equal(result.source, 'transform')
  assert.deepEqual(fake.calls, [['read', '/home/u/notes.txt'], ['write', '/dest/notes.txt', Uint8Array.from([1, 2])]])
})

test('copy and move refuse a missing destination with an Error value', async () => {
  const fake = fake_io({})
  const copied = await perform({ object: FILE, action: COPY, indirect: null }, { io: fake.io })
  const moved = await perform({ object: FILE, action: MOVE, indirect: null }, { io: fake.io })
  assert.ok(copied instanceof Error)
  assert.ok(moved instanceof Error)
  assert.deepEqual(fake.calls, [])
})

test('move renames within the filesystem and falls back to copy plus remove', async () => {
  const direct = fake_io({ '/src/a': { bytes: Uint8Array.from([9]) }, '/dest': { dir: true } })
  const moved_direct = await perform({
    object: object({ id: 'f', label: 'a', payload: { path: '/src/a' } }),
    action: MOVE,
    indirect: FOLDER,
  }, { io: direct.io })
  assert.equal(moved_direct.id, 'file:/dest/a')
  assert.equal(moved_direct.payload.path, '/dest/a')
  assert.deepEqual(direct.calls, [['rename', '/src/a', '/dest/a']])

  const fallback = fake_io({ '/src/b': { bytes: Uint8Array.from([8]) }, '/dest': { dir: true } })
  fallback.io.rename = async (from, to) => {
    fallback.calls.push(['rename', from, to])
    throw new Error('cross-device')
  }
  const moved = object({ id: 'f', label: 'b', payload: { path: '/src/b' } })
  const moved_fallback = await perform({ object: moved, action: MOVE, indirect: FOLDER }, { io: fallback.io })
  assert.equal(moved_fallback.payload.path, '/dest/b')
  assert.deepEqual(fallback.calls, [
    ['rename', '/src/b', '/dest/b'],
    ['read', '/src/b'],
    ['write', '/dest/b', Uint8Array.from([8])],
    ['remove', '/src/b'],
  ])
})

test('rename reads the new name field and rejects an empty one', async () => {
  const fake = fake_io({ '/home/u/notes.txt': { bytes: new Uint8Array() } })
  const ok = await perform(
    { object: FILE, action: RENAME, indirect: null, fields: [{ name: 'name', value: 'renamed.txt' }] },
    { io: fake.io },
  )
  assert.equal(ok.id, 'file:/home/u/renamed.txt')
  assert.equal(ok.payload.path, '/home/u/renamed.txt')
  assert.deepEqual(fake.calls, [['rename', '/home/u/notes.txt', '/home/u/renamed.txt']])

  const missing = await perform({ object: FILE, action: RENAME, fields: [] }, { io: fake.io })
  assert.ok(missing instanceof Error)
})

test('a file verb result feeds the next verb in a pipeline', async () => {
  const fake = fake_io({ '/home/u/notes.txt': { bytes: Uint8Array.from([1, 2]) }, '/dest': { dir: true } })
  const copied = await perform({ object: FILE, action: COPY, indirect: FOLDER }, { io: fake.io })
  const renamed = await perform(
    { object: copied, action: RENAME, fields: [{ name: 'name', value: 'final.txt' }] },
    { io: fake.io },
  )
  assert.equal(renamed.id, 'file:/dest/final.txt')
  assert.equal(renamed.payload.path, '/dest/final.txt')
  assert.equal(renamed.source, 'transform')
  assert.deepEqual(fake.calls.at(-1), ['rename', '/dest/notes.txt', '/dest/final.txt'])
})

test('trash moves the file into the XDG trash and writes a trashinfo', async () => {
  const tree = { '/src/a.txt': { bytes: Uint8Array.from([1]) } }
  const fake = fake_io(tree)
  const ok = await perform(
    { object: object({ id: 'f', label: 'a.txt', payload: { path: '/src/a.txt' } }), action: TRASH },
    { io: fake.io, dataHome: '/data', now: () => new Date(2024, 0, 2, 3, 4, 5).getTime() },
  )
  assert.equal(ok, true)
  assert.deepEqual(fake.calls.slice(0, 3), [
    ['mkdir', '/data/Trash/files'],
    ['mkdir', '/data/Trash/info'],
    ['rename', '/src/a.txt', '/data/Trash/files/a.txt'],
  ])
  const info = fake.calls.find((call) => call[0] === 'write' && call[1] === '/data/Trash/info/a.txt.trashinfo')
  assert.ok(info !== undefined)
  assert.equal(info[2], '[Trash Info]\nPath=/src/a.txt\nDeletionDate=2024-01-02T03:04:05\n')
})

test('collection-run uses the browse callback or reports false', async () => {
  const seen = []
  const inspect = async () => ({ is_dir: true })
  const opened = await perform(
    { object: COLLECTION, action: COLLECTION_RUN, indirect: null },
    { inspect, browse: (target) => seen.push(target) },
  )
  assert.equal(opened, true)
  assert.deepEqual(seen[0].paths, ['/a', '/b'])
  assert.equal(seen[0].path, '/a')
  assert.equal(seen[0].query, '')
  assert.equal(await perform({ object: COLLECTION, action: COLLECTION_RUN }, { inspect }), false)

  const queried = []
  await perform(
    { object: QUERY_COLLECTION, action: COLLECTION_RUN },
    { inspect, browse: (target) => queried.push(target) },
  )
  assert.equal(queried[0].query, 'rust')
})

test('launch spawns once and reports failure as a value', async () => {
  const calls = []
  const ok = await launch(['/bin/true', 'a'], { spawn: (argv) => calls.push(argv) })
  assert.equal(ok, true)
  assert.deepEqual(calls, [['/bin/true', 'a']])

  assert.equal(
    await launch(['/bin/true'], {
      spawn: () => {
        throw new Error('no')
      },
    }),
    false,
  )
  assert.equal(await launch([], { spawn: () => calls.push([]) }), false)
  assert.equal(await launch([''], {}), false)
})

test('perform joins the verb to the spawner', async () => {
  const calls = []
  const launched = await perform(
    { object: COMMAND, action: RUN, indirect: null },
    { spawn: (argv) => calls.push(argv) },
  )
  assert.equal(launched, true)
  assert.deepEqual(calls, [['/usr/bin/htop']])
})

test('a failing perform reports false instead of throwing', async () => {
  const launched = await perform(
    { object: COMMAND, action: action({ id: 'unknown', label: 'Unknown' }), indirect: null },
    { spawn: () => true },
  )
  assert.equal(launched, false)
})
