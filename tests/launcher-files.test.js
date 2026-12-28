// launcher files — the shared walk, media typing, collection parsing, and the
// file verbs against a real temporary directory.

import { assert, test } from 'test:runner'
import { mkdir, readFile, remove, writeFile } from 'rt:io'
import { collection_object, collection_targets, parse_collections } from '../src/launcher/catalogs/collections.js'
import { catalog_walk, classify, scan_files } from '../src/launcher/catalogs/files.js'
import { media_object, scan_media } from '../src/launcher/catalogs/media.js'
import { parse_user_dirs, walk_roots } from '../src/launcher/catalogs/walk.js'
import {
  archive_argv,
  copy_entry,
  duplicate_entry,
  move_entry,
  rename_entry,
  trash_entry,
} from '../src/launcher/files.js'

const entry = (dir, name, kind) => ({ name, path: `${dir}/${name}`, kind })

test('user-dirs.dirs expands $HOME, reads the singular DOWNLOAD key and falls back', () => {
  const text = [
    'XDG_DESKTOP_DIR="$HOME/Desktop"',
    'XDG_DOCUMENTS_DIR="$HOME/Docs"',
    'XDG_DOWNLOAD_DIR="$HOME/Downloads"',
    'XDG_MUSIC_DIR="$HOME/Audio"',
    'XDG_PICTURES_DIR="$HOME/Images"',
    'XDG_VIDEOS_DIR="$HOME/Movies"',
  ].join('\n')
  assert.deepEqual(parse_user_dirs(text, '/home/u'), [
    '/home/u/Desktop',
    '/home/u/Docs',
    '/home/u/Downloads',
    '/home/u/Audio',
    '/home/u/Images',
    '/home/u/Movies',
  ])
  assert.deepEqual(parse_user_dirs('', '/home/u'), [
    '/home/u/Desktop',
    '/home/u/Documents',
    '/home/u/Downloads',
    '/home/u/Music',
    '/home/u/Pictures',
    '/home/u/Videos',
  ])
})

const listing = {
  '/media': [
    entry('/media', 'a.jpg', 'file'),
    entry('/media', '.hidden.jpg', 'file'),
    entry('/media', 'films', 'dir'),
    entry('/media', 'node_modules', 'dir'),
  ],
  '/media/films': [entry('/media/films', 'b.mp4', 'file')],
}

const dirs = new Set(['/media', '/media/films'])
const inspect = async (path) => ({
  is_dir: dirs.has(path),
  is_file: !dirs.has(path),
  size: path.endsWith('a.jpg') ? 12 : 34,
})
const list = async (path) => listing[path] ?? []

test('the walk skips hidden and vendored directories, sizes files and honours depth', async () => {
  const entries = await walk_roots({ roots: ['/media'], depth: 1, limit: 100, list, inspect })
  assert.deepEqual(entries.map((item) => item.name), ['a.jpg', 'films', 'b.mp4'])
  assert.equal(entries[0].size, 12)
  assert.equal(entries[1].kind, 'dir')

  const shallow = await walk_roots({ roots: ['/media'], depth: 0, limit: 100, list, inspect })
  assert.deepEqual(shallow.map((item) => item.name), ['a.jpg', 'films'])
})

test('the limit is applied per root', async () => {
  const entries = await walk_roots({ roots: ['/media', '/media'], depth: 1, limit: 2, list, inspect })
  assert.deepEqual(entries.map((item) => item.name), ['a.jpg', 'films', 'a.jpg', 'films'])
})

test('classification derives the media kind from the extension first', () => {
  assert.deepEqual({ ...classify('/x/clip.MKV') }, { ext: 'mkv', mime: 'video/x-matroska', media: 'video' })
  assert.deepEqual({ ...classify('/x/song.flac') }, { ext: 'flac', mime: 'audio/flac', media: 'audio' })
  assert.deepEqual({ ...classify('/x/pic.png') }, { ext: 'png', mime: 'image/png', media: 'image' })
  assert.deepEqual({ ...classify('/x/doc.pdf') }, { ext: 'pdf', mime: 'application/pdf', media: 'document' })
  assert.deepEqual({ ...classify('/x/blob.bin') }, { ext: 'bin', mime: 'application/octet-stream', media: 'other' })
  assert.equal(classify('/x/untitled').media, 'other')
})

const deps = {
  home: '/home/u',
  userDirs: ['/media'],
  list,
  inspect,
  existing: false,
  yieldEvery: 2,
}

test('the files catalog adds the entry roots and typed file and folder objects', async () => {
  const config = { files: { depth: 1, limit: 100 } }
  const objects = await scan_files(config, deps)
  assert.deepEqual(objects.map((object) => object.id), [
    'folder:/home/u',
    'folder:/',
    'folder:/media',
    'media:/media/a.jpg',
    'folder:/media/films',
    'media:/media/films/b.mp4',
  ])
  const photo = objects.find((object) => object.id === 'media:/media/a.jpg')
  assert.equal(photo.type, 'media')
  assert.deepEqual(photo.payload, { path: '/media/a.jpg', mime: 'image/jpeg', size: 12, media: 'image' })
  const folder = objects.find((object) => object.id === 'folder:/media/films')
  assert.equal(folder.type, 'folder')
  assert.equal(folder.payload.mime, 'inode/directory')
})

