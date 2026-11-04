// scope — one descent into a folder or a collection. The command owns the
// stack and the sentence; this owns the disk read behind a browse effect, with
// the reader and the stat injectable so a test needs no filesystem.

import { readDir, stat } from 'rt:io'
import { entries_of, is_dir, name_of } from './catalogs/entries.js'
import { basename, classify } from './catalogs/files.js'
import { create_object } from './model.js'

const MEDIA_KINDS = new Set(['video', 'audio', 'image'])
const the_null = () => null
const the_empty = () => []

const typed_object = ({ path, label, folder }) => {
  const classified = folder ? { mime: 'inode/directory', media: 'other' } : classify(path)
  const type = folder ? 'folder' : MEDIA_KINDS.has(classified.media) ? 'media' : 'file'
  return create_object({
    id: `${type}:${path}`,
    type,
    label,
    detail: path,
    keywords: [classified.media, path],
    source: 'browse',
    payload: { path, mime: classified.mime, size: 0, media: classified.media },
  })
}

const entry_object = (entry, dir) => {
  const name = name_of(entry)
  if (name === '' || name.startsWith('.')) return null
  const path = typeof entry === 'string' ? `${dir}/${name}` : String(entry?.path ?? `${dir}/${name}`)
  const folder = is_dir(entry) || (typeof entry === 'string' && !name.includes('.'))
  return typed_object({ path, label: name, folder })
}

const by_folder = (left, right) =>
  Number(right.type === 'folder') - Number(left.type === 'folder') || left.label.localeCompare(right.label)

export const list_folder = async (path, read = readDir) => {
  const entries = await Promise.resolve().then(() => read(path)).catch(the_empty)
  const objects = entries_of(entries).map((entry) => entry_object(entry, path)).filter((object) => object !== null)
  return Object.freeze(objects.sort(by_folder))
}

const as_stat = (path, inspect) => Promise.resolve().then(() => inspect(path)).catch(the_null)

const collection_scope = async (object, read, inspect) => {
  const payload = object?.payload ?? {}
  if (Array.isArray(payload.objects)) {
    const objects = payload.objects.map(create_object).filter((entry) => entry !== null)
    if (objects.length > 0) return { parent: object, objects }
  }
  const paths = Array.isArray(payload.paths) ? payload.paths.map(String) : []
  if (paths.length === 0) {
    const path = String(payload.path ?? '')
    return path === '' ? null : { parent: object, objects: await list_folder(path, read) }
  }
  const objects = []
  for (const path of paths) {
    const info = await as_stat(path, inspect)
    objects.push(typed_object({ path, label: basename(path), folder: info?.is_dir === true }))
  }
  return { parent: object, objects: Object.freeze(objects.filter((entry) => entry !== null)) }
}

export const resolve_browse = async (effect, { read = readDir, inspect = stat } = {}) => {
  const object = effect?.object ?? null
  if (object === null) return null
  if (object.type === 'collection') return collection_scope(object, read, inspect)
  const path = String(object.payload?.path ?? '')
  if (path === '') return null
  return { parent: object, objects: await list_folder(path, read) }
}