test('catalog_walk shares the roots and the bounded entries', async () => {
  const walked = await catalog_walk({ files: { depth: 0, limit: 10 }, mediaDirs: ['/media'] }, deps)
  assert.deepEqual(walked.roots.map((root) => root.path), ['/home/u', '/', '/media'])
  assert.deepEqual(walked.entries.map((item) => item.name), ['a.jpg', 'films'])
})

test('the media catalog promotes video, audio and pictures with kind keywords', async () => {
  const objects = await scan_media({ files: { depth: 1, limit: 100 } }, deps)
  assert.deepEqual(objects.map((object) => object.id), ['media:/media/a.jpg', 'media:/media/films/b.mp4'])
  const photo = objects[0]
  assert.equal(photo.type, 'media')
  assert.equal(photo.payload.media, 'image')
  assert.ok(photo.keywords.includes('pictures'))
  const video = objects[1]
  assert.ok(video.keywords.includes('video'))
  assert.equal(media_object({ path: '/x/notes.txt', name: 'notes.txt', size: 1 }), null)
})

test('collections accept both the documented shape and a bare array', () => {
  const text = JSON.stringify({
    collections: [
      {
        id: 'faves',
        label: 'Favourites',
        icon: 'starred',
        keywords: ['best'],
        paths: ['/m/a.jpg', '/m/b.mp4'],
        query: '',
      },
      { label: 'Recent', paths: ['/m'] },
      { paths: [] },
    ],
  })
  const parsed = parse_collections(text)
  assert.deepEqual(parsed.map((entry) => entry.id), ['faves', 'Recent'])
  assert.deepEqual(parse_collections(JSON.stringify([{ id: 'one', paths: ['/x'] }])).map((entry) => entry.id), ['one'])
  assert.deepEqual(parse_collections('not json'), [])

  const object = collection_object(parsed[0])
  assert.equal(object.id, 'collection:faves')
  assert.equal(object.type, 'collection')
  assert.equal(object.icon, 'starred')
  assert.deepEqual(object.payload, { paths: ['/m/a.jpg', '/m/b.mp4'], query: null })
  assert.ok(object.keywords.includes('a.jpg'))
  assert.ok(object.keywords.includes('b.mp4'))
})

test('a collection query is kept and its targets are the existing paths', async () => {
  const [collection] = parse_collections(
    JSON.stringify([{ id: 'rust', label: 'Rust', paths: ['/present', '/missing'], query: 'rust lang' }]),
  )
  const object = collection_object(collection)
  assert.equal(object.payload.query, 'rust lang')
  const targets = await collection_targets(object, {
    inspect: async (path) => (path === '/present' ? { is_dir: true } : null),
  })
  assert.deepEqual(targets, ['/present'])
})

let counter = 0
const temp = async () => {
  const root = `/tmp/dominux-launcher-files-${Date.now()}-${counter++}`
  await mkdir(root)
  return root
}

const cleanup = (root) => remove(root, { recursive: true })

test('copy is recursive and keeps file contents', async () => {
  const root = await temp()
  await mkdir(`${root}/src/sub`)
  await writeFile(`${root}/src/a.txt`, 'a')
  await writeFile(`${root}/src/sub/b.txt`, 'b')
  assert.equal(await copy_entry(`${root}/src`, `${root}/dst`), true)
  assert.equal(await readFile(`${root}/dst/a.txt`, { encoding: 'utf8' }), 'a')
  assert.equal(await readFile(`${root}/dst/sub/b.txt`, { encoding: 'utf8' }), 'b')
  await cleanup(root)
})

test('move, rename and duplicate act on a real file', async () => {
  const root = await temp()
  await writeFile(`${root}/a.txt`, 'one')
  assert.equal(await move_entry(`${root}/a.txt`, `${root}/moved.txt`), true)
  assert.equal(await rename_entry(`${root}/moved.txt`, 'renamed.txt'), true)
  assert.equal(await duplicate_entry(`${root}/renamed.txt`), true)
  assert.equal(await readFile(`${root}/renamed.txt`, { encoding: 'utf8' }), 'one')
  assert.equal(await readFile(`${root}/renamed.txt copy`, { encoding: 'utf8' }), 'one')
  assert.equal(await rename_entry(`${root}/renamed.txt`, '../escape'), false)
  await cleanup(root)
})

test('trash moves the file under the XDG data home and writes .trashinfo', async () => {
  const root = await temp()
  await writeFile(`${root}/a b.txt`, 'gone')
  const dataHome = `${root}/data`
  const now = () => new Date(2024, 0, 2, 3, 4, 5).getTime()
  assert.equal(await trash_entry(`${root}/a b.txt`, { dataHome, now }), true)
  assert.equal(
    await readFile(`${dataHome}/Trash/info/a b.txt.trashinfo`, { encoding: 'utf8' }),
    `[Trash Info]\nPath=${root}/a%20b.txt\nDeletionDate=2024-01-02T03:04:05\n`,
  )
  assert.equal(await readFile(`${dataHome}/Trash/files/a b.txt`, { encoding: 'utf8' }), 'gone')
  await cleanup(root)
})

test('the archive argv drives one tar with no shell string', () => {
  assert.deepEqual(archive_argv('/home/u/notes'), [
    'tar',
    '--zstd',
    '-cf',
    '/home/u/notes.tar.zst',
    '-C',
    '/home/u',
    'notes',
  ])
})
